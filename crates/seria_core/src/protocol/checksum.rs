use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ChecksumKind {
    #[default]
    None,
    Sum8,
    Xor8,
    Crc8,
    Crc16Modbus,
    Crc16Ccitt,
    Crc32,
}

impl ChecksumKind {
    pub fn byte_len(self) -> usize {
        match self {
            Self::None => 0,
            Self::Sum8 | Self::Xor8 | Self::Crc8 => 1,
            Self::Crc16Modbus | Self::Crc16Ccitt => 2,
            Self::Crc32 => 4,
        }
    }
}

pub fn crc8_maxim(data: &[u8]) -> u8 {
    let mut crc = 0x00u8;
    for &b in data {
        crc ^= b;
        for _ in 0..8 {
            if crc & 0x01 != 0 {
                crc = (crc >> 1) ^ 0x8C;
            } else {
                crc >>= 1;
            }
        }
    }
    crc
}

pub fn crc16_modbus(data: &[u8]) -> u16 {
    let mut crc = 0xFFFFu16;
    for &b in data {
        crc ^= b as u16;
        for _ in 0..8 {
            if crc & 0x0001 != 0 {
                crc = (crc >> 1) ^ 0xA001;
            } else {
                crc >>= 1;
            }
        }
    }
    crc
}

pub fn crc16_ccitt(data: &[u8]) -> u16 {
    let mut crc = 0xFFFFu16;
    for &b in data {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            if crc & 0x8000 != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

pub fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

pub fn compute_checksum_bytes(kind: ChecksumKind, data: &[u8]) -> Vec<u8> {
    match kind {
        ChecksumKind::None => Vec::new(),
        ChecksumKind::Sum8 => {
            let sum = data.iter().fold(0u8, |acc, &b| acc.wrapping_add(b));
            vec![sum]
        }
        ChecksumKind::Xor8 => {
            let xor = data.iter().fold(0u8, |acc, &b| acc ^ b);
            vec![xor]
        }
        ChecksumKind::Crc8 => vec![crc8_maxim(data)],
        ChecksumKind::Crc16Modbus => crc16_modbus(data).to_le_bytes().to_vec(),
        ChecksumKind::Crc16Ccitt => crc16_ccitt(data).to_be_bytes().to_vec(),
        ChecksumKind::Crc32 => crc32_ieee(data).to_le_bytes().to_vec(),
    }
}

pub fn append_checksum(kind: ChecksumKind, buf: &mut Vec<u8>) {
    let tail = compute_checksum_bytes(kind, buf);
    buf.extend_from_slice(&tail);
}

pub fn verify_checksum(kind: ChecksumKind, frame_with_checksum: &[u8]) -> bool {
    let clen = kind.byte_len();
    if clen == 0 {
        return true;
    }
    if frame_with_checksum.len() <= clen {
        return false;
    }
    let split = frame_with_checksum.len() - clen;
    let expected = compute_checksum_bytes(kind, &frame_with_checksum[..split]);
    expected.as_slice() == &frame_with_checksum[split..]
}

pub fn parse_hex_bytes(input: &str) -> Result<Vec<u8>, String> {
    let clean: String = input
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("")
        .replace("0x", "")
        .replace("0X", "")
        .replace(',', "");
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    if !clean.len().is_multiple_of(2) {
        return Err("HEX 字节长度必须为偶数".into());
    }
    let mut out = Vec::with_capacity(clean.len() / 2);
    for pair in clean.as_bytes().as_chunks::<2>().0 {
        let s = std::str::from_utf8(pair).map_err(|_| "无效的 UTF-8 字符".to_string())?;
        let byte = u8::from_str_radix(s, 16)
            .map_err(|_| format!("无效的十六进制字节: {s}"))?;
        out.push(byte);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksum_standard_vectors() {
        let data = b"123456789";
        assert_eq!(compute_checksum_bytes(ChecksumKind::Crc16Modbus, data), vec![0x37, 0x4B]);
        assert_eq!(compute_checksum_bytes(ChecksumKind::Crc16Ccitt, data), vec![0x29, 0xB1]);
        assert_eq!(compute_checksum_bytes(ChecksumKind::Sum8, &[1, 2, 255]), vec![2]);
        assert_eq!(compute_checksum_bytes(ChecksumKind::Xor8, &[0xAA, 0x55]), vec![0xFF]);
        assert_eq!(crc32_ieee(data), 0xCBF4_3926);

        let mut msg = vec![0xAA, 0x55, 0x01, 0x02];
        append_checksum(ChecksumKind::Crc8, &mut msg);
        assert!(verify_checksum(ChecksumKind::Crc8, &msg));
        msg[2] ^= 0xFF;
        assert!(!verify_checksum(ChecksumKind::Crc8, &msg));
    }

    #[test]
    fn hex_parser_handles_spaces_and_prefixes() {
        assert_eq!(
            parse_hex_bytes("0xAA, 0x55 01 ff").unwrap(),
            vec![0xAA, 0x55, 0x01, 0xFF]
        );
        assert!(parse_hex_bytes("AAB").is_err());
        assert!(parse_hex_bytes("ZZ").is_err());
    }
}
