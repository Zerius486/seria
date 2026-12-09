use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("串口访问权限不足 ({port})。请在终端执行 `sudo usermod -aG dialout $USER` 并重新登录后再试。")]
    PermissionDenied { port: String },

    #[error("串口打开失败 ({port}): {reason}")]
    SerialOpen { port: String, reason: String },

    #[error("当前未连接任何串口")]
    NotConnected,

    #[error("I/O 错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("{0}")]
    Message(String),
}

impl AppError {
    pub fn from_serial_error(port: &str, err: serialport::Error) -> Self {
        match err.kind() {
            serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied) => {
                Self::PermissionDenied {
                    port: port.to_string(),
                }
            }
            _ => {
                let msg = err.to_string();
                if msg.to_lowercase().contains("permission denied") {
                    Self::PermissionDenied {
                        port: port.to_string(),
                    }
                } else {
                    Self::SerialOpen {
                        port: port.to_string(),
                        reason: msg,
                    }
                }
            }
        }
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
