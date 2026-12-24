# obsidian-calendar-to-notes

Obsidian plugin that syncs calendar events to notes via ICS feeds.

## Rules

- **Calendar refresh is every 12 hours.** Changing that interval changes how stale a user's notes can be; don't tune it incidentally.
- `main.js` is a build artifact and gitignored — never hand-edit it.

## Verification

```bash
npm test            # event parsing and note names
npm run build       # typecheck + build; esbuild copies into ~/Obsidian/Main on success
```

`build` alone already deploys. Where that vault folder doesn't exist, it builds without copying and says so. `npm run build:deploy` exists for the case where the esbuild copy step is bypassed; it re-copies explicitly.

**Then reload Obsidian** (Cmd+Option+I for the console) and check for errors. A build that succeeds proves nothing about runtime behaviour in the app.
