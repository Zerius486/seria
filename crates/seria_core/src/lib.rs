pub mod agent;
pub mod analytics;
pub mod error;
pub mod layout_preview;
pub mod protocol;
pub mod recorder;
pub mod serial;

pub trait TelemetrySink: Send + Sync + 'static {
    fn send(&self, event: serial::TelemetryEvent) -> bool;
}

pub trait UiEventEmitter: Send + Sync + 'static {
    fn emit_event(&self, event: &str, payload: serde_json::Value);
}
