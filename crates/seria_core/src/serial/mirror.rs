use crate::error::AppError;
use crate::protocol::justfloat::encode_justfloat;
use crossbeam_channel::{bounded, Sender, TrySendError};
use serde::{Deserialize, Serialize};
use std::net::UdpSocket;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use std::thread::{self, JoinHandle};

const MIRROR_QUEUE_CAP: usize = 2048;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum UdpMirrorMode {
    Raw,
    #[default]
    JustFloat,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UdpMirrorConfig {
    pub enabled: bool,
    pub target_port: u16,
    #[serde(default)]
    pub mode: UdpMirrorMode,
}

impl Default for UdpMirrorConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            target_port: 19000,
            mode: UdpMirrorMode::JustFloat,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UdpMirrorStatus {
    pub enabled: bool,
    pub running: bool,
    pub target_port: u16,
    pub mode: UdpMirrorMode,
    pub forwarded_packets: u64,
    pub dropped_packets: u64,
}

enum MirrorMsg {
    Packet(Vec<u8>),
    Stop,
}

#[derive(Clone, Default)]
pub struct UdpMirrorTap {
    raw_enabled: Arc<AtomicBool>,
    jf_enabled: Arc<AtomicBool>,
    tx: Arc<Mutex<Option<Sender<MirrorMsg>>>>,
    forwarded: Arc<AtomicU64>,
    dropped: Arc<AtomicU64>,
}

impl UdpMirrorTap {
    #[inline]
    pub fn is_raw_active(&self) -> bool {
        self.raw_enabled.load(Ordering::Relaxed)
    }

    #[inline]
    pub fn is_justfloat_active(&self) -> bool {
        self.jf_enabled.load(Ordering::Relaxed)
    }

    pub fn forward_raw(&self, bytes: &[u8]) {
        if bytes.is_empty() || !self.is_raw_active() {
            return;
        }
        self.try_enqueue(bytes.to_vec());
    }

    pub fn forward_frame(&self, channels: &[f32]) {
        if channels.is_empty() || !self.is_justfloat_active() {
            return;
        }
        self.try_enqueue(encode_justfloat(channels));
    }

    fn try_enqueue(&self, pkt: Vec<u8>) {
        let guard = match self.tx.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(sender) = guard.as_ref() {
            match sender.try_send(MirrorMsg::Packet(pkt)) {
                Ok(()) => {}
                Err(TrySendError::Full(_)) => {
                    self.dropped.fetch_add(1, Ordering::Relaxed);
                }
                Err(TrySendError::Disconnected(_)) => {}
            }
        }
    }
}

pub struct UdpMirrorManager {
    tap: UdpMirrorTap,
    inner: Mutex<MirrorInner>,
}

struct MirrorInner {
    config: UdpMirrorConfig,
    running: bool,
    worker: Option<JoinHandle<()>>,
}

impl Default for UdpMirrorManager {
    fn default() -> Self {
        Self {
            tap: UdpMirrorTap::default(),
            inner: Mutex::new(MirrorInner {
                config: UdpMirrorConfig::default(),
                running: false,
                worker: None,
            }),
        }
    }
}

impl Drop for UdpMirrorManager {
    fn drop(&mut self) {
        self.stop();
    }
}

impl UdpMirrorManager {
    pub fn tap(&self) -> UdpMirrorTap {
        self.tap.clone()
    }

    pub fn configure(&self, cfg: UdpMirrorConfig) -> Result<UdpMirrorStatus, AppError> {
        self.stop();

        if !cfg.enabled || cfg.target_port == 0 {
            let mut inner = self
                .inner
                .lock()
                .map_err(|_| AppError::Message("UDP Mirror lock poisoned".into()))?;
            inner.config = cfg;
            inner.running = false;
            return Ok(UdpMirrorStatus {
                enabled: inner.config.enabled,
                running: false,
                target_port: inner.config.target_port,
                mode: inner.config.mode,
                forwarded_packets: self.tap.forwarded.load(Ordering::Relaxed),
                dropped_packets: self.tap.dropped.load(Ordering::Relaxed),
            });
        }

        let socket = UdpSocket::bind("127.0.0.1:0")
            .map_err(|e| AppError::Message(format!("UDP Mirror 绑定失败: {e}")))?;
        let target_addr = format!("127.0.0.1:{}", cfg.target_port);
        socket
            .set_nonblocking(true)
            .map_err(|e| AppError::Message(format!("UDP Mirror 配置失败: {e}")))?;

        let (tx, rx) = bounded::<MirrorMsg>(MIRROR_QUEUE_CAP);
        self.tap.forwarded.store(0, Ordering::Relaxed);
        self.tap.dropped.store(0, Ordering::Relaxed);
        let fwd_ctr = self.tap.forwarded.clone();
        let drop_ctr = self.tap.dropped.clone();

        let worker = thread::Builder::new()
            .name("seria-udp-mirror".into())
            .spawn(move || {
                while let Ok(msg) = rx.recv() {
                    match msg {
                        MirrorMsg::Packet(bytes) => {
                            // Keep packet size safe for loopback UDP datagrams
                            for chunk in bytes.chunks(60_000) {
                                match socket.send_to(chunk, &target_addr) {
                                    Ok(_) => {
                                        fwd_ctr.fetch_add(1, Ordering::Relaxed);
                                    }
                                    Err(_) => {
                                        drop_ctr.fetch_add(1, Ordering::Relaxed);
                                    }
                                }
                            }
                        }
                        MirrorMsg::Stop => break,
                    }
                }
            })
            .map_err(AppError::Io)?;

        if let Ok(mut tx_g) = self.tap.tx.lock() {
            *tx_g = Some(tx);
        }
        match cfg.mode {
            UdpMirrorMode::Raw => {
                self.tap.raw_enabled.store(true, Ordering::SeqCst);
                self.tap.jf_enabled.store(false, Ordering::SeqCst);
            }
            UdpMirrorMode::JustFloat => {
                self.tap.raw_enabled.store(false, Ordering::SeqCst);
                self.tap.jf_enabled.store(true, Ordering::SeqCst);
            }
        }

        let mut inner = self
            .inner
            .lock()
            .map_err(|_| AppError::Message("UDP Mirror lock poisoned".into()))?;
        inner.config = cfg;
        inner.running = true;
        inner.worker = Some(worker);

        Ok(UdpMirrorStatus {
            enabled: inner.config.enabled,
            running: true,
            target_port: inner.config.target_port,
            mode: inner.config.mode,
            forwarded_packets: 0,
            dropped_packets: 0,
        })
    }

    pub fn status(&self) -> Result<UdpMirrorStatus, AppError> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| AppError::Message("UDP Mirror lock poisoned".into()))?;
        Ok(UdpMirrorStatus {
            enabled: inner.config.enabled,
            running: inner.running,
            target_port: inner.config.target_port,
            mode: inner.config.mode,
            forwarded_packets: self.tap.forwarded.load(Ordering::Relaxed),
            dropped_packets: self.tap.dropped.load(Ordering::Relaxed),
        })
    }

    pub fn stop(&self) {
        self.tap.raw_enabled.store(false, Ordering::SeqCst);
        self.tap.jf_enabled.store(false, Ordering::SeqCst);
        let sender = self.tap.tx.lock().ok().and_then(|mut g| g.take());
        if let Some(tx) = sender {
            let _ = tx.try_send(MirrorMsg::Stop);
        }
        if let Ok(mut inner) = self.inner.lock() {
            inner.running = false;
            if let Some(h) = inner.worker.take() {
                let _ = h.join();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::justfloat::JustFloatParser;
    use std::time::Duration;

    #[test]
    fn forwards_raw_and_justfloat_over_loopback() {
        let recv = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = recv.local_addr().unwrap().port();
        recv.set_read_timeout(Some(Duration::from_secs(2))).unwrap();

        let mgr = UdpMirrorManager::default();
        let tap = mgr.tap();

        // Raw mode
        let st = mgr
            .configure(UdpMirrorConfig {
                enabled: true,
                target_port: port,
                mode: UdpMirrorMode::Raw,
            })
            .unwrap();
        assert!(st.running);
        tap.forward_raw(b"HELLO");
        let mut buf = [0u8; 256];
        let (n, _) = recv.recv_from(&mut buf).unwrap();
        assert_eq!(&buf[..n], b"HELLO");

        // JustFloat mode
        mgr.configure(UdpMirrorConfig {
            enabled: true,
            target_port: port,
            mode: UdpMirrorMode::JustFloat,
        })
        .unwrap();
        tap.forward_frame(&[1.25, -2.5]);
        let (n2, _) = recv.recv_from(&mut buf).unwrap();
        let mut parser = JustFloatParser::new();
        let frames = parser.push_bytes(&buf[..n2]);
        assert_eq!(frames, vec![vec![1.25, -2.5]]);

        mgr.stop();
        let st_off = mgr.status().unwrap();
        assert!(!st_off.running);
    }
}
