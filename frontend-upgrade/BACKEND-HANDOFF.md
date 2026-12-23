# Backend integration handoff

The standalone preview uses demo data for the main workspace, people, tasks and conversations. The Tauri-facing diagnostics, workspace settings, checkpoints, vault and live dashboard call the documented commands when run inside Tauri. They still require live runtime testing. The Electron preview has no Tauri bridge and shows those controls as unavailable.

The production Tauri configuration still loads the existing renderer. Coordinate the switch and packaged-app verification in [issue #11](https://github.com/Ahnaf-Code55/KOVA-AGENT/issues/11). See [the backend API](../docs/BACKEND-API.md) for command contracts. Shared Office relay chat, real messaging, meeting media and external account integrations remain unfinished. Demo data resets on reload.
