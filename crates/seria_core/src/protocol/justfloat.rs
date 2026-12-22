/// VOFA+ JustFloat binary frame tail: [0x00, 0x00, 0x80, 0x7F]
pub const JUSTFLOAT_TAIL: [u8; 4] = [0x00, 0x00, 0x80, 0x7F];

/// Encodes a slice of f32 channels into a JustFloat binary packet.
pub fn encode_justfloat(channels: &[f32]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(channels.len() * 4 + 4);
    for &ch in channels {
        buf.extend_from_slice(&ch.to_le_bytes());
    }
    buf.extend_from_slice(&JUSTFLOAT_TAIL);
    buf
}

/// Stateful stream parser for VOFA+ JustFloat protocol.
#[derive(Debug, Default)]
pub struct JustFloatParser {
    buffer: Vec<u8>,
    pub valid_frames: u64,
    pub dropped_segments: u64,
}

impl JustFloatParser {
    pub fn new() -> Self {
        Self {
            buffer: Vec::with_capacity(4096),
            valid_frames: 0,
            dropped_segments: 0,
        }
    }

    /// Feeds raw incoming bytes and extracts all complete channel frames.
    pub fn push_bytes(&mut self, data: &[u8]) -> Vec<Vec<f32>> {
        self.buffer.extend_from_slice(data);
        let mut frames = Vec::new();

        while let Some(tail_pos) = find_tail(&self.buffer) {
            let payload_len = tail_pos;
            if payload_len > 0 && payload_len % 4 == 0 {
                let ch_count = payload_len / 4;
                let mut channels = Vec::with_capacity(ch_count);
                let mut has_nan = false;
                for chunk in self.buffer[..payload_len].as_chunks::<4>().0 {
                    let val = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                    if !val.is_finite() {
                        has_nan = true;
                    }
                    channels.push(val);
                }
                if has_nan {
                    self.dropped_segments += 1;
                } else {
                    self.valid_frames += 1;
                    frames.push(channels);
                }
            } else {
                // Empty frame or non-multiple-of-4 garbage before tail -> resync & count drop
                self.dropped_segments += 1;
            }
            self.buffer.drain(..tail_pos + 4);
        }

        // Guard against unbounded buffer growth on corrupted stream without tails
        if self.buffer.len() > 65_536 {
            let drain_len = self.buffer.len() - 4096;
            self.buffer.drain(..drain_len);
            self.dropped_segments += 1;
        }

        frames
    }
}

fn find_tail(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == JUSTFLOAT_TAIL)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_split_chunks() {
        let f1 = encode_justfloat(&[45.0, 44.82, 0.18, 1.42]);
        let f2 = encode_justfloat(&[-10.5, -10.0, -0.5, 0.25]);
        let mut stream = Vec::new();
        stream.extend_from_slice(&f1);
        stream.extend_from_slice(&f2);

        let mut parser = JustFloatParser::new();
        let mid = 11; // split right inside first frame
        let out1 = parser.push_bytes(&stream[..mid]);
        assert!(out1.is_empty());

        let out2 = parser.push_bytes(&stream[mid..]);
        assert_eq!(out2.len(), 2);
        assert_eq!(out2[0], vec![45.0, 44.82, 0.18, 1.42]);
        assert_eq!(out2[1], vec![-10.5, -10.0, -0.5, 0.25]);
        assert_eq!(parser.valid_frames, 2);
        assert_eq!(parser.dropped_segments, 0);
    }

    #[test]
    fn resync_after_garbage_bytes() {
        let mut stream = vec![0xDE, 0xAD, 0xBE]; // 3 misaligned bytes
        stream.extend_from_slice(&JUSTFLOAT_TAIL); // triggers resync drop
        stream.extend_from_slice(&encode_justfloat(&[1.0, 2.0]));

        let mut parser = JustFloatParser::new();
        let out = parser.push_bytes(&stream);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0], vec![1.0, 2.0]);
        assert_eq!(parser.valid_frames, 1);
        assert_eq!(parser.dropped_segments, 1);
    }
}
