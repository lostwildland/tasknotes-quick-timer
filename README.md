# TaskNotes Quick Timer

An Obsidian companion plugin for [TaskNotes](https://github.com/callumalpass/tasknotes) that places a one-click time tracking button and live elapsed timer directly on TaskNotes inline task cards and note task cards.

## Features

- **Instant one-click toggle**: Start or stop TaskNotes time tracking right from any inline or note task card with immediate optimistic UI feedback.
- **Live elapsed readout**: Displays a tabular `M:SS` / `H:MM:SS` readout synced to the wall-clock second with zero DOM queries per tick.
- **Configurable status update**: Optionally update a task's status (such as `in-progress` or `doing`) when starting a timer, while leaving status untouched when stopping.
- **Cross-device sync resilience**: Reconciles active sessions against task note frontmatter (respecting TaskNotes custom field mappings) so timers stay accurate across devices with sync tools like Self-hosted LiveSync.
- **Theme, mobile, and accessibility friendly**: Adapts to light and dark themes, supports `prefers-reduced-motion`, expands mobile tap targets without shifting layout, and works across popout windows.
- **100% local**: Makes no network requests and collects no telemetry.

## Requirements

- Obsidian `1.8.0` or later (desktop and mobile)
- [TaskNotes](https://github.com/callumalpass/tasknotes) **v5 or later** (uses the TaskNotes public runtime API)

## Installation

### Via BRAT (Beta / Pre-release)

1. Install and enable the **BRAT** community plugin.
2. Open **Settings → BRAT → Add Beta plugin**.
3. Enter `lostwildland/tasknotes-quick-timer` and click **Add Plugin**.
4. Enable **TaskNotes Quick Timer** in **Settings → Community plugins**.

### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/lostwildland/tasknotes-quick-timer/releases).
2. Copy all three files into `<vault>/.obsidian/plugins/tasknotes-quick-timer/`.
3. Reload Obsidian and enable **TaskNotes Quick Timer** in **Settings → Community plugins**.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| **Change status on start** | Off | Automatically set a task's status when you start a timer. Stopping leaves status unchanged. |
| **Status to set on start** | Empty | Target status value (auto-populated from TaskNotes statuses when available). |
| **Cross-device sync fallback** | On | Reconcile running timers directly from task files for external sync tools such as LiveSync. |
| **Replace priority dot** | Off | Replace the TaskNotes priority dot on cards with the quick timer button and inherit the task's priority color. |
| **Hide native active indicator** | Off | Hide TaskNotes' default active-tracking border on cards that show the quick timer. |

## Development

```bash
npm install
npm run check   # lint (eslint-plugin-obsidianmd) + vitest + TypeScript & esbuild production build
npm run dev     # watch mode
```

## License

[MIT](LICENSE)
