---
name: frontend-a11y-audit
description: Audit KOVA AGENT frontend screens for keyboard navigation, screen-reader labels, live regions, contrast, and motion accessibility. Use when changing frontend-upgrade/ screens or reviewing UI accessibility.
---

# Frontend Accessibility Audit

A concise checklist for `frontend-upgrade/src/` screens.

## Inputs

- Target screen(s) under `frontend-upgrade/src/screens/` or `frontend-upgrade/src/main.tsx`.
- `frontend-upgrade/package.json` for build/test commands.

## Workflow

### 1. Read the screen structure

- Check headings (`<h1>`, `<h2>`), landmarks (`<main>`, `<nav>`, `<header>`), and form labels.
- Every interactive control needs an accessible name: visible text or `aria-label`.
- Tab lists/panels use `role="tablist"`, `role="tab"`, `aria-selected`, and arrow-key handling (see `frontend-upgrade/src/screens/AiTeamBackend.tsx` for a pattern).

### 2. Check focus and keyboard flow

- All controls are reachable by `Tab` and activatable by `Enter`/`Space`.
- Modals/palettes trap focus or restore it on close.
- Sidebar navigation buttons expose an active state (`aria-current="page"` or equivalent).
- Custom widgets have visible focus indicators.

### 3. Check status and error announcements

- Errors use `role="alert"` (or `aria-live="assertive"`).
- Status/notice updates use `role="status"` or an appropriate live region; avoid announcing every keystroke.
- Loading/empty states explain what is happening and whether a workspace is required.

### 4. Check visual and motion accessibility

- Text and controls meet WCAG AA contrast in light and dark themes.
- Do not rely on color alone to convey status.
- Respect `prefers-reduced-motion` for animations/transitions.

### 5. Verify

```bash
npm --prefix frontend-upgrade run build
npm --prefix frontend-upgrade test
```

- Manually tab through the changed screen in the Tauri app or browser dev server when available.
- Report findings as `file:line — issue — suggested fix`.

## Done When

- Build and tests pass on the final diff.
- The PR/issue notes list the screens checked and any remaining manual checks (e.g., screen-reader pass).
