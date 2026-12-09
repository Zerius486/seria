use crate::protocol::justfloat::encode_justfloat;

#[derive(Debug, Clone, Copy)]
pub enum MockMode {
    StepDemo6Ch,
    Vibration6Ch,
}

/// Hardware-free 6-channel JustFloat signal generator (CH0..CH5).
pub struct MockPlant {
    mode: MockMode,
    step_idx: u64,
    y: f32,
    dy: f32,
    integral: f32,
    prev_err: f32,
}

impl MockPlant {
    pub fn new(mode: MockMode) -> Self {
        Self {
            mode,
            step_idx: 0,
            y: 0.0,
            dy: 0.0,
            integral: 0.0,
            prev_err: 0.0,
        }
    }

    pub fn step_encoded(&mut self) -> Vec<u8> {
        let dt = 0.001f32;
        let t = self.step_idx as f32 * dt;
        self.step_idx += 1;

        match self.mode {
            MockMode::Vibration6Ch => {
                let res = (2.0 * std::f32::consts::PI * 48.5 * t).sin() * 1.15;
                let ch0 = (2.0 * std::f32::consts::PI * 1.4 * t).sin() * 1.8 + res * 0.85;
                let ch1 = (2.0 * std::f32::consts::PI * 0.9 * t + 0.8).cos() * 1.4 + res * 0.35;
                let ch2 = (2.0 * std::f32::consts::PI * 2.1 * t).sin() * 0.9 + res * 0.25;
                let ch3 = ch0 - ch1;
                let ch4 = res;
                let ch5 = (ch0 * ch0 + ch1 * ch1 + ch2 * ch2).sqrt();
                encode_justfloat(&[ch0, ch1, ch2, ch3, ch4, ch5])
            }
            MockMode::StepDemo6Ch => {
                let cycle_t = t % 2.4;
                let ch0 = if cycle_t < 0.2 { 0.0 } else { 45.0 };
                let ext_dist = if cycle_t >= 1.15 && cycle_t < 1.32 {
                    -1800.0
                } else {
                    0.0
                };

                let err = ch0 - self.y;
                self.integral = (self.integral + err * dt).clamp(-100.0, 100.0);
                let derr = (err - self.prev_err) / dt;
                self.prev_err = err;

                let ch3 = (0.06 * (14.5 * err + 12.0 * self.integral + 0.85 * derr)).clamp(-5.0, 5.0);
                let ddy = 1450.0 * ch3 - 7.5 * self.dy + ext_dist;
                self.dy += ddy * dt;
                self.y += self.dy * dt;

                let noise = (2.0 * std::f32::consts::PI * 48.5 * t).sin() * 0.08;
                let ch1 = self.y + noise;
                let ch2 = ch0 - ch1;
                let ch4 = (2.0 * std::f32::consts::PI * 2.0 * t).sin() * 10.0;
                let ch5 = self.dy / 30.0;

                encode_justfloat(&[ch0, ch1, ch2, ch3, ch4, ch5])
            }
        }
    }
}
