use regex::Regex;

const DEFAULT_KV_PATTERN: &str =
    r"(?:^|[\s,;])[a-zA-Z_][a-zA-Z0-9_]*\s*[:=]\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)";

#[derive(Debug)]
pub struct RegexKvParser {
    buffer: Vec<u8>,
    regex: Regex,
    echo_parsed_lines: bool,
    pub valid_frames: u64,
    pub dropped_segments: u64,
}

impl RegexKvParser {
    pub fn new(pattern: Option<&str>, echo_parsed_lines: bool) -> Result<Self, String> {
        let compiled = match pattern.map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) => Regex::new(p).map_err(|e| format!("正则表达式语法错误: {e}"))?,
            None => Regex::new(DEFAULT_KV_PATTERN).expect("valid default KV regex"),
        };

        Ok(Self {
            buffer: Vec::with_capacity(4096),
            regex: compiled,
            echo_parsed_lines,
            valid_frames: 0,
            dropped_segments: 0,
        })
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
                if self.echo_parsed_lines {
                    logs.push(trimmed.to_string());
                }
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
    fn extracts_kv_and_default_kv_without_key_digits() {
        let mut p = RegexKvParser::new(Some(r"[a-zA-Z_]+=(-?\d+(?:\.\d+)?)"), false).unwrap();
        let (f, l) = p.push_bytes(b"SYSTEM READY\nref=45.0 act=44.62 err=-0.38\n");
        assert_eq!(l, vec!["SYSTEM READY"]);
        assert_eq!(f, vec![vec![45.0, 44.62, -0.38]]);

        let mut p_def = RegexKvParser::new(None, false).unwrap();
        let (f2, l2) = p_def.push_bytes(b"v0: 1.5, v1: -2.0\n");
        assert_eq!(f2, vec![vec![1.5, -2.0]]);
        assert!(l2.is_empty());
    }

    #[test]
    fn rejects_invalid_regex_without_fallback() {
        let err = RegexKvParser::new(Some("([unclosed"), false).unwrap_err();
        assert!(err.contains("正则表达式语法错误"), "unexpected err: {err}");
    }

    #[test]
    fn echoes_parsed_lines_when_enabled() {
        let mut p = RegexKvParser::new(None, true).unwrap();
        let (f, l) = p.push_bytes(b"kp=1.25 ki=0.05\n");
        assert_eq!(f, vec![vec![1.25, 0.05]]);
        assert_eq!(l, vec!["kp=1.25 ki=0.05"]);
    }
}
