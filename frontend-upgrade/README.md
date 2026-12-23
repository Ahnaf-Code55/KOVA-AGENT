# OFFICE-X upgrade frontend

The KOVA AGENT Tauri desktop UI built with React, TypeScript and Vite. Inside the Tauri app it connects to the Rust backend through IPC and the loopback event stream; the plain browser preview uses in-memory demo data.

Requires Node.js 22.22 or newer.

```sh
npm ci
npm run dev
npm test
npm run build
```

To run it inside the desktop shell, use the Tauri CLI from the repository root (`cargo tauri dev`) or build the renderer with `npm run build` before packaging.
