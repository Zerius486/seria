pub mod fft;

use serde::Serialize;
use std::collections::VecDeque;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ControlMetrics {
    pub current_err: f32,
    pub rmse: f32,
    pub mae: f32,
    pub max_abs_err: f32,
    pub iae: f32,
    pub itae: f32,
    pub overshoot_pct: Option<f32>,
    pub rise_time_ms: Option<f32>,
    pub settling_time_ms: Option<f32>,
    pub steady_state_err: Option<f32>,
}

#[derive(Debug, Clone)]
struct SamplePoint {
    err: f32,
    dt_s: f32,
}

#[derive(Debug, Clone)]
struct StepCapture {
    initial_actual: f32,
    target: f32,
    step_amp: f32,
    elapsed_ms: f32,
    t10_ms: Option<f32>,
    t90_ms: Option<f32>,
    peak_progress: f32,
    itae_sum: f64,
    samples: Vec<(f32, f32)>,
}

/// Controller-agnostic real-time control loop performance analyzer.
/// Maintains O(1) incremental rolling sums on `push_sample()` and computes full metrics on demand.
#[derive(Debug)]
pub struct ControlAnalytics {
    window_cap: usize,
    window: VecDeque<SamplePoint>,
    sq_sum: f64,
    abs_sum: f64,
    iae_sum: f64,
    last_ref: Option<f32>,
    step_threshold: f32,
    active_step: Option<StepCapture>,
}

impl ControlAnalytics {
    pub fn new(window_cap: usize, step_threshold: f32) -> Self {
        let cap = window_cap.max(10);
        Self {
            window_cap: cap,
            window: VecDeque::with_capacity(cap),
            sq_sum: 0.0,
            abs_sum: 0.0,
            iae_sum: 0.0,
            last_ref: None,
            step_threshold,
            active_step: None,
        }
    }

    /// Feeds one (ref, actual, dt_s) sample in O(1) time.
    pub fn push_sample(&mut self, ref_val: f32, actual_val: f32, dt_s: f32) {
        let dt_ms = dt_s * 1000.0;
        let err = ref_val - actual_val;

        if self.window.len() >= self.window_cap {
            if let Some(old) = self.window.pop_front() {
                let old_e = old.err as f64;
                let old_ae = old_e.abs();
                self.sq_sum = (self.sq_sum - old_e * old_e).max(0.0);
                self.abs_sum = (self.abs_sum - old_ae).max(0.0);
                self.iae_sum = (self.iae_sum - old_ae * old.dt_s as f64).max(0.0);
            }
        }

        let e64 = err as f64;
        let ae64 = e64.abs();
        self.sq_sum += e64 * e64;
        self.abs_sum += ae64;
        self.iae_sum += ae64 * dt_s as f64;
        self.window.push_back(SamplePoint { err, dt_s });

        if let Some(prev_r) = self.last_ref {
            if (ref_val - prev_r).abs() >= self.step_threshold {
                let amp = ref_val - actual_val;
                if amp.abs() >= self.step_threshold * 0.5 {
                    self.active_step = Some(StepCapture {
                        initial_actual: actual_val,
                        target: ref_val,
                        step_amp: amp,
                        elapsed_ms: 0.0,
                        t10_ms: None,
                        t90_ms: None,
                        peak_progress: 0.0,
                        itae_sum: 0.0,
                        samples: vec![(0.0, actual_val)],
                    });
                }
            }
        }
        self.last_ref = Some(ref_val);

        if let Some(step) = self.active_step.as_mut() {
            if step.elapsed_ms <= 2500.0 && (ref_val - step.target).abs() < 1e-2 {
                step.elapsed_ms += dt_ms;
                let t_s = (step.elapsed_ms / 1000.0) as f64;
                step.itae_sum += t_s * ae64 * dt_s as f64;
                let progress = (actual_val - step.initial_actual) / step.step_amp;
                if step.t10_ms.is_none() && progress >= 0.10 {
                    step.t10_ms = Some(step.elapsed_ms);
                }
                if step.t90_ms.is_none() && progress >= 0.90 {
                    step.t90_ms = Some(step.elapsed_ms);
                }
                if progress > step.peak_progress {
                    step.peak_progress = progress;
                }
                step.samples.push((step.elapsed_ms, actual_val));
            }
        }
    }

    /// Computes ControlMetrics on demand (called once per ~80ms metrics refresh).
    pub fn metrics(&self) -> ControlMetrics {
        let n = self.window.len();
        if n == 0 {
            return ControlMetrics::default();
        }

        let mut max_abs = 0.0f32;
        for p in &self.window {
            let ae = p.err.abs();
            if ae > max_abs {
                max_abs = ae;
            }
        }

        let current_err = self.window.back().map(|p| p.err).unwrap_or(0.0);
        let rmse = (self.sq_sum / n as f64).sqrt() as f32;
        let mae = (self.abs_sum / n as f64) as f32;

        let (overshoot_pct, rise_time_ms, settling_time_ms, steady_state_err, itae) =
            if let Some(step) = &self.active_step {
                let os = ((step.peak_progress - 1.0) * 100.0).max(0.0);
                let tr = match (step.t10_ms, step.t90_ms) {
                    (Some(t10), Some(t90)) if t90 >= t10 => Some(t90 - t10),
                    _ => None,
                };
                let band = step.step_amp.abs() * 0.02;
                let mut ts: Option<f32> = None;
                if let Some(&(last_t, last_val)) = step.samples.last() {
                    if (last_val - step.target).abs() <= band && last_t > 20.0 {
                        let mut settle_idx = step.samples.len() - 1;
                        for idx in (0..step.samples.len()).rev() {
                            if (step.samples[idx].1 - step.target).abs() > band {
                                settle_idx = (idx + 1).min(step.samples.len() - 1);
                                break;
                            }
                        }
                        ts = Some(step.samples[settle_idx].0);
                    }
                }
                let ess = step.samples.last().map(|(_, v)| (step.target - v).abs());
                (Some(os), tr, ts, ess, step.itae_sum as f32)
            } else {
                (None, None, None, None, 0.0)
            };

        ControlMetrics {
            current_err,
            rmse,
            mae,
            max_abs_err: max_abs,
            iae: self.iae_sum as f32,
            itae,
            overshoot_pct,
            rise_time_ms,
            settling_time_ms,
            steady_state_err,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_step_and_rolling_metrics() {
        let mut ca = ControlAnalytics::new(1000, 5.0);
        for _ in 0..20 {
            ca.push_sample(0.0, 0.0, 0.001);
        }
        for i in 0..400 {
            let actual = if i < 20 {
                i as f32 * 5.0
            } else if i < 60 {
                100.0 + 10.0 * ((i - 20) as f32 / 40.0)
            } else if i < 120 {
                110.0 - 10.0 * ((i - 60) as f32 / 60.0)
            } else {
                100.0
            };
            ca.push_sample(100.0, actual, 0.001);
        }

        let m = ca.metrics();
        let os = m.overshoot_pct.expect("overshoot computed");
        assert!((os - 10.0).abs() < 0.5, "unexpected OS={os}");
        assert!(m.rise_time_ms.is_some());
        assert!(m.settling_time_ms.is_some());
        assert_eq!(m.steady_state_err, Some(0.0));
        assert!(m.rmse > 0.0 && m.mae > 0.0 && m.iae > 0.0 && m.itae > 0.0);
    }
}
