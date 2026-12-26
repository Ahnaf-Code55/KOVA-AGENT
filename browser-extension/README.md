# KOVA WORK Companion (Chromium Extension — MV3)

Connects Chrome, Chromium, Brave, or Edge to your local **KOVA WORK** desktop app over authenticated loopback (`http://127.0.0.1:48125`).

## Install in 3 steps
1. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this `browser-extension/` folder.

## Features
- **Popup quick-send:** check daemon status, copy active tab text, or send the active tab + prompt straight to KOVA WORK.
- **Right-click context menu:** send any selected text or full page context to KOVA WORK.
- **Structured DOM action handlers** in `background.js`: `snapshot`, `list_tabs`, `click`, `fill`, and `scroll` (ready for live agent-loop bridging).

## Security model
- Talks **only** to loopback `http://127.0.0.1/*` (never sends browsing data to any third-party cloud).
- Bearer token is stored strictly in `chrome.storage.session` (memory only; never synced to browser cloud).
- Uses fixed `chrome.scripting.executeScript` helpers — zero `eval`, zero remote scripts.
