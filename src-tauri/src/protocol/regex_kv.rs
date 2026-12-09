use regex::Regex;

const DEFAULT_NUMBER_PATTERN: &str = r"-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?";

#[derive(Debug)]
pub struct RegexKvParser {
    buffer: Vec<u8>,
    regex: Regex,
    pub valid_frames: u64,
    pub dropped_segments: u64,
}

impl RegexKvParser {
    pub fn new(pattern: Option<&str>) -> Self {
        let compiled = pattern
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .and_then(|p| Regex::new(p).ok())
            .unwrap_or_else(|| Regex::new(DEFAULT_NUMBER_PATTERN).expect("valid default regex"));

        Self {
            buffer: Vec::with_capacity(4096),
            regex: compiled,
            valid_frames: 0,
            dropped_segments: 0,
        }
    }

    pub fn push_bytes(&mut self, data: &[u8]) -> (Vec<Vec<f32>>, Vec<String>) {
        self.buffer.extend_from_slice(data);
        let mut frames = Vec::new();
        let mut logs = Vec::new();

        while let Some(nl_pos) = self.buffer.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = self.buffer.drain(..=nl_pos).collect();
            let raw = String::from_utf8_lossy(&line_bytes);
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }

            let mut values = Vec::new();
            for cap in self.regex.captures_iter(trimmed) {
                // If user supplied a capturing group, take group 1..N; otherwise take full match 0.
                if cap.len() > 1 {
                    for idx in 1..cap.len() {
                        if let Some(m) = cap.get(idx) {
                            if let Ok(v) = m.as_str().parse::<f32>() {
                                if v.is_finite() {
                                    values.push(v);
                                }
                            }
                        }
                    }
                } else if let Some(m) = cap.get(0) {
                    if let Ok(v) = m.as_str().parse::<f32>() {
                        if v.is_finite() {
                            values.push(v);
                        }
                    }
                }
            }

            if !values.is_empty() {
                self.valid_frames += 1;
                frames.push(values);
            } else {
                logs.push(trimmed.to_string());
            }
        }

        if self.buffer.len() > 65_536 {
            self.buffer.clear();
            self.dropped_segments += 1;
        }

        (frames, logs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_kv_and_default_numbers() {
        let mut p = RegexKvParser::new(Some(r"[a-zA-Z_]+=(-?\d+(?:\.\d+)?)"));
        let (f, l) = p.push_bytes(b"SYSTEM READY\nref=45.0 act=44.62 err=-0.38\n");
        assert_eq!(l, vec!["SYSTEM READY"]);
        assert_eq!(f, vec![vec![45.0, 44.62, -0.38]]);

        let mut p_def = RegexKvParser::new(None);
        let (f2, _) = p_def.push_bytes(b"v0: 1.5, v1: -2.0\n");
        assert_eq!(f2, vec![vec![0.0, 1.5, 1.0, -2.0]]);
    }
}
