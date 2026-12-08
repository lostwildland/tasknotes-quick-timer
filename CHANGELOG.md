# Changelog

All notable changes to this project will be documented in this file.

## 0.2.0

- Migrated to TypeScript, `esbuild`, Vitest, and official `eslint-plugin-obsidianmd` checks.
- Replaced `innerHTML` with safe SVG/DOM template cloning.
- Added instant optimistic toggle UI, non-blocking status updates, scoped `MutationObserver` updates, zero-query ticking, fast-path frontmatter scanning, and popout window support.
- Added settings tab: configurable status on start, cross-device sync fallback, replace priority dot mode, and hide native active indicator mode.
- Added TaskNotes v5 API compatibility check, reconnect button, and dynamic `fieldMapping` / status discovery.
- Refined light/dark theme contrast, mobile tap targets, `@media (hover: none)` reset, and `prefers-reduced-motion` handling.

## 0.1.0

- Initial baseline plugin supporting one-click time tracking toggle and live elapsed readout on TaskNotes inline and note cards.
