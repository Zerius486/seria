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
    pub valid_frames: u64,
    pub dropped_segments: u64,
}

impl FireWaterParser {
    pub fn new(echo_parsed_lines: bool) -> Self {
        Self {
            buffer: Vec::with_capacity(4096),
            echo_parsed_lines,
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

            if let Some(channels) = parse_firewater_line(trimmed) {
                self.valid_frames += 1;
                frames.push(channels);
                if self.echo_parsed_lines {
                    logs.push(trimmed.to_string());
                }
            } else {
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
}
