use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("串口访问权限不足 ({port})。请将当前用户加入 `dialout`（Debian/Ubuntu）或 `uucp`（Arch/openSUSE）用户组后重新登录，或配置 udev `TAG+=\"uaccess\"` 规则。")]
    PermissionDenied { port: String },

    #[error("串口正被占用 ({port}): {hint}")]
    PortBusy { port: String, hint: String },

    #[error("串口打开失败 ({port}): {reason}")]
    SerialOpen { port: String, reason: String },

    #[error("当前未连接任何串口")]
    NotConnected,

    #[error("I/O 错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("{0}")]
    Message(String),
}

pub fn classify_serial_error(
    port: &str,
    kind: serialport::ErrorKind,
    msg: &str,
    is_windows: bool,
) -> AppError {
    let lower = msg.to_ascii_lowercase();

    if is_windows {
        if kind == serialport::ErrorKind::NoDevice
            || lower.contains("access is denied")
            || msg.contains("拒绝访问")
            || lower.contains("os error 5")
            || lower.contains("in use")
        {
            if lower.contains("access is denied")
                || msg.contains("拒绝访问")
                || lower.contains("os error 5")
                || lower.contains("in use")
            {
                return AppError::PortBusy {
                    port: port.to_string(),
                    hint: "该 COM 口已被其他程序（如 Keil、Arduino IDE 或其他串口助手）独占打开，请先关闭占用程序后重试。".to_string(),
                };
            }
            return AppError::SerialOpen {
                port: port.to_string(),
                reason: format!("未找到设备或已拔出 ({msg})"),
            };
        }
        return AppError::SerialOpen {
            port: port.to_string(),
            reason: msg.to_string(),
        };
    }

    if kind == serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied)
        || lower.contains("permission denied")
        || lower.contains("eacces")
    {
        return AppError::PermissionDenied {
            port: port.to_string(),
        };
    }

    if kind == serialport::ErrorKind::NoDevice
        && (lower.contains("busy") || lower.contains("resource"))
    {
        return AppError::PortBusy {
            port: port.to_string(),
            hint: "设备正被其他进程或系统服务占用（常见如 ModemManager、brltty 或其他串口终端持有 TIOCEXCL 锁）。".to_string(),
        };
    }

    AppError::SerialOpen {
        port: port.to_string(),
        reason: msg.to_string(),
    }
}

impl AppError {
    pub fn from_serial_error(port: &str, err: serialport::Error) -> Self {
        let kind = err.kind();
        let msg = err.to_string();
        classify_serial_error(port, kind, &msg, cfg!(target_os = "windows"))
    }
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_windows_access_denied_as_port_busy() {
        let en = classify_serial_error(
            "COM3",
            serialport::ErrorKind::NoDevice,
            "Access is denied.",
            true,
        );
        assert!(matches!(en, AppError::PortBusy { .. }), "got {en:?}");
        assert!(en.to_string().contains("Keil"));

        let zh = classify_serial_error(
            "COM7",
            serialport::ErrorKind::NoDevice,
            "拒绝访问。",
            true,
        );
        assert!(matches!(zh, AppError::PortBusy { .. }), "got {zh:?}");
    }

    #[test]
    fn classifies_windows_missing_device_as_serial_open() {
        let err = classify_serial_error(
            "COM9",
            serialport::ErrorKind::NoDevice,
            "The system cannot find the file specified.",
            true,
        );
        assert!(matches!(err, AppError::SerialOpen { .. }), "got {err:?}");
        assert!(err.to_string().contains("未找到设备"));
    }

    #[test]
    fn classifies_linux_eacces_and_ebusy() {
        let perm = classify_serial_error(
            "/dev/ttyACM0",
            serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied),
            "Permission denied",
            false,
        );
        assert!(matches!(perm, AppError::PermissionDenied { .. }));
        assert!(perm.to_string().contains("dialout"));
        assert!(perm.to_string().contains("uucp"));
        assert!(perm.to_string().contains("uaccess"));

        let busy = classify_serial_error(
            "/dev/ttyUSB0",
            serialport::ErrorKind::NoDevice,
            "Device or resource busy",
            false,
        );
        assert!(matches!(busy, AppError::PortBusy { .. }));
        assert!(busy.to_string().contains("ModemManager"));
        assert!(busy.to_string().contains("brltty"));
    }
}
