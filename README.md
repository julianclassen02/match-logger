# Match Logger

Live match logging for assistant analysis producers. Every row is stamped with the broadcast timecode and the match minute, tagged by player or team, and tracks its EVS clip number.

**Live:** https://julianclassen02.github.io/match-logger/

## On match day

1. **New match** (top left), enter the two teams.
2. **Import** in the Lineups panel: paste the team sheet text, or drop a screenshot. Check the list, then Save.
3. Click the clock, type the timecode the feed shows at kickoff, press Enter. Do the same for the 2nd half (and extra time if needed). **Re-sync** corrects drift without moving the kickoff.
4. Log: type in **Who** (a few letters, Tab), **What** (Tab accepts or corrects a tag), optional **Clip**, Enter. The timecode locks on your first keystroke; clearing the row resets it.

Keys: `Enter` jumps to Who, `/` filters, `Esc` clears the row. Hotkeys can be switched on in Settings.

Minutes show as the pundits say them: `45+2'`, `90+4'`.

## Saving

Each AP signs in with email and password and sees only their own matches. Changes save to this laptop first and upload in the background, so a dropped connection loses nothing (the dot by Settings turns amber or red until it catches up).

## Setup (already done)

- Supabase project `match-logger` (London). Schema in `supabase/setup.sql`, with row level security on every table.
- Accounts store a broadcaster, ready for sharing logs within a broadcaster later.
- Edge function `read-lineup` (`supabase/functions/read-lineup`) reads screenshots. It needs the secret `ANTHROPIC_API_KEY` (Supabase → Edge Functions → Secrets).
- `config.js` holds the project URL and publishable key. These are meant to be public; never put secret keys in this repo.

Hosting: GitHub Pages, Settings → Pages → Deploy from branch → `main` / root. No build step.
