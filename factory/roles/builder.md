# Builder notes for this repo

The steps are in `factory/PLAYBOOK.md`. This file adds what is particular to Retro Riot.

- `index.html` is one long file with very long lines. Search for the message name or element id instead of reading it top to bottom.
- A new message needs a sender, a case in `onMsg()`, and, if it changes the board, a place in `broadcastState()` and `applyState()`.
- Local try-out: `python -m http.server` in the repo, then open the same board link in two browser profiles.
