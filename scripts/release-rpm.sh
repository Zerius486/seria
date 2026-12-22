#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

UNSIGNED=0
for arg in "$@"; do
    case "$arg" in
        --unsigned)
            UNSIGNED=1
            ;;
        -h|--help)
            echo "Usage: $0 [--unsigned]"
            echo "  Default: build RPM, sign with rpmsign (%_gpg_name), generate .sha256, and verify."
            echo "  --unsigned: build unsigned RPM and generate .sha256 (for CI/external contributors)."
            exit 0
            ;;
        *)
            echo "Error: unknown option '$arg'" >&2
            echo "Usage: $0 [--unsigned]" >&2
            exit 1
            ;;
    esac
done

echo "==> Building Tauri RPM bundle"
pnpm tauri build --bundles rpm

if [[ -d "target/release/bundle/rpm" ]]; then
    RPM_DIR="target/release/bundle/rpm"
else
    RPM_DIR="src-tauri/target/release/bundle/rpm"
fi
RPM_PATH="$(ls -1t "$RPM_DIR"/seria-*.rpm | head -n 1)"
if [[ -z "$RPM_PATH" || ! -f "$RPM_PATH" ]]; then
    echo "Error: generated RPM not found in $RPM_DIR" >&2
    exit 1
fi

if [[ "$UNSIGNED" -eq 1 ]]; then
    echo "==> Skipping GPG signature (--unsigned specified)"
elif command -v rpmsign >/dev/null 2>&1 && [[ -n "$(rpm --eval '%{?_gpg_name}')" ]]; then
    echo "==> Signing $RPM_PATH"
    rpmsign --addsign "$RPM_PATH"
else
    echo "Error: rpmsign or %_gpg_name is not configured (pass --unsigned to skip signing)" >&2
    exit 1
fi

(
    cd "$RPM_DIR"
    sha256sum "$(basename "$RPM_PATH")" > "$(basename "$RPM_PATH").sha256"
    sha256sum -c "$(basename "$RPM_PATH").sha256"
)

if [[ "$UNSIGNED" -eq 1 ]]; then
    echo "==> RPM metadata (unsigned):"
    rpm -qip "$RPM_PATH" | grep -E 'Name|Version|Release|Signature'
else
    echo "==> Verifying signature:"
    rpm -Kv "$RPM_PATH"
    rpm -qip "$RPM_PATH" | grep -E 'Name|Version|Release|Signature'
fi
