# Backend integration handoff

In the **Tauri desktop app**, these screens call the documented Rust IPC commands:

- **Diagnostics:** usage summary/list/JSONL ingest and global audit list/stats/export.
- **Live dashboard:** loopback SSE stream (`127.0.0.1:48125/events`), file leases and handoffs.
- **Shared Office relay chat:** relay status/start/stop, workspace-scoped rooms and messages, and scoped `relay:message:<workspaceId>` events.
- **Workspace settings:** `workspace_list`, `workspace_switch`, `workspace_create`.
- **Governor / Evals:** breakers, reflections, budget limits/checks, CLI availability, eval runs/history/comparison and context benchmarks.
- **Checkpoints:** checkpoint save/list/restore for a supplied repository path.
- **Vault:** backend/cache info, write-only secrets and cache clearing.
- **People & messages:** `people_list`, `people_upsert`, `messages_list` and `messages_send`. Records are scoped to the active workspace, validated before rendering, and newly added contacts can be messaged on their chosen channel. Email delivery uses Vault SMTP credentials when configured; otherwise the backend reports the message as queued. Browser preview keeps the in-memory demo screen.
- **Meeting Room:** `meetings_list`, `meetings_create` and `meetings_add_note`. Meetings are scoped to the active workspace, records are validated before rendering, and notes are byte-limited to the backend cap (`8192` bytes). Live audio/video calling is not connected.
- **Overview:** `people_list`, `meetings_list`, `usage_summary` and `usage_list`. Dashboard totals, recent usage and saved contacts/meetings are scoped to the active workspace, validated before rendering, and refreshed on demand.
- **Tasks:** `hive_read_tasks`, `hive_write_tasks` and `people_list`. Tasks are filtered to the active workspace, records are validated before rendering, and creates/status moves/progress updates/duplicates are written back to `hive/tasks.json` while preserving other workspaces and unrecognized raw entries. No agent run is started from the task board.
- **AI Team:** `ai_team_list`, `ai_team_upsert` and `hive_read_tasks`. Roster records are stored in workspace-scoped SQLite rows, validated before rendering, and creates/edits/settings/memory clears are saved through the Rust backend while preserving other workspaces. Assigned tasks are derived from the active workspace task store. Agent chat and execution are not connected, and provider/device values are labels only.

All screens now use Rust IPC in the Tauri app. Browser preview still renders explicitly labelled demo data, which resets on reload.

See [the backend API](../docs/BACKEND-API.md) for command contracts. Coordinate packaged-app verification in [issue #11](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/11). Demo data resets on reload.
