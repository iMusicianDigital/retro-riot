# Retro Riot: notes for agents

Read this first, then `factory/PLAYBOOK.md`, then your station's file in `factory/roles/`.

## What it is

Retro Riot is a live board for team retros: sticky notes, votes, a timer, doodles, pictures, icebreakers and mini-games. Everyone with the same link works on the same board. No accounts, nothing to install.

The whole app is `index.html` at the repo root: HTML, one `<style>` block and one inline `<script>` block, plain JavaScript, no build step. It loads fonts from Google Fonts and two libraries (`mqtt@5`, `html2canvas@1.4.1`) from a CDN.

## How it is published

GitHub Pages builds the root of `main` with Jekyll and serves <https://imusiciandigital.github.io/retro-riot/>. **Every merge to `main` publishes.** There is no staging site.

- `index.html` has no front matter, so Jekyll copies it unchanged. Never add front matter to it.
- `_config.yml` keeps every other file off the site. A new file or folder at the root goes on its `exclude` list; the gate fails if it is missing. Never add `.nojekyll`: it would publish everything.
- The repo is public. No company details, retro content, personal data, local paths or secrets in files, commits, issues or PRs.

## How sync works

The board server (`server/`, a Cloudflare Worker) keeps one numbered list of encrypted changes per board. Every page reads that list with the same rules and so has the same board. All messages are in `server/README.md`.

1. **Link.** `?board=<room>#k=<key>`. Starting a board makes the key and adds a random ending to the typed name. A link to an unknown board creates nothing until the person clicks "Start a board with this link". A link with a missing or wrong key opens nothing.
2. **Encryption.** `seal()` encrypts changes, live messages and people's names with AES-GCM. The key stays in the browser; the server gets a token made from it. The server sees the room name, IP addresses, sizes, times and the message type (`hello`, `op`, `live` or `me`), not the content, so it cannot check what a change says.
3. **Joining.** The page sends `hello` with the last number it has. The server answers `welcome`, the changes after that number, then `ready`. After a refresh that is the whole list.
4. **Saved changes.** `save()` shows a change at once and sends it as `op`. The server numbers and stores it and sends it to everyone. `C` is the board as the server has it; `S`, which people see, is `C` plus my waiting changes. Only `apply()` may change the board, and it uses nothing but the change itself. Times in a change come from `sNow()`, the server's time.
5. **Order.** The server's number decides, not the time of writing. Of two changes to the same field the later number wins. A change to a deleted card is ignored.
6. **Live messages.** `send()` is for cursors, effects, spins, the ready check and games. They are never stored, are lost for anyone offline, and must not change the board.
7. **Offline.** Waiting changes stay encrypted in this browser, also after a refresh or a closed tab, and are sent one at a time once it is connected again. A waiting change the server refuses or a lock shuts out goes on the "Not saved" list (`lose()`) with the reason, until the person closes it.
8. **Identity** stays in the browser too (`claimId()`): coming back in the same one keeps votes and the private pile. A second tab is a second person.
9. **When everyone leaves** the board stays on the server and the link opens it again. Nothing deletes a board automatically; only an operator command can empty one.
10. **Limits** are in `server/src/limits.js`. New boards: 30 an hour per IP address, 100 a day for everyone, so test on a local server. A board: 30 connections, 20,000 changes or 10 MB; the page warns from 80%. A message, encrypted: 256 KB saved, 64 KB live.
11. **Old tabs** keep their version until they are reloaded. A page ignores a saved change it does not know, and shows "This board uses a newer version" only if the change has a higher `v` than it knows (now 2). Give a change a higher `v` when an older page would read it wrongly.

The read-only lock:

- It is saved as a `cfg_set` with `locked:true` and `ro:true`. An unlock names the lock it opens in `of`, and is ignored if that is not the current one. An unlock without `of`, as older pages send it, always counts.
- Every page decides in `apply()`, not the server: after the lock only what `lockOk()` allows counts, which is the timer, the lock and `lock_seal`. `save()` refuses everything else on a locked board.
- A lock from an older page has no `ro`. A new page with the board open sends `lock_seal`, which makes it strict from there on.
- A change that gets its number after the lock does not count; its author sees it as "Not saved". If the board was unlocked again before the author is back, their waiting changes do count, except those in `WIPES`. `WIPES` also holds `tpl_custom`. After a refresh, any earlier lock of the board is enough to hold these back.
- **These rules stay for ever.** A page without them would count the ignored changes again, even a wipe. So a plain revert of the lock (#19) is not a safe way back: fix forward, or keep `check()`, `lockOk()`, `apply()` and the version number.

Wipes, which have no undo:

- `template_set` (choosing a template): all cards, also private ones, all doodles, changes to the columns, and who had a turn on the wheel.
- `doodle_clear`: all doodles, also on private and hidden cards. `ice` (a new question): all answers. `wheel_reset`: who had a turn.
- All four need an unlocked board, a connection and no waiting changes (`needLive()`). Clearing doodles asks first; choosing a template does when it would delete something. The question button is off while there are answers.

Known gaps, read from the code:

- Every browser on the board receives private cards (`shared:false`) and hidden cards (`hid:true`) in full, with their pictures and drawings. They are only not shown.
- A lost link cannot be recovered: without the key nobody can read the board.
- Someone who closed the tab learns that a waiting change was shut out by a lock only when they open the board again in the same browser.
- Between a lock from an older page and its `lock_seal`, a change already on its way still counts.

## Changes that need the Architect first

Label the issue `risk:sync` or `risk:data` and take it through the `arch` stage when it touches: the server (messages, limits, storage, classes), the saved format or how it is read, encryption or the link format, saving the board anywhere else, a new outside service, or splitting `index.html`.

Do not change these without the Architect: the block from `CFG0` to `reshow()`, which holds `check()`, `lockOk()` and `apply()` and reads every saved board; the block from `roomKey` to `unframe()`, which holds the token, the encryption and the message frame; `onOp()`, `takeOut()` with `WIPES`, and `sealLock()`.

Someone may keep an old tab open while others load the new version. A change to messages or the link must say what happens when both are on one board.

## Conventions

- Keep the app in `index.html`: no bundler, no npm.
- Text from people goes through `esc()` before it reaches `innerHTML`. No `eval`, no `document.write`.
- A message that is frequent and may be lost goes in `QOS0`; all others are sent with QoS 1.
- Follow the short names and dense style already there. Change only the lines the issue needs; do not reformat.
- `index.html` has no automated tests beyond the gate, `bash tools/dev/verify.sh`. Test changes in two real browsers.
