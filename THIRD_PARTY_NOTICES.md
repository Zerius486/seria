# Third-Party Notices

`seria` itself is distributed under [MITNC-1.0 (`LicenseRef-MITNC-1.0`)](LICENSE).
The third-party libraries and fonts listed below remain subject to their respective upstream licenses.

## Rust Dependencies (Direct & Notable Transitive)

Verified against `cargo metadata` for workspace crates `seria` and `seria_core`:

| Crate | Version | License | Upstream |
| --- | --- | --- | --- |
| `serialport` | 4.10.1 | `MPL-2.0` | https://github.com/serialport/serialport-rs |
| `mcap` | 0.26.0 | `MIT` | https://github.com/foxglove/mcap |
| `zstd` | 0.14.5 | `BSD-3-Clause` | https://github.com/gyscos/zstd-rs |
| `zstd-safe` | 8.4.0 | `BSD-3-Clause` | https://github.com/gyscos/zstd-rs |
| `zstd-sys` | 2.2.0+zstd.1.6.0 | `BSD-3-Clause AND BSD-2-Clause` | https://github.com/gyscos/zstd-rs |
| `tauri` | 2.13.0 | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/tauri |
| `tauri-build` | 2.8.0 | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/tauri |
| `tauri-plugin-dialog` | 2.9.0 | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/plugins-workspace |
| `crossbeam-channel` | 0.5.17 | `MIT OR Apache-2.0` | https://github.com/crossbeam-rs/crossbeam |
| `getrandom` | 0.3.4 / 0.4.4 | `MIT OR Apache-2.0` | https://github.com/rust-random/getrandom |
| `regex` | 1.13.2 | `MIT OR Apache-2.0` | https://github.com/rust-lang/regex |
| `serde` | 1.0.229 | `MIT OR Apache-2.0` | https://github.com/serde-rs/serde |
| `serde_json` | 1.0.157 | `MIT OR Apache-2.0` | https://github.com/serde-rs/json |
| `thiserror` | 1.0.69 / 2.0.21 | `MIT OR Apache-2.0` | https://github.com/dtolnay/thiserror |

### MPL-2.0 Notice (`serialport`)

`serialport` is used unmodified as a crate dependency under the Mozilla Public License 2.0 (`https://mozilla.org/MPL/2.0/`). Any future modifications to `serialport` source files themselves must be made available under MPL-2.0.

## Frontend Dependencies (`package.json`)

| Package | Version | License | Upstream |
| --- | --- | --- | --- |
| `@fontsource-variable/geist` | 5.3.1 | `OFL-1.1` | https://github.com/fontsource/font-files |
| `@fontsource/ibm-plex-mono` | 5.3.2 | `OFL-1.1` | https://github.com/fontsource/font-files |
| `@tauri-apps/api` | 2.13.0 | `Apache-2.0 OR MIT` | https://github.com/tauri-apps/tauri |
| `@tauri-apps/plugin-dialog` | 2.9.0 | `MIT OR Apache-2.0` | https://github.com/tauri-apps/plugins-workspace |
| `lucide-react` | 1.88.0 | `ISC` | https://github.com/lucide-icons/lucide |
| `react` | 19.3.1 | `MIT` | https://github.com/react/react |
| `react-dom` | 19.3.1 | `MIT` | https://github.com/react/react |
| `react-grid-layout` | 2.4.0 | `MIT` | https://github.com/STRML/react-grid-layout |
| `uplot` | 1.6.32 | `MIT` | https://github.com/leeoniya/uPlot |
| `zustand` | 5.1.0 | `MIT` | https://github.com/pmndrs/zustand |

### SIL Open Font License 1.1 Notice (`Geist`, `IBM Plex Mono`)

The bundled Geist and IBM Plex Mono font assets (`@fontsource-variable/geist` and `@fontsource/ibm-plex-mono`) are licensed under the SIL Open Font License 1.1 (`https://openfontlicense.org`).

For a full machine-readable list of transitive packages and exact license texts, inspect `Cargo.lock` / `cargo metadata --format-version 1` and `pnpm-lock.yaml` / `node_modules/<pkg>/LICENSE`.
