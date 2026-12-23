# Cross-Platform Desktop Control (DeskDive & FreeFall)

KOVA AGENT supports two open-source **SkyDive** alternatives as opt-in **Capabilities** (MCP `stdio` servers) on **Linux, Windows, and macOS**:

| Tool | Repo | Runtime | Platforms | MCP Command | Default |
| --- | --- | --- | --- | --- | --- |
| **DeskDive** | `lymvista/DeskDive` | Native Rust (~16 MB) | Linux, Windows, macOS | `deskdive mcp` | **OFF** (`write` tier) |
| **FreeFall** | `walidboulanouar/freefall` | Desktop app + CLI | macOS, Windows (`.msi`), Linux (`.AppImage`) | `freefall mcp` | **OFF** (`write` tier) |

Both entries live in [`src/shared/mcpCatalog.ts`](../src/shared/mcpCatalog.ts) with `tier: 'write'` and `defaultEnabled: false` so desktop screen/mouse/keyboard control is **never enabled automatically**.

## Install DeskDive (Recommended for Linux / Windows / macOS)

**Linux & macOS:**
```sh
curl -fsSL https://raw.githubusercontent.com/lymvista/DeskDive/main/scripts/install.sh | sh
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/lymvista/DeskDive/main/scripts/install.ps1 | iex
```

**From source (any OS with Rust 1.89+):**
```sh
cargo install --locked --git https://github.com/lymvista/DeskDive
```

**Verify permissions & capture backend:**
```sh
deskdive doctor --json
```

## Install FreeFall (Optional)

Download the latest macOS build, Windows `.msi` preview, or Linux `.AppImage` preview from `https://github.com/walidboulanouar/freefall` and ensure `freefall` is on your `PATH`.

## Enable in KOVA AGENT

1. Open **Capabilities** in the left sidebar (or press `Cmd/Ctrl+K` → *Capabilities*).
2. Toggle **DeskDive (Desktop Control)** or **FreeFall (Desktop Control)** to **Enabled**.
3. The choice persists automatically to `config.json` under `mcpDefaults`.

## Safety Notes

- **Explicit opt-in:** Both servers are `write`-tier and default **OFF**.
- **Emergency stop:** Move the mouse/press a key (DeskDive takeover) or double-press `Esc` (FreeFall) to abort control immediately.
- **Wayland / Sway (Linux):** Screen capture and input injection require compositor/portal support; run `deskdive doctor --json` to confirm your session is ready.
- **macOS:** Grant *Screen Recording* and *Accessibility* permissions to the binary/host app in System Settings.
- **Windows:** No extra compositor setup required; confirm prompts still apply for sensitive actions.
