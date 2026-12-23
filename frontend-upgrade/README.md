# OFFICE-X upgrade frontend

A standalone Electron and React interface preview for the proposed OFFICE-X upgrade. It uses in-memory demo data and does not connect accounts, agents, messages or meetings to a backend. Changes in the preview are lost when it reloads.

Requires Node.js 22.22 or newer.

```sh
npm ci
npm run dev
```

To run the desktop preview, run `npm run build` followed by `npm run desktop`. This preview is separate from the existing OFFICE-X app. A future integration must connect real services and preserve workspace permissions and data.
