/// Stateful line-based parser for VOFA+ FireWater text protocol.
/// Supports:
/// - Plain numeric lines: "1.25, -0.50, 42.0\n" or space/tab separated
/// - Prefixed lines with identifier prefix (no brackets/spaces): "imu: 0.12, -0.34, 9.81\n"
///
/// Non-numeric lines and bracketed/multi-word log lines are returned as text log lines
/// rather than polluting waveform channels.
#[derive(Debug, Default)]
pub struct FireWaterParser {
    buffer: Vec<u8>,
    echo_parsed_lines: bool,
    pending_header: Option<Vec<String>>,
    detected_names: Option<Vec<String>>,
    emitted_names: bool,
    pub valid_frames: u64,
    pub dropped_segments: u64,
}

impl FireWaterParser {
    pub fn new(echo_parsed_lines: bool) -> Self {
        Self {
            buffer: Vec::with_capacity(4096),
            echo_parsed_lines,
            pending_header: None,
            detected_names: None,
            emitted_names: false,
            valid_frames: 0,
            dropped_segments: 0,
        }
    }

    pub fn take_detected_names(&mut self) -> Option<Vec<String>> {
        if self.emitted_names {
            return None;
        }
        if let Some(names) = self.detected_names.take() {
            self.emitted_names = true;
            return Some(names);
        }
        None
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

            if let Some(channels) = parse_firewater_line(trimmed) {
                if !self.emitted_names && self.detected_names.is_none() {
                    if let Some(hdr) = self.pending_header.as_ref() {
                        if hdr.len() == channels.len() {
                            self.detected_names = Some(hdr.clone());
                        }
                    }
                    self.pending_header = None;
                }
                self.valid_frames += 1;
                frames.push(channels);
                if self.echo_parsed_lines {
                    logs.push(trimmed.to_string());
                }
            } else {
                if self.valid_frames == 0 && !self.emitted_names {
                    if let Some(hdr) = parse_csv_header_line(trimmed) {
                        self.pending_header = Some(hdr);
                    }
                }
                logs.push(trimmed.to_string());
            }
        }

        // Guard against unbounded line buffer growth without newlines
        if self.buffer.len() > 65_536 {
            self.buffer.clear();
            self.dropped_segments += 1;
        }

        (frames, logs)
    }
}

fn parse_firewater_line(line: &str) -> Option<Vec<f32>> {
    let payload = match line.split_once(':') {
        Some((prefix, right)) => {
            let p = prefix.trim();
            if p.is_empty()
                || p.contains('[')
                || p.contains(']')
                || p.chars().any(char::is_whitespace)
            {
                return None;
            }
            right.trim()
        }
        None => line,
    };
    if payload.is_empty() {
        return None;
    }

    let mut values = Vec::new();
    for token in payload.split([',', ' ', '\t']) {
        let t = token.trim();
        if t.is_empty() {
            continue;
        }
        let val: f32 = t.parse().ok()?;
        if !val.is_finite() {
            return None;
        }
        values.push(val);
    }

    if values.is_empty() {
        None
    } else {
        Some(values)
    }
}

fn parse_csv_header_line(line: &str) -> Option<Vec<String>> {
    if !line.contains(',') || line.contains('[') || line.contains(']') || line.contains(':') {
        return None;
    }
    let mut names = Vec::new();
    for part in line.split(',') {
        let token = part.trim();
        if token.is_empty() || token.chars().any(char::is_whitespace) {
            return None;
        }
        let first = token.chars().next()?;
        if !(first.is_ascii_alphabetic() || first == '_') {
            return None;
        }
        if !token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
        {
            return None;
        }
        names.push(token.to_string());
    }
    if names.len() >= 2 {
        Some(names)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_split_lines_with_prefix_and_logs() {
        let mut p = FireWaterParser::new(false);
        let (f1, l1) = p.push_bytes(b"imu: 1.5, -2.25, ");
        assert!(f1.is_empty() && l1.is_empty());

        let (f2, l2) = p.push_bytes(b"9.81\r\nBOOT OK\n[WARN] err_code: 2\nboot status: 1\n0.1 0.2 0.3\n");
        assert_eq!(f2.len(), 2);
        assert_eq!(f2[0], vec![1.5, -2.25, 9.81]);
        assert_eq!(f2[1], vec![0.1, 0.2, 0.3]);
        assert_eq!(l2, vec!["BOOT OK", "[WARN] err_code: 2", "boot status: 1"]);
        assert_eq!(p.valid_frames, 2);
        assert_eq!(p.dropped_segments, 0);
    }

    #[test]
    fn echoes_parsed_lines_when_enabled() {
        let mut p = FireWaterParser::new(true);
        let (f, l) = p.push_bytes(b"pid_0: 45.0, 44.8\n");
        assert_eq!(f, vec![vec![45.0, 44.8]]);
        assert_eq!(l, vec!["pid_0: 45.0, 44.8"]);
    }

    #[test]
    fn detects_csv_header_names_before_first_frame() {
        let mut p = FireWaterParser::new(false);
        let (f1, l1) = p.push_bytes(b"ref,pos,err\n");
        assert!(f1.is_empty());
        assert_eq!(l1, vec!["ref,pos,err"]);
        assert_eq!(p.take_detected_names(), None);

        let (f2, _) = p.push_bytes(b"1.0, 0.9, 0.1\n");
        assert_eq!(f2.len(), 1);
        assert_eq!(
            p.take_detected_names(),
            Some(vec!["ref".into(), "pos".into(), "err".into()])
        );
        assert_eq!(p.take_detected_names(), None);
    }
}
