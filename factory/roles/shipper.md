# Shipper notes for this repo

The steps are in `factory/PLAYBOOK.md`. This file adds what is particular to Retro Riot.

- A merge publishes at once to everyone who opens or reloads the page; open tabs keep the old version.
- If the page does not match `main` ten minutes after the build finished, reload without cache once, then tell the owner.
- If the board does not open or two browsers do not see each other after a merge, go back first and investigate after.
