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

There is no server of ours and nothing stores the board. Browsers talk through a public MQTT relay over WebSockets.

1. **Link.** `?board=<room>#k=<key>`. With no key in the link, `setupKey()` makes a new one. Two people with the same room but different keys cannot read each other's messages.
2. **Encryption.** Each message is encrypted with AES-GCM before it is sent. The relay sees the topic `retroboard-app/v2/<room>`, a client id, sizes and times, not the content.
3. **Relay.** `BROKERS` lists three public relays. A browser starts with the first and moves on only when an error comes before its first successful connection.
4. **Joining.** On every connect the browser sends `ping` and `sync_req`. Every browser that already has the board answers `sync_req` with a full `state` after a short random delay, and sends pictures separately as `img_add`.
5. **Which board wins.** A browser takes a received `state` if it has none yet, or if the sender's `initTs` (when that board was started) is older than its own. It then replaces its whole board; nothing is merged.
6. **Starting a board.** With no `state` after 2 seconds the browser starts a new board. If it can see other people it asks again, up to three times, first.
7. **After that** each change is its own message (`card_add`, `vote`, `card_patch` and so on), handled in `onMsg()`. `send()` drops messages while offline.

Known gaps, read from the code:

- After a dropout, a browser that already has the board ignores a `state` with the same `initTs`, so changes it missed stay missed, and changes made while offline are never sent.
- When everyone leaves, the board is gone.
- Two browsers that end up on different relays do not see each other.
- A note in someone's "private pile" is already sent to every browser on the board (`card_add` with `shared:false`); it is only not shown.

## Changes that need the Architect first

Label the issue `risk:sync` or `risk:data` and take it through the `arch` stage when it touches: messages and `initTs` rules, relays, encryption or the link format, saving the board anywhere, a server, a new outside service, or splitting `index.html`.

Someone may keep an old tab open while others load the new version. A change to messages or the link must say what happens when both are on one board.

## Conventions

- Keep the app in `index.html`: no bundler, no npm.
- Text from people goes through `esc()` before it reaches `innerHTML`. No `eval`, no `document.write`.
- A message that is frequent and may be lost goes in `QOS0`; all others are sent with QoS 1.
- Follow the short names and dense style already there. Change only the lines the issue needs; do not reformat.
- `index.html` has no automated tests beyond the gate, `bash tools/dev/verify.sh`. Test changes in two real browsers.
