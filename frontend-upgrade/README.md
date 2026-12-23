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

## v1.0 design system

- `src/tokens.css` defines the monochrome KOVA color, spacing, radius, elevation, motion and shell tokens for light/dark parity.
- `src/style.css` implements the app shell, sidebar/topbar navigation and Workspaces home; `src/navigation.ts` is the single navigation map for the sidebar and command palette.
- Screen layouts inherit the semantic tokens (`--bg`, `--surface`, `--text`, `--muted`, `--accent`, status colors) and keep their existing Rust IPC/SSE contracts.
