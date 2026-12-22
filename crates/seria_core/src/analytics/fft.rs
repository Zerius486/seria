use serde::Serialize;
use std::collections::VecDeque;
use std::f32::consts::PI;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FftFrame {
    pub channel: usize,
    pub sample_rate_hz: f32,
    pub freqs_hz: Vec<f32>,
    pub magnitudes_db: Vec<f32>,
    pub peak_freq_hz: f32,
    pub peak_db: f32,
}

#[derive(Debug)]
pub struct FftAnalyzer {
    pub enabled: bool,
    pub channel: usize,
    pub window_size: usize,
    samples: VecDeque<f32>,
}

impl FftAnalyzer {
    pub fn new() -> Self {
        Self {
            enabled: false,
            channel: 0,
            window_size: 1024,
            samples: VecDeque::with_capacity(2048),
        }
    }

    pub fn configure(&mut self, enabled: bool, channel: usize, window_size: usize) {
        let valid_n = match window_size {
            512 | 1024 | 2048 => window_size,
            _ => 1024,
        };
        if self.channel != channel || self.window_size != valid_n {
            self.samples.clear();
        }
        self.enabled = enabled;
        self.channel = channel;
        self.window_size = valid_n;
    }

    pub fn push_sample(&mut self, val: f32) {
        if !self.enabled {
            return;
        }
        if self.samples.len() >= self.window_size {
            self.samples.pop_front();
        }
        self.samples.push_back(val);
    }

    pub fn compute(&self, sample_rate_hz: f32) -> Option<FftFrame> {
        let n = self.window_size;
        if !self.enabled || self.samples.len() < n {
            return None;
        }

        // Remove DC offset & apply Hann window
        let mean = self.samples.iter().sum::<f32>() / n as f32;
        let mut re = Vec::with_capacity(n);
        let mut im = vec![0.0f32; n];

        let denom = (n - 1).max(1) as f32;
        for (i, &s) in self.samples.iter().take(n).enumerate() {
            let hann = 0.5 * (1.0 - (2.0 * PI * i as f32 / denom).cos());
            re.push((s - mean) * hann);
        }

        radix2_fft(&mut re, &mut im);

        let bins = n / 2;
        let fs = sample_rate_hz.max(10.0);
        let df = fs / n as f32;
        // Hann coherent gain = 0.5 -> normalize single-sided amplitude
        let norm = (n as f32 * 0.25).max(1.0);

        let mut freqs_hz = Vec::with_capacity(bins);
        let mut magnitudes_db = Vec::with_capacity(bins);
        let mut peak_freq_hz = 0.0f32;
        let mut peak_db = -120.0f32;

        for k in 1..bins {
            let mag = (re[k] * re[k] + im[k] * im[k]).sqrt() / norm;
            let db = (20.0 * (mag + 1e-6).log10()).max(-100.0);
            let freq = k as f32 * df;
            freqs_hz.push(freq);
            magnitudes_db.push(db);
            if db > peak_db {
                peak_db = db;
                peak_freq_hz = freq;
            }
        }

        Some(FftFrame {
            channel: self.channel,
            sample_rate_hz: fs,
            freqs_hz,
            magnitudes_db,
            peak_freq_hz,
            peak_db,
        })
    }
}

impl Default for FftAnalyzer {
    fn default() -> Self {
        Self::new()
    }
}

fn radix2_fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    // Bit-reversal permutation
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let mut len = 2usize;
    while len <= n {
        let half = len / 2;
        let ang_step = -2.0 * PI / len as f32;
        for start in (0..n).step_by(len) {
            for k in 0..half {
                let ang = ang_step * k as f32;
                let (s, c) = ang.sin_cos();
                let u_re = re[start + k];
                let u_im = im[start + k];
                let t_re = re[start + k + half] * c - im[start + k + half] * s;
                let t_im = re[start + k + half] * s + im[start + k + half] * c;

                re[start + k] = u_re + t_re;
                im[start + k] = u_im + t_im;
                re[start + k + half] = u_re - t_re;
                im[start + k + half] = u_im - t_im;
            }
        }
        len <<= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_48_5hz_resonance_peak() {
        let mut fft = FftAnalyzer::new();
        fft.configure(true, 0, 1024);
        for i in 0..1024 {
            let t = i as f32 / 1000.0;
            let val = (2.0 * PI * 48.5 * t).sin() * 2.0 + (2.0 * PI * 5.0 * t).sin() * 0.25;
            fft.push_sample(val);
        }
        let frame = fft.compute(1000.0).expect("fft frame");
        assert!(
            (frame.peak_freq_hz - 48.5).abs() <= 1.2,
            "expected peak near 48.5 Hz, got {}",
            frame.peak_freq_hz
        );
    }
}
