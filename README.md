# Match Logger

Live match logging for assistant analysis producers. Every row is stamped with the broadcast timecode and the match minute, tagged by player or team, and tracks its EVS clip number.

**Live:** https://julianclassen02.github.io/timecode-app/

## On match day

1. **New match** (top left): teams and competition. The competition switches extra time and penalties on or off; change them for a knockout tie or a final.
2. **Import** above either pitch: paste the BBC team sheet text, or drop up to four screenshots. Check numbers, names and positions (GK, LB, LWB, CB, RB, RWB, CDM, CM, CAM, LW, RW, ST), then Save. Home shows on the left, away on the right; click a player to log them.
3. **Clock** (top centre) is the time of day from the laptop, which matches the truck's time-of-day timecode. The button next to it is always the one next step: Kick off, Half time, 2nd half, Full time, then Extra time, ET half time, ET 2nd half, End of extra time and Penalties when the competition has them. One tap stamps the moment, adds a coloured marker row to the log, and offers Undo. If the truck runs a different local time (an away match abroad), set the offset in Settings → This match → Timecode.
4. **End session**: after Full time (or after extra time or penalties) key 6 becomes End session. Press it twice: the match is saved to the match menu (top left) and the screen clears for the next match. Open it again from the menu any time.
5. Log: type in **Who** (a few letters, Tab), **Description** (Tab accepts or corrects it), optional **Clip**, Enter. The timecode locks on your first keystroke; clearing the row resets it.

Each row is marked + (positive), − (negative) or neither, worked out from the description. Above the log, filter by team and by positive or negative to find clips that build a run.

The score sits in the match name at the top left. It counts rows described as a goal for that player's or team's side (an own goal counts for the other side); goals during penalties show as the shoot-out score. Delete or edit the row and the score follows.

Hotkeys (bottom bar): `1` starts the next period (Kick off, 2nd half, extra time, penalties) and `6` ends it (Half time, Full time, ...; after the last period `6` is End session). `2` Goal, `3` Own goal, `4` Red card, `5` Penalty conceded fill the description and wait for the name. Numbers 1 to 6 are always hotkeys, even while typing a name; only the Clip and Filter boxes take digits (hold Option (Alt) there to use a hotkey). Typing a letter starts a name in Who.

Delete a session: open the match menu (top left) and click the × beside it, then confirm.

Keys: `Enter` jumps to Who, `/` filters, `Esc` clears the row.

Keep the laptop's automatic date and time switched on.

Minutes show as the pundits say them: `45+2'`, `90+4'`, and `HT`, `FT`, `AET`, `Pens` between periods.

## Saving

Each AP signs in with email and password and sees only their own matches. Changes save to this laptop first and upload in the background, so a dropped connection loses nothing (the dot by Settings turns amber or red until it catches up).

## Setup (already done)

- Supabase project `match-logger` (London). Schema in `supabase/setup.sql`, with row level security on every table.
- Accounts store a broadcaster, ready for sharing logs within a broadcaster later.
- Edge function `read-lineup` (`supabase/functions/read-lineup`) reads screenshots. It needs the secret `ANTHROPIC_API_KEY` (Supabase → Edge Functions → Secrets).
- `config.js` holds the project URL and publishable key. These are meant to be public; never put secret keys in this repo.

Hosting: GitHub Pages, Settings → Pages → Deploy from branch → `main` / root. No build step.
