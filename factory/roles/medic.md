# Medic notes for this repo

The steps are in `factory/PLAYBOOK.md`. This file adds what is particular to Retro Riot.

- Usual causes: `main` moved and `index.html` conflicts, a missing `node`, a signed-out `gh`, or a commit with a real email address.
- Resolve a conflict in `index.html` by hand and re-test it: a clean-looking merge can still drop a message handler.
- A failed Pages build leaves the previous version online. Read the error in the repository settings under Pages.
