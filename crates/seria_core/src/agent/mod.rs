pub mod mcp;
pub mod server;
pub mod state;

#[cfg(test)]
mod tests {
    use super::mcp::handle_mcp_line;
    use super::server::{dispatch_rpc_method, AgentBridgeServer, AgentHost};
    use super::state::{
        AgentBridgeConfig, AgentSharedState, AgentTxPolicy, ConnectionSnapshot, WhitelistCommand,
        WhitelistSlider, WorkspaceSyncPayload,
    };
    use crate::analytics::ControlMetrics;
    use crate::error::AppError;
    use crate::protocol::checksum::ChecksumKind;
    use crate::recorder::{RecordStartConfig, RecordingStatus, RecordingSummary};
    use mcap::MessageStream;
    use serde_json::{json, Value};
    use std::fs;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::sync::{atomic::AtomicBool, Arc, Mutex};
    use std::thread;
    use crate::UiEventEmitter;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    struct DummyHost {
        state: Arc<AgentSharedState>,
        sent: Mutex<Vec<String>>,
    }

    impl DummyHost {
        fn new() -> Self {
            Self {
                state: Arc::new(AgentSharedState::default()),
                sent: Mutex::new(Vec::new()),
            }
        }
    }

    impl AgentHost for DummyHost {
        fn agent_state(&self) -> &Arc<AgentSharedState> {
            &self.state
        }
        fn recording_status(&self) -> Result<RecordingStatus, AppError> {
            Ok(RecordingStatus::default())
        }
        fn start_recording(&self, _cfg: RecordStartConfig) -> Result<RecordingStatus, AppError> {
            Err(AppError::Message("unused".into()))
        }
        fn stop_recording(&self) -> Result<RecordingSummary, AppError> {
            Err(AppError::Message("unused".into()))
        }
        fn add_record_marker(&self, _label: String, _note: String) -> Result<(), AppError> {
            Ok(())
        }
        fn send_payload(
            &self,
            payload: String,
            _mode: String,
            _line_ending: String,
            _checksum: ChecksumKind,
        ) -> Result<(), AppError> {
            self.sent.lock().unwrap().push(payload);
            Ok(())
        }
        fn ui_emitter(&self) -> Option<Arc<dyn UiEventEmitter>> {
            None
        }
    }

    fn seed_connected_state(state: &AgentSharedState) {
        state.on_connect(ConnectionSnapshot {
            connected: true,
            source_kind: "mock".into(),
            endpoint: "MOCK://demo-6ch-1khz".into(),
            protocol: "just_float".into(),
            baud_rate: 921600,
            data_bits: 8,
            parity: "none".into(),
            stop_bits: 1,
            flow_control: "none".into(),
            sample_rate_hz: 1000.0,
            timebase_mode: "fixed_rate".into(),
        });

        let mut ts = Vec::with_capacity(500);
        let mut ch0 = Vec::with_capacity(500);
        let mut ch1 = Vec::with_capacity(500);
        for i in 0..500 {
            ts.push(i as f64);
            ch0.push(i as f32 * 0.1);
            ch1.push(-(i as f32) * 0.2);
        }
        state.push_batch(
            &ts,
            &[ch0, ch1],
            2,
            ControlMetrics::default(),
            1000.0,
            0,
            8000.0,
        );
        state.push_raw_rx(&[0xAA, 0x55, 0x41, 0x42]);
        state.sync_workspace(WorkspaceSyncPayload {
            sliders: vec![WhitelistSlider {
                id: "sl_1".into(),
                name: "kp".into(),
                val: 1.0,
                min: 0.0,
                max: 10.0,
                step: 0.1,
                digits: 2,
                template: "set {{name}}={{val}}".into(),
                mode: "text".into(),
                line_ending: "lf".into(),
                checksum: ChecksumKind::None,
            }],
            commands: vec![WhitelistCommand {
                id: "cmd_1".into(),
                name: "zero".into(),
                payload: "ZERO".into(),
                mode: "text".into(),
                line_ending: "lf".into(),
                checksum: ChecksumKind::None,
            }],
            channel_aliases: [(0, "pos_ref".into())].into_iter().collect(),
            channel_units: [(0, "rad".into())].into_iter().collect(),
            sessions_dir: String::new(),
        });
    }

    #[test]
    fn capture_ring_raw_window_and_hex() {
        let state = AgentSharedState::default();
        seed_connected_state(&state);

        let win = state.get_raw_window(Some(vec![0, 1]), Some(100.0), 50);
        assert_eq!(win["returnedFrames"], 50);
        assert_eq!(win["truncated"], true);
        let ts = win["timestampsMs"].as_array().unwrap();
        assert_eq!(ts.first().unwrap().as_f64().unwrap(), 450.0);
        assert_eq!(ts.last().unwrap().as_f64().unwrap(), 499.0);

        let hex = state.get_raw_hex(16);
        assert_eq!(hex["byteCount"], 4);
        assert_eq!(hex["hex"], "AA 55 41 42");
        assert_eq!(hex["ascii"], ".UAB");
    }

    #[test]
    fn dump_snapshot_csv_mcap_bin() {
        let state = AgentSharedState::default();
        seed_connected_state(&state);
        let tmp = std::env::temp_dir().join(format!(
            "seria_agent_dump_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let tmp_str = tmp.to_string_lossy().into_owned();

        let csv_res = state.dump_snapshot("csv", None, Some(&tmp_str)).unwrap();
        assert_eq!(csv_res["frames"], 500);
        let csv_text = fs::read_to_string(csv_res["path"].as_str().unwrap()).unwrap();
        assert!(csv_text.starts_with("time_s,pos_ref (rad),CH1\n"));
        assert_eq!(csv_text.lines().count(), 501);

        let mcap_res = state.dump_snapshot("mcap", Some(100.0), Some(&tmp_str)).unwrap();
        let mcap_bytes = fs::read(mcap_res["path"].as_str().unwrap()).unwrap();
        let count = MessageStream::new(&mcap_bytes).unwrap().count();
        assert_eq!(count, 101); // t=399..=499 within 100ms window

        let bin_res = state.dump_snapshot("bin", None, Some(&tmp_str)).unwrap();
        let bin_bytes = fs::read(bin_res["path"].as_str().unwrap()).unwrap();
        assert_eq!(bin_bytes, vec![0xAA, 0x55, 0x41, 0x42]);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn safety_guardrails_slider_and_estop() {
        let host = Arc::new(DummyHost::new());
        seed_connected_state(&host.state);

        // 1. Disabled by default
        assert!(host.state.prepare_slider_tx("kp", 2.0, "test").is_err());

        // 2. Enable whitelist_auto with 25% step cap (max delta = 2.5 on [0..10]) and 200ms cooldown
        host.state.set_config(AgentBridgeConfig {
            enabled: true,
            port: 17420,
            tx_policy: AgentTxPolicy::WhitelistAuto,
            max_step_ratio: 0.25,
            min_cooldown_ms: 200,
        });

        // Out of range
        assert!(host.state.prepare_slider_tx("kp", 12.0, "oob").is_err());
        // Excessive step (1.0 -> 5.0 = 4.0 > 2.5)
        assert!(host.state.prepare_slider_tx("kp", 5.0, "big jump").is_err());

        // Valid step (1.0 -> 2.5)
        let stop = AtomicBool::new(false);
        let ok = dispatch_rpc_method(
            "seria_set_slider",
            &json!({ "name": "kp", "value": 2.5, "reason": "step" }),
            host.as_ref(),
            &stop,
        )
        .unwrap();
        assert_eq!(ok["appliedValue"], 2.5);
        assert_eq!(host.sent.lock().unwrap().as_slice(), &["set kp=2.50"]);

        // Immediate second call hits cooldown
        assert!(host.state.prepare_slider_tx("kp", 3.0, "fast").is_err());

        thread::sleep(Duration::from_millis(220));
        // E-STOP locks policy back to Disabled
        host.state.lock_by_estop(None);
        assert!(host.state.prepare_slider_tx("kp", 3.0, "after estop").is_err());
        assert_eq!(host.state.status(true).tx_policy, AgentTxPolicy::Disabled);
        assert!(host.state.status(true).estop_locked);
    }

    #[test]
    fn confirm_policy_approval_and_rejection() {
        let state = Arc::new(AgentSharedState::default());
        seed_connected_state(&state);
        state.set_config(AgentBridgeConfig {
            enabled: true,
            port: 17420,
            tx_policy: AgentTxPolicy::Confirm,
            max_step_ratio: 0.5,
            min_cooldown_ms: 0,
        });

        let (_, tx) = state.prepare_slider_tx("kp", 2.0, "test confirm").unwrap();
        let state_bg = state.clone();
        let h1 = thread::spawn(move || state_bg.request_human_approval(&tx, None).unwrap());

        let mut act_id = None;
        for _ in 0..40 {
            if let Some(p) = state.status(true).pending_action {
                act_id = Some(p.id);
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        state.resolve_pending_action(&act_id.unwrap(), true).unwrap();
        assert!(h1.join().unwrap());

        let (_, tx2) = state.prepare_slider_tx("kp", 3.0, "test reject").unwrap();
        let state_bg2 = state.clone();
        let h2 = thread::spawn(move || state_bg2.request_human_approval(&tx2, None).unwrap());
        let mut act_id2 = None;
        for _ in 0..40 {
            if let Some(p) = state.status(true).pending_action {
                act_id2 = Some(p.id);
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        state.resolve_pending_action(&act_id2.unwrap(), false).unwrap();
        assert!(!h2.join().unwrap());
    }

    #[test]
    fn http_rpc_auth_and_dispatch() {
        let host = Arc::new(DummyHost::new());
        seed_connected_state(&host.state);

        let disc_path = std::env::temp_dir().join(format!(
            "seria_bridge_test_{}.json",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));

        let mut srv = AgentBridgeServer::default();
        srv.start(
            &AgentBridgeConfig {
                enabled: true,
                port: 0,
                tx_policy: AgentTxPolicy::Disabled,
                max_step_ratio: 0.25,
                min_cooldown_ms: 300,
            },
            host.clone(),
            Some(disc_path.clone()),
        )
        .unwrap();

        let disc_raw = fs::read_to_string(&disc_path).unwrap();
        let disc: Value = serde_json::from_str(&disc_raw).unwrap();
        let port = disc["port"].as_u64().unwrap() as u16;
        let token = disc["token"].as_str().unwrap();

        let send_http = |auth: Option<&str>, body: &str| -> (u16, String) {
            let mut s = TcpStream::connect(format!("127.0.0.1:{port}")).unwrap();
            let auth_hdr = auth
                .map(|t| format!("Authorization: Bearer {t}\r\n"))
                .unwrap_or_default();
            let req = format!(
                "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth_hdr}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            s.write_all(req.as_bytes()).unwrap();
            s.flush().unwrap();
            let mut resp = String::new();
            s.read_to_string(&mut resp).unwrap();
            let code = resp
                .lines()
                .next()
                .unwrap()
                .split_whitespace()
                .nth(1)
                .unwrap()
                .parse::<u16>()
                .unwrap();
            let body_part = resp.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
            (code, body_part)
        };

        let body = r#"{"jsonrpc":"2.0","id":1,"method":"seria_get_status","params":{}}"#;
        let (code_unauth, _) = send_http(None, body);
        assert_eq!(code_unauth, 401);

        let (code_ok, resp_body) = send_http(Some(token), body);
        assert_eq!(code_ok, 200);
        let parsed: Value = serde_json::from_str(&resp_body).unwrap();
        assert_eq!(parsed["result"]["connected"], true);
        assert_eq!(parsed["result"]["bufferedFrames"], 500);

        srv.stop();
        assert!(!disc_path.exists());
    }

    #[test]
    fn mcp_stdio_handshake_and_tools() {
        let host = DummyHost::new();
        seed_connected_state(&host.state);
        let stop = AtomicBool::new(false);
        let caller = |method: &str, params: &Value| -> Result<Value, String> {
            dispatch_rpc_method(method, params, &host, &stop).map_err(|(_, m)| m)
        };

        let init = handle_mcp_line(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}"#,
            &caller,
        )
        .unwrap();
        let init_v: Value = serde_json::from_str(&init).unwrap();
        assert_eq!(init_v["result"]["serverInfo"]["name"], "seria");

        assert!(handle_mcp_line(
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            &caller
        )
        .is_none());

        let list = handle_mcp_line(
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}"#,
            &caller,
        )
        .unwrap();
        let list_v: Value = serde_json::from_str(&list).unwrap();
        assert_eq!(list_v["result"]["tools"].as_array().unwrap().len(), 9);

        let call = handle_mcp_line(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"seria_get_raw_window","arguments":{"maxFrames":10}}}"#,
            &caller,
        )
        .unwrap();
        let call_v: Value = serde_json::from_str(&call).unwrap();
        assert_eq!(call_v["result"]["isError"], false);
        let text = call_v["result"]["content"][0]["text"].as_str().unwrap();
        let inner: Value = serde_json::from_str(text).unwrap();
        assert_eq!(inner["returnedFrames"], 10);
    }

    #[test]
    fn capture_ring_supports_64_raw_plus_derived_channels_lazily() {
        let state = AgentSharedState::default();
        let mut chs: Vec<Vec<f32>> = (0..72).map(|_| Vec::new()).collect();
        chs[0] = vec![1.0, 2.0];
        chs[63] = vec![63.5, 64.5];
        chs[71] = vec![-7.0, -8.0];
        state.push_batch(
            &[0.0, 1.0],
            &chs,
            64,
            ControlMetrics::default(),
            1000.0,
            0,
            0.0,
        );
        let win = state.get_raw_window(Some(vec![0, 63, 71]), None, 10);
        assert_eq!(win["returnedFrames"], 2);
        assert_eq!(win["values"][0][1], 2.0);
        assert_eq!(win["values"][1][1], 64.5);
        assert_eq!(win["values"][2][1], -8.0);
    }
}
