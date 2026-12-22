use super::checksum::{parse_hex_bytes, verify_checksum, ChecksumKind};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StructFieldType {
    U8,
    I8,
    U16,
    I16,
    U32,
    I32,
    F32,
}

impl StructFieldType {
    pub fn byte_len(self) -> usize {
        match self {
            Self::U8 | Self::I8 => 1,
            Self::U16 | Self::I16 => 2,
            Self::U32 | Self::I32 | Self::F32 => 4,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Endianness {
    #[default]
    Le,
    Be,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StructField {
    pub name: String,
    pub data_type: StructFieldType,
    #[serde(default)]
    pub endian: Endianness,
    #[serde(default = "default_scale")]
    pub scale: f32,
}

fn default_scale() -> f32 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StructSchema {
    pub header_hex: String,
    pub fields: Vec<StructField>,
    #[serde(default)]
    pub checksum: ChecksumKind,
}

impl Default for StructSchema {
    fn default() -> Self {
        Self {
            header_hex: "AA 55".into(),
            fields: vec![
                StructField {
                    name: "ch0".into(),
                    data_type: StructFieldType::I16,
                    endian: Endianness::Le,
                    scale: 0.01,
                },
                StructField {
                    name: "ch1".into(),
                    data_type: StructFieldType::I16,
                    endian: Endianness::Le,
                    scale: 0.01,
                },
            ],
            checksum: ChecksumKind::Crc16Modbus,
        }
    }
}

#[derive(Debug)]
pub struct CustomStructParser {
    buffer: Vec<u8>,
    header: Vec<u8>,
    fields: Vec<StructField>,
    checksum: ChecksumKind,
    payload_len: usize,
    total_frame_len: usize,
    names_emitted: bool,
    pub valid_frames: u64,
    pub dropped_segments: u64,
}

impl CustomStructParser {
    pub fn new(schema: StructSchema) -> Self {
        let header = parse_hex_bytes(&schema.header_hex).unwrap_or_else(|_| vec![0xAA, 0x55]);
        let payload_len: usize = schema.fields.iter().map(|f| f.data_type.byte_len()).sum();
        let total_frame_len = header.len() + payload_len + schema.checksum.byte_len();

        Self {
            buffer: Vec::with_capacity(4096),
            header,
            fields: schema.fields,
            checksum: schema.checksum,
            payload_len,
            total_frame_len,
            names_emitted: false,
            valid_frames: 0,
            dropped_segments: 0,
        }
    }

    pub fn field_names(&self) -> Vec<String> {
        self.fields
            .iter()
            .map(|f| f.name.trim().to_string())
            .collect()
    }

    pub fn take_detected_names(&mut self) -> Option<Vec<String>> {
        if self.names_emitted || self.valid_frames == 0 {
            return None;
        }
        let names = self.field_names();
        if names.iter().all(|n| n.is_empty()) {
            return None;
        }
        self.names_emitted = true;
        Some(names)
    }

    pub fn push_bytes(&mut self, data: &[u8]) -> Vec<Vec<f32>> {
        self.buffer.extend_from_slice(data);
        let mut frames = Vec::new();

        if self.fields.is_empty() || self.total_frame_len == 0 {
            self.buffer.clear();
            return frames;
        }

        loop {
            if self.buffer.len() < self.total_frame_len {
                break;
            }

            let start_pos = if self.header.is_empty() {
                Some(0)
            } else {
                self.buffer
                    .windows(self.header.len())
                    .position(|w| w == self.header.as_slice())
            };

            let Some(pos) = start_pos else {
                // Keep trailing header.len() - 1 bytes in case header spans across packets
                let keep = self.header.len().saturating_sub(1);
                if self.buffer.len() > keep {
                    let drop_len = self.buffer.len() - keep;
                    self.buffer.drain(..drop_len);
                    self.dropped_segments += 1;
                }
                break;
            };

            if pos > 0 {
                self.buffer.drain(..pos);
                self.dropped_segments += 1;
            }

            if self.buffer.len() < self.total_frame_len {
                break;
            }

            let frame_slice = &self.buffer[..self.total_frame_len];
            if verify_checksum(self.checksum, frame_slice) {
                let mut offset = self.header.len();
                let mut vals = Vec::with_capacity(self.fields.len());
                let mut valid = true;

                for f in &self.fields {
                    let flen = f.data_type.byte_len();
                    let raw = decode_field(&frame_slice[offset..offset + flen], f.data_type, f.endian);
                    let scaled = raw * f.scale;
                    if !scaled.is_finite() {
                        valid = false;
                        break;
                    }
                    vals.push(scaled);
                    offset += flen;
                }

                if valid && offset == self.header.len() + self.payload_len {
                    self.valid_frames += 1;
                    frames.push(vals);
                } else {
                    self.dropped_segments += 1;
                }
                self.buffer.drain(..self.total_frame_len);
            } else {
                // Checksum failed: skip 1 byte to resync on next possible header
                self.buffer.drain(..1);
                self.dropped_segments += 1;
            }
        }

        if self.buffer.len() > 65_536 {
            self.buffer.drain(..self.buffer.len() - 4096);
            self.dropped_segments += 1;
        }

        frames
    }
}

fn decode_field(bytes: &[u8], ty: StructFieldType, endian: Endianness) -> f32 {
    match (ty, endian) {
        (StructFieldType::U8, _) => bytes[0] as f32,
        (StructFieldType::I8, _) => (bytes[0] as i8) as f32,
        (StructFieldType::U16, Endianness::Le) => u16::from_le_bytes([bytes[0], bytes[1]]) as f32,
        (StructFieldType::U16, Endianness::Be) => u16::from_be_bytes([bytes[0], bytes[1]]) as f32,
        (StructFieldType::I16, Endianness::Le) => i16::from_le_bytes([bytes[0], bytes[1]]) as f32,
        (StructFieldType::I16, Endianness::Be) => i16::from_be_bytes([bytes[0], bytes[1]]) as f32,
        (StructFieldType::U32, Endianness::Le) => {
            u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f32
        }
        (StructFieldType::U32, Endianness::Be) => {
            u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f32
        }
        (StructFieldType::I32, Endianness::Le) => {
            i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f32
        }
        (StructFieldType::I32, Endianness::Be) => {
            i32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f32
        }
        (StructFieldType::F32, Endianness::Le) => {
            f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        }
        (StructFieldType::F32, Endianness::Be) => {
            f32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::checksum::append_checksum;

    #[test]
    fn parses_custom_struct_with_crc_and_resyncs_on_corruption() {
        let schema = StructSchema::default();
        let mut parser = CustomStructParser::new(schema);

        let mut pkt = vec![0xAA, 0x55];
        pkt.extend_from_slice(&4482i16.to_le_bytes()); // * 0.01 = 44.82
        pkt.extend_from_slice(&(-1250i16).to_le_bytes()); // * 0.01 = -12.50
        append_checksum(ChecksumKind::Crc16Modbus, &mut pkt);

        let mut bad = pkt.clone();
        bad[3] ^= 0xFF; // corrupt payload byte

        let mut stream = vec![0x00, 0xFF]; // noise
        stream.extend_from_slice(&bad);
        stream.extend_from_slice(&pkt);

        let out = parser.push_bytes(&stream);
        assert_eq!(out.len(), 1);
        assert!((out[0][0] - 44.82).abs() < 1e-3);
        assert!((out[0][1] + 12.50).abs() < 1e-3);
        assert!(parser.dropped_segments > 0);
        assert_eq!(
            parser.take_detected_names(),
            Some(vec!["ch0".to_string(), "ch1".to_string()])
        );
        assert_eq!(parser.take_detected_names(), None);
    }
}
