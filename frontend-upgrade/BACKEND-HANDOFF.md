# Backend integration handoff

The standalone browser preview uses demo data for the main workspace, people, tasks and conversations. The Tauri-facing diagnostics, workspace settings, checkpoints, vault, live dashboard, Shared Office relay chat, Governor and Evals screens call the documented commands when run inside Tauri. They still require live runtime testing. A plain browser preview has no Tauri bridge and shows those controls as unavailable.

The Tauri configuration now points to the upgraded renderer. Coordinate packaged-app verification in [issue #11](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/11). See [the backend API](../docs/BACKEND-API.md) for command contracts. Relay chat rooms, history, live `relay:message` updates and sending are wired to the relay IPC commands and scoped to the active workspace; real messaging, meeting media and external account integrations remain unfinished. Demo data resets on reload.
