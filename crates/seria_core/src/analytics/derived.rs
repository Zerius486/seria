use serde::{Deserialize, Serialize};

pub const MAX_RAW_CHANNELS: usize = 64;
pub const MAX_DERIVED_CHANNELS: usize = 8;
pub const TOTAL_STREAM_CHANNELS: usize = MAX_RAW_CHANNELS + MAX_DERIVED_CHANNELS;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DerivedOp {
    Diff,
    Deriv,
    Norm3,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DerivedChannelDef {
    pub id: usize, // 0..8 -> global channel index 64..72
    pub enabled: bool,
    pub label: String,
    pub op: DerivedOp,
    pub ch_a: usize,
    pub ch_b: usize,
    pub ch_c: usize,
}

#[derive(Debug, Clone)]
pub struct DerivedEvaluator {
    defs: Vec<DerivedChannelDef>,
    last_raw: [f32; MAX_RAW_CHANNELS],
    has_prev: bool,
}

impl Default for DerivedEvaluator {
    fn default() -> Self {
        Self::new()
    }
}

impl DerivedEvaluator {
    pub fn new() -> Self {
        Self {
            defs: Vec::new(),
            last_raw: [0.0; MAX_RAW_CHANNELS],
            has_prev: false,
        }
    }

    pub fn set_defs(&mut self, defs: Vec<DerivedChannelDef>) {
        self.defs = defs
            .into_iter()
            .filter(|d| d.id < MAX_DERIVED_CHANNELS)
            .map(|mut d| {
                d.ch_a = d.ch_a.min(MAX_RAW_CHANNELS - 1);
                d.ch_b = d.ch_b.min(MAX_RAW_CHANNELS - 1);
                d.ch_c = d.ch_c.min(MAX_RAW_CHANNELS - 1);
                d
            })
            .collect();
    }

    pub fn defs(&self) -> &[DerivedChannelDef] {
        &self.defs
    }

    pub fn eval(&mut self, raw: &[f32], dt_s: f32) -> [f32; MAX_DERIVED_CHANNELS] {
        let mut out = [0.0f32; MAX_DERIVED_CHANNELS];
        let safe_dt = dt_s.max(1e-5);

        for def in &self.defs {
            if !def.enabled || def.id >= MAX_DERIVED_CHANNELS {
                continue;
            }
            let a = raw.get(def.ch_a).copied().unwrap_or(0.0);
            let b = raw.get(def.ch_b).copied().unwrap_or(0.0);
            let c = raw.get(def.ch_c).copied().unwrap_or(0.0);
            let val = match def.op {
                DerivedOp::Diff => a - b,
                DerivedOp::Deriv => {
                    if self.has_prev {
                        (a - self.last_raw[def.ch_a]) / safe_dt
                    } else {
                        0.0
                    }
                }
                DerivedOp::Norm3 => (a * a + b * b + c * c).sqrt(),
            };
            out[def.id] = if val.is_finite() { val } else { 0.0 };
        }

        for (i, slot) in self.last_raw.iter_mut().enumerate() {
            *slot = raw.get(i).copied().unwrap_or(0.0);
        }
        self.has_prev = true;
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_diff_deriv_and_norm3() {
        let mut ev = DerivedEvaluator::new();
        ev.set_defs(vec![
            DerivedChannelDef {
                id: 0,
                enabled: true,
                label: "err".into(),
                op: DerivedOp::Diff,
                ch_a: 0,
                ch_b: 1,
                ch_c: 0,
            },
            DerivedChannelDef {
                id: 1,
                enabled: true,
                label: "vel".into(),
                op: DerivedOp::Deriv,
                ch_a: 1,
                ch_b: 0,
                ch_c: 0,
            },
            DerivedChannelDef {
                id: 2,
                enabled: true,
                label: "mag".into(),
                op: DerivedOp::Norm3,
                ch_a: 2,
                ch_b: 3,
                ch_c: 4,
            },
        ]);

        let r0 = ev.eval(&[10.0, 4.0, 3.0, 4.0, 12.0], 0.005);
        assert!((r0[0] - 6.0).abs() < 1e-6);
        assert!((r0[1] - 0.0).abs() < 1e-6);
        assert!((r0[2] - 13.0).abs() < 1e-5);

        let r1 = ev.eval(&[10.0, 4.5, 0.0, 0.0, 0.0], 0.005);
        assert!((r1[0] - 5.5).abs() < 1e-6);
        assert!((r1[1] - 100.0).abs() < 1e-3);
        assert!((r1[2] - 0.0).abs() < 1e-6);
    }

    #[test]
    fn supports_64_raw_and_8_derived_channels() {
        assert_eq!(MAX_RAW_CHANNELS, 64);
        assert_eq!(MAX_DERIVED_CHANNELS, 8);
        assert_eq!(TOTAL_STREAM_CHANNELS, 72);

        let mut ev = DerivedEvaluator::new();
        ev.set_defs(vec![DerivedChannelDef {
            id: 7,
            enabled: true,
            label: "high_diff".into(),
            op: DerivedOp::Diff,
            ch_a: 63,
            ch_b: 32,
            ch_c: 0,
        }]);
        let mut raw = vec![0.0f32; 64];
        raw[32] = 1.5;
        raw[63] = 5.5;
        let out = ev.eval(&raw, 0.001);
        assert!((out[7] - 4.0).abs() < 1e-6);
    }
}
