# Backend integration handoff

The current interface is an isolated Electron preview with in-memory demo data. It does not expose Tauri's invoke bridge or the existing OFFICE-X preload bridge. Do not connect the UI directly to privileged APIs until it is integrated into the application's supported runtime.

The backend contract is documented in [docs/BACKEND-API.md](../docs/BACKEND-API.md). The production renderer uses the existing bridge, and the Tauri runtime provides commands via its own invoke interface. The Electron preview cannot call Tauri commands by itself.

Potential mappings to confirm with the backend owner:

- Agent lists and task boards may use the documented hive agent and task commands. Define workspace ownership and authorization before replacing demo data.
- Agent terminals can use the documented PTY lifecycle and events with cleanup and explicit user permission.
- Automation settings and integrations may use routines and webhook status commands. Avoid showing a connection as live without a verified backend result.
- The vault exposes secret presence and write/delete operations. Secret values must never be returned to the frontend.
- Context and harness commands can support repository context, verification, budgets and worktrees once their inputs and authorization are agreed.

The API document does not specify company versus personal workspace isolation, WhatsApp/Gmail access, real messaging, meeting media, or the full workspace-switching contract. These require agreed backend interfaces and tests. All current preview interactions are local and reset on reload.
