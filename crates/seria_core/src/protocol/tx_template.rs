use crate::error::AppError;
use crate::protocol::checksum::{append_checksum, parse_hex_bytes, ChecksumKind};

fn encode_binary_spec(v: f64, spec: &str) -> Result<String, AppError> {
    let bytes: Vec<u8> = match spec.to_ascii_lowercase().as_str() {
        "f32_le" => (v as f32).to_le_bytes().to_vec(),
        "f32_be" => (v as f32).to_be_bytes().to_vec(),
        "f64_le" => v.to_le_bytes().to_vec(),
        "f64_be" => v.to_be_bytes().to_vec(),
        "i16_le" => (v.round().clamp(i16::MIN as f64, i16::MAX as f64) as i16)
            .to_le_bytes()
            .to_vec(),
        "i16_be" => (v.round().clamp(i16::MIN as f64, i16::MAX as f64) as i16)
            .to_be_bytes()
            .to_vec(),
        "u16_le" => (v.round().clamp(0.0, u16::MAX as f64) as u16)
            .to_le_bytes()
            .to_vec(),
        "u16_be" => (v.round().clamp(0.0, u16::MAX as f64) as u16)
            .to_be_bytes()
            .to_vec(),
        "i32_le" => (v.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32)
            .to_le_bytes()
            .to_vec(),
        "i32_be" => (v.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32)
            .to_be_bytes()
            .to_vec(),
        "u32_le" => (v.round().clamp(0.0, u32::MAX as f64) as u32)
            .to_le_bytes()
            .to_vec(),
        "u32_be" => (v.round().clamp(0.0, u32::MAX as f64) as u32)
            .to_be_bytes()
            .to_vec(),
        "i8" => vec![(v.round().clamp(i8::MIN as f64, i8::MAX as f64) as i8) as u8],
        "u8" => vec![v.round().clamp(0.0, u8::MAX as f64) as u8],
        other => {
            return Err(AppError::Message(format!(
                "不支持的二进制格式 `{other}`（可用: f32_le/f32_be/f64_le/f64_be/i16_le/i16_be/u16_le/u16_be/i32_le/i32_be/u32_le/u32_be/i8/u8）"
            )));
        }
    };

    Ok(bytes
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(" "))
}

fn format_text_spec(v: f64, spec: &str, default_digits: usize) -> Result<String, AppError> {
    let s = spec.trim();
    if s.is_empty() {
        return Ok(format!("{v:.default_digits$}"));
    }
    if let Some(rest) = s.strip_prefix('.').and_then(|r| r.strip_suffix('f')) {
        let prec: usize = rest
            .parse()
            .map_err(|_| AppError::Message(format!("无效的小数精度格式 `{s}`")))?;
        return Ok(format!("{v:.prec$}", prec = prec.min(10)));
    }
    match s.to_ascii_lowercase().as_str() {
        "i32" => Ok(format!("{}", v.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32)),
        "i16" => Ok(format!("{}", v.round().clamp(i16::MIN as f64, i16::MAX as f64) as i16)),
        "u16" => Ok(format!("{}", v.round().clamp(0.0, u16::MAX as f64) as u16)),
        "i8" => Ok(format!("{}", v.round().clamp(i8::MIN as f64, i8::MAX as f64) as i8)),
        "u8" => Ok(format!("{}", v.round().clamp(0.0, u8::MAX as f64) as u8)),
        other => Err(AppError::Message(format!(
            "文本模式不支持格式 `{other}`（可用: .Nf / i32 / i16 / u16 / i8 / u8）"
        ))),
    }
}

fn eval_val_token(expr: &str, value: f64, digits: usize, is_hex: bool) -> Result<String, AppError> {
    let (lhs, spec) = match expr.split_once(':') {
        Some((a, b)) => (a.trim(), Some(b.trim())),
        None => (expr.trim(), None),
    };

    let scale = if lhs == "val" {
        1.0
    } else if let Some(mult) = lhs.strip_prefix("val*") {
        let parsed: f64 = mult
            .trim()
            .parse()
            .map_err(|_| AppError::Message(format!("无效的缩放系数 `*{mult}`")))?;
        if !parsed.is_finite() {
            return Err(AppError::Message(format!("缩放系数必须为有限数值: `{mult}`")));
        }
        parsed
    } else {
        return Err(AppError::Message(format!("不支持的模板表达式 `{{{{{expr}}}}}`")));
    };

    let v = value * scale;
    if !v.is_finite() {
        return Err(AppError::Message("模板参数值必须为有限数值".into()));
    }

    if is_hex {
        let Some(fmt) = spec.filter(|s| !s.is_empty()) else {
            return Err(AppError::Message(
                "HEX 模板必须指定二进制类型（如 {{val:f32_le}}、{{val*100:i16_be}}、{{val:u8}}）"
                    .into(),
            ));
        };
        encode_binary_spec(v, fmt)
    } else {
        format_text_spec(v, spec.unwrap_or(""), digits)
    }
}

pub fn render_template_preview(
    template: &str,
    name: &str,
    value: f64,
    digits: usize,
    mode: &str,
) -> Result<String, AppError> {
    let is_hex = mode.eq_ignore_ascii_case("hex");
    let mut out = String::with_capacity(template.len() + 16);
    let mut rest = template;

    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find("}}") else {
            return Err(AppError::Message("模板占位符缺少闭合 `}}`".into()));
        };
        let token = after_open[..end].trim();
        if token == "name" {
            out.push_str(name);
        } else if token.starts_with("val") {
            let rendered = eval_val_token(token, value, digits, is_hex)?;
            out.push_str(&rendered);
        } else {
            out.push_str("{{");
            out.push_str(&after_open[..end]);
            out.push_str("}}");
        }
        rest = &after_open[end + 2..];
    }
    out.push_str(rest);
    Ok(out)
}

pub fn render_template_bytes(
    template: &str,
    name: &str,
    value: f64,
    digits: usize,
    mode: &str,
    line_ending: &str,
    checksum: ChecksumKind,
) -> Result<Vec<u8>, AppError> {
    let rendered = render_template_preview(template, name, value, digits, mode)?;
    let mut bytes = if mode.eq_ignore_ascii_case("hex") {
        parse_hex_bytes(&rendered).map_err(AppError::Message)?
    } else {
        let mut buf = rendered.into_bytes();
        match line_ending {
            "lf" if !buf.ends_with(b"\n") => buf.push(b'\n'),
            "crlf" if !buf.ends_with(b"\r\n") => buf.extend_from_slice(b"\r\n"),
            _ => {}
        }
        buf
    };
    if !bytes.is_empty() {
        append_checksum(checksum, &mut bytes);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_hex_f32_le_with_crc16_modbus() {
        let bytes = render_template_bytes(
            "AA 55 01 {{val:f32_le}}",
            "kp",
            -12.5,
            2,
            "hex",
            "none",
            ChecksumKind::Crc16Modbus,
        )
        .unwrap();
        assert_eq!(bytes.len(), 9);
        assert_eq!(&bytes[..3], &[0xAA, 0x55, 0x01]);
        assert_eq!(&bytes[3..7], &(-12.5f32).to_le_bytes());

        let mut expected = bytes[..7].to_vec();
        append_checksum(ChecksumKind::Crc16Modbus, &mut expected);
        assert_eq!(bytes, expected);
    }

    #[test]
    fn renders_scaled_i16_be_and_u8_hex() {
        let bytes = render_template_bytes(
            "AA 55 {{val*100:i16_be}}",
            "speed",
            -3.25,
            2,
            "hex",
            "none",
            ChecksumKind::None,
        )
        .unwrap();
        assert_eq!(bytes, vec![0xAA, 0x55, 0xFE, 0xBB]);

        let u8_bytes = render_template_bytes(
            "01 {{val:u8}}",
            "pwm",
            255.4,
            0,
            "hex",
            "none",
            ChecksumKind::None,
        )
        .unwrap();
        assert_eq!(u8_bytes, vec![0x01, 0xFF]);
    }

    #[test]
    fn renders_text_precision_and_rejects_untyped_hex_val() {
        let txt = render_template_bytes(
            "set {{name}}={{val:.3f}}",
            "kp",
            1.25,
            2,
            "text",
            "lf",
            ChecksumKind::None,
        )
        .unwrap();
        assert_eq!(txt, b"set kp=1.250\n");

        let err = render_template_bytes(
            "AA 55 {{val}}",
            "kp",
            1.25,
            2,
            "hex",
            "none",
            ChecksumKind::None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("f32_le"));
    }
}
