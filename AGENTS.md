# `seria` 工程规范

## 架构与分工
- `src/`：React 19 + TypeScript + Zustand + uPlot 前端画布（`components/`、`features/`、`stores/`、`styles/`、`types/`）。
- `src-tauri/`：Rust Tauri v2 后端（串口 `USB-CDC/TTL/RS485`、UDP/TCP 遥测、协议解析 `JustFloat`/`FireWater`/`Regex KV`/`Custom Struct` 与 `.mcap` 无损录制）。
- `scripts/release-rpm.sh`：openSUSE RPM 构建与 GPG 签名脚本。

## 核心约束
- **高刷与录制隔离**：示波器 125 Hz 抽样渲染与后台 `.mcap` 流式录制不得阻塞串口/网络采集热路径，保持独立线程与环形缓冲边界。
- **E-STOP 安全联锁**：急停按钮必须同时中止定时循环发包并重置发送状态。
- **RPM 签名顺序**：打包产出 `.rpm` 后先 `rpmsign --addsign`，再生成 `.sha256` 并校验。

## 验证与提交
- 前端类型检查与构建：`pnpm run typecheck && pnpm run build`。
- Rust 后端校验：`cargo check --manifest-path src-tauri/Cargo.toml && cargo test --manifest-path src-tauri/Cargo.toml`。
- 提交信息遵循中文 Conventional Commits。
