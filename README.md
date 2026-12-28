# Calendar to Notes

> **⚠️ Disclaimer:** This plugin was built with AI coding agents. Use at your own risk and back up your vault.

Sync ICS calendar events to Obsidian, view them in a sidebar calendar, and create meeting notes from templates.

## Features

- **ICS Calendar Sync** - Connect to any ICS URL (Outlook, Google Calendar, etc.)
- **Auto-refresh** - Loads on startup and every 12 hours, 4 weeks past + 6 weeks future. A failed update is tried again within 15 minutes
- **Calendar Sidebar** - Week strip, compact day list and the current or next meeting highlighted (opens on startup on desktop)
- **One-click Notes** - Create meeting notes from events using your template
- **Sync Status** - Shows when events were last updated, and a Retry button if an update fails
- **Teams Link Trimming** - Removes Microsoft Teams boilerplate from descriptions
- **Recurring Events** - Follows moved occurrences
- **Cancelled Events** - Left out, also when only the title says "Canceled:"
- **All-day Events** - Shown on the correct days, or hidden with a setting

## Requirements

Obsidian 1.16 or later.

## Installation

1. Download `main.js`, `manifest.json`, and `styles.css` from releases
2. Create folder: `.obsidian/plugins/calendar-to-notes/`
3. Copy files into folder
4. Restart Obsidian
5. Enable in Settings → Community Plugins

## Setup

Go to Settings → Calendar to Notes:

- **Calendar link**: Your calendar's private ICS link
- **Template**: Note that new meeting notes start from (default: `Templates/Meeting.md`)
- **Folder**: Where notes are created (default: `Notes`)
- **Remove Teams join details**: Leave the Teams footer out of notes (default: enabled)
- **Hide all-day events**: Leave all-day events out of the sidebar (default: disabled)

The calendar link is stored in Obsidian's keychain, not in the vault. If you use the plugin on several devices, you may need to add the link on each one.

**Upgrading from 1.1.3 or earlier:** the link moves to the keychain the first time the plugin loads. Going back to an older version means entering it again.

## Usage

### Calendar View

- **Command Palette** (Ctrl/Cmd + P) → "Open calendar view"
- Opens in the right sidebar
- Pick a day in the week strip. A dot means the day has events
- **← →**: Previous or next week
- **Today**: Back to the current day
- **Refresh** (bottom of the view): Update events now

### Create Meeting Notes

1. Click **Create note** on the highlighted meeting, or the note icon on any other event. A coloured icon means the note exists
2. Note created with:
   - Date and event title as the file name, plus the time if an earlier event that day has the same title
   - Date and time in frontmatter
   - Attendees as links
   - Description in quote block

## Template Example

Create `Templates/Meeting.md`:

```markdown
---
tags:
  - Meeting
date:
time:
attendees:
---

## Agenda

## Notes

## Action Items
- [ ]

## Decisions Made

## Follow-up
```

The properties `date`, `time` and `attendees` are filled in when the template has them. The rest of the template is copied as it is.

## Development

Needs Node 22.18 or later.

```bash
npm install
npm test
npm run lint
npm run build    # writes the plugin to dist/
npm run dev      # same, and rebuilds when a file changes
```

Builds never write to a vault. To try one, copy the files from `dist/` to `<vault>/.obsidian/plugins/calendar-to-notes/` and reload Obsidian. Leave `data.json` in that folder alone: it holds your settings.

To release, run `npm version <version> --no-git-tag-version`, then `npm run build`, and attach the files in `dist/` to the GitHub release.

## License

MIT © 2026 Jani Laatunen
