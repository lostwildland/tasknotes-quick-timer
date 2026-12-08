# TaskNotes Quick Timer

An Obsidian companion plugin for [TaskNotes](https://github.com/callumalpass/tasknotes) that adds a one-click time tracking toggle button with a live elapsed readout directly on TaskNotes inline cards and note task cards.

## Current Baseline (v0.1.0)

- Plain CommonJS (`main.js`), stylesheet (`styles.css`), and manifest (`manifest.json`) imported directly from the working local plugin installation.
- Uses the TaskNotes v5 public runtime API (`app.plugins.plugins.tasknotes.api`) with on-disk YAML fallback for LiveSync / multi-device reliability.
- Starting a timer sets the task status to `doing`; stopping leaves status unchanged.
- `docs/vault-snippet-reference.css` captures the personal CSS overrides previously kept in the author's vault snippet (`main.css`, lines 319–666) for evaluation before public release.

## Next Steps

See the project PM thread for the open-source maintenance plan and Obsidian Community Plugins submission checklist.
