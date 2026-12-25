# 参与贡献（Contributing）

感谢你关注并参与 `seria` 的开发！`seria` 主要面向 **Windows 11** 与 **Linux**，采用 MITNC-1.1（`LicenseRef-MITNC-1.1`）许可协议。

## 仓库结构

```text
seria/
├── crates/seria_core/   # 纯 Rust 无 GUI 核心库（串口/网络传输、协议解析、派生通道、FFT/指标、MCAP 录制、Agent/Stream/MCP）
├── src-tauri/           # Tauri v2 桌面壳、异步命令桥接与原生插件（dialog）
├── src/                 # React 19 + TypeScript + Zustand + uPlot 前端画布
├── packaging/linux/     # Linux udev 规则（99-seria-udev.rules）
├── scripts/             # 本地打包脚本（release-rpm.sh）
└── docs/                # 数据接口规范与界面截图
```

## 开发环境准备

### 通用依赖

- Node.js 22+ 与 `pnpm` 10+
- Rust stable 工具链（含 `clippy`）

### Linux

**Ubuntu 24.04 / Debian**：

```bash
sudo apt-get update
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  patchelf libudev-dev libssl-dev
```

**openSUSE Tumbleweed**：

```bash
sudo zypper install \
  webkitgtk3-devel gtk3-devel libsoup-devel libopenssl-devel \
  librsvg-devel libayatana-appindicator3-devel systemd-devel
```

**Arch Linux**：

```bash
sudo pacman -S --needed webkit2gtk-4.1 libayatana-appindicator librsvg patchelf openssl
```

**免 root 访问 USB 串口（推荐）**：

```bash
sudo install -Dm644 packaging/linux/99-seria-udev.rules /etc/udev/rules.d/99-seria-udev.rules
sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=tty
```

> 若使用未列入规则文件的串口芯片，可将当前用户加入串口组（Ubuntu/openSUSE 为 `dialout`，Arch 为 `uucp`）后重新登录，或向 `packaging/linux/99-seria-udev.rules` 提交 PR 补充 VID。

### Windows 11

安装 [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)（勾选 C++ 桌面开发）、WebView2 Runtime、Rust (`msvc` toolchain) 与 Node.js / pnpm。

## 运行与本地校验

```bash
# 安装前端依赖
pnpm install --frozen-lockfile

# 启动桌面开发环境（Linux Wayland + NVIDIA 出现 DMABUF 问题时使用 tauri:dev:wayland）
pnpm tauri:dev
# pnpm tauri:dev:wayland

# 提交前必跑校验（无 webkit2gtk / libudev 头文件的主机也可运行 core 与前端校验）
pnpm run typecheck && pnpm run build
cargo test -p seria_core
cargo clippy -p seria_core --all-targets -- -D warnings

# 完整工作区检查（需要平台桌面依赖）
cargo check --workspace
```

### RPM 打包（openSUSE / Fedora）

```bash
# 维护者默认签名模式（需配置 %_gpg_name 与 rpmsign）
./scripts/release-rpm.sh

# 外部贡献者或 CI 无私钥构建模式
./scripts/release-rpm.sh --unsigned
```

## 工程约定

- **热路径隔离**：高速串口/网络接收、后台 `.mcap` 流式录制、UDP 镜像与前端 125 Hz 示波器渲染必须保持线程与环形缓冲隔离，不得在采集热路径中引入阻塞锁或磁盘 I/O。
- **E-STOP 联锁**：所有涉及自动下发或定时发送的改动必须确保急停可立即中止并重置发送状态。
- **版本单一真源**：版本号同步维护在 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`crates/seria_core/Cargo.toml`（以及 `Cargo.lock`）；前端通过 Vite 注入的 `__APP_VERSION__` 读取。
- **Commit 规范**：使用中文 Conventional Commits，例如：
  - `feat(plotter): 支持 XY 相平面参考轨迹叠加`
  - `fix(serial): 修复断开重连时偶发端口占用`
  - `docs(interface): 补充 SER1 二进制流解码示例`
  - 主题与正文每条末尾不加句号，不包含内部排期编号。
