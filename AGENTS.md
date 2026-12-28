# obsidian-calendar-to-notes

Obsidian plugin that syncs calendar events to notes via ICS feeds.

## Rules

- **Calendar refresh is every 12 hours.** Changing that interval changes how stale a user's notes can be; don't tune it incidentally. The 15-minute timer only checks whether a refresh is due.
- Settings and cached events share `data.json`. Always save through `saveStoredData()`, or the events are lost.
- Event parsing is `events.ts`. Keep it free of Obsidian imports so the tests can run without the app.
- `dist/` is build output and gitignored. Never hand-edit it.
- Never write a vault path or name in this repository, or add a script that copies to a vault.
- The plugin supports only the Obsidian version in `minAppVersion` and later, on desktop and mobile. Check the API changelog before raising it.

## Verification

```bash
npm test            # event parsing and note names
npm run lint        # Obsidian's own plugin rules
npm run build       # typecheck + build into dist/; never touches a vault
```

`npm run dev` rebuilds `dist/` when a source file, the manifest or the styles change. All commands need Node 22.18 or later.

## Installing a build

1. Always ask which Obsidian vault to use. Don't assume one or reuse an earlier answer.
2. Copy `main.js`, `manifest.json` and `styles.css` from `dist/` to `<vault>/.obsidian/plugins/calendar-to-notes/`. Never touch `data.json` there.
3. **Reload Obsidian** (Cmd+Option+I for the console) and check for errors. A build that succeeds proves nothing about runtime behaviour in the app.

## Releasing

1. `npm version <version> --no-git-tag-version` updates `package.json`, `manifest.json` and `versions.json`.
2. After a clean build, attach `dist/main.js`, `dist/manifest.json` and `dist/styles.css` to the GitHub release. Never attach files from the repository root, where an old `main.js` can remain.
