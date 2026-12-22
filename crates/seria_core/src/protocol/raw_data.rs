/// Pass-through line-based parser for raw serial/network terminal mode.
/// Emits zero waveform frames and flushes complete UTF-8 lossy lines (or chunks
/// exceeding 1024 bytes without a newline) directly as terminal log entries.
#[derive(Debug, Default)]
pub struct RawDataParser {
    buffer: Vec<u8>,
    pub dropped_segments: u64,
}

const MAX_PARTIAL_CHUNK: usize = 1024;

impl RawDataParser {
    pub fn new() -> Self {
        Self {
            buffer: Vec::with_capacity(2048),
            dropped_segments: 0,
        }
    }

    pub fn push_bytes(&mut self, data: &[u8]) -> (Vec<Vec<f32>>, Vec<String>) {
        self.buffer.extend_from_slice(data);
        let mut logs = Vec::new();

        while let Some(nl_pos) = self.buffer.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = self.buffer.drain(..=nl_pos).collect();
            let trimmed = String::from_utf8_lossy(&line_bytes)
                .trim_end_matches(&['\r', '\n'][..])
                .to_string();
            logs.push(trimmed);
        }

        while self.buffer.len() >= MAX_PARTIAL_CHUNK {
            let chunk: Vec<u8> = self.buffer.drain(..MAX_PARTIAL_CHUNK).collect();
            logs.push(String::from_utf8_lossy(&chunk).into_owned());
        }

        (Vec::new(), logs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emits_lines_and_flushes_long_unterminated_chunks() {
        let mut p = RawDataParser::new();
        let (f1, l1) = p.push_bytes(b"hello\r\nworld");
        assert!(f1.is_empty());
        assert_eq!(l1, vec!["hello"]);

        let mut long = vec![b'A'; 1024];
        let (f2, l2) = p.push_bytes(&long);
        assert!(f2.is_empty());
        assert_eq!(l2.len(), 1);
        assert_eq!(l2[0].len(), 1024);
        assert!(l2[0].starts_with("world"));
        assert_eq!(p.dropped_segments, 0);

        long.clear();
        long.extend_from_slice(b"tail\n");
        let (f3, l3) = p.push_bytes(&long);
        assert!(f3.is_empty());
        assert_eq!(l3.len(), 1);
        assert!(l3[0].ends_with("tail"));
    }
}
