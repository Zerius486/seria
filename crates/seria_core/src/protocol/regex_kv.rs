use regex::Regex;

const DEFAULT_KV_PATTERN: &str =
    r"(?:^|[\s,;])([a-zA-Z_][a-zA-Z0-9_]*)\s*[:=]\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)";

#[derive(Debug)]
pub struct RegexKvParser {
    buffer: Vec<u8>,
    regex: Regex,
    is_default_kv: bool,
    named_groups: Vec<String>,
    last_emitted_names: Option<Vec<String>>,
    pending_names: Option<Vec<String>>,
    echo_parsed_lines: bool,
    pub valid_frames: u64,
    pub dropped_segments: u64,
}

impl RegexKvParser {
    pub fn new(pattern: Option<&str>, echo_parsed_lines: bool) -> Result<Self, String> {
        let custom = pattern.map(str::trim).filter(|p| !p.is_empty());
        let (compiled, is_default_kv) = match custom {
            Some(p) => (
                Regex::new(p).map_err(|e| format!("正则表达式语法错误: {e}"))?,
                false,
            ),
            None => (
                Regex::new(DEFAULT_KV_PATTERN).expect("valid default KV regex"),
                true,
            ),
        };
        let named_groups: Vec<String> = if is_default_kv {
            Vec::new()
        } else {
            compiled
                .capture_names()
                .flatten()
                .map(str::to_string)
                .collect()
        };

        Ok(Self {
            buffer: Vec::with_capacity(4096),
            regex: compiled,
            is_default_kv,
            named_groups,
            last_emitted_names: None,
            pending_names: None,
            echo_parsed_lines,
            valid_frames: 0,
            dropped_segments: 0,
        })
    }

    pub fn take_detected_names(&mut self) -> Option<Vec<String>> {
        let cand = self.pending_names.take()?;
        if self.last_emitted_names.as_ref() == Some(&cand) {
            return None;
        }
        self.last_emitted_names = Some(cand.clone());
        Some(cand)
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
            let mut row_names = Vec::new();
            for cap in self.regex.captures_iter(trimmed) {
                if self.is_default_kv {
                    if let (Some(k), Some(v_m)) = (cap.get(1), cap.get(2)) {
                        if let Ok(v) = v_m.as_str().parse::<f32>() {
                            if v.is_finite() {
                                row_names.push(k.as_str().to_string());
                                values.push(v);
                            }
                        }
                    }
                } else if cap.len() > 1 {
                    // If user supplied capturing groups, take group 1..N; otherwise take full match 0.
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
                if self.is_default_kv && !row_names.is_empty() {
                    if self.last_emitted_names.as_ref() != Some(&row_names) {
                        self.pending_names = Some(row_names);
                    }
                } else if !self.named_groups.is_empty()
                    && self.last_emitted_names.as_ref() != Some(&self.named_groups)
                {
                    self.pending_names = Some(self.named_groups.clone());
                }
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
        assert_eq!(
            p_def.take_detected_names(),
            Some(vec!["v0".into(), "v1".into()])
        );
        assert_eq!(p_def.take_detected_names(), None);
    }

    #[test]
    fn extracts_named_capture_groups_from_custom_regex() {
        let mut p = RegexKvParser::new(
            Some(r"rpm=(?P<rpm>-?\d+(?:\.\d+)?)\s+cur=(?P<iq>-?\d+(?:\.\d+)?)"),
            false,
        )
        .unwrap();
        let (f, _) = p.push_bytes(b"rpm=1200.5 cur=3.2\n");
        assert_eq!(f, vec![vec![1200.5, 3.2]]);
        assert_eq!(
            p.take_detected_names(),
            Some(vec!["rpm".into(), "iq".into()])
        );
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
