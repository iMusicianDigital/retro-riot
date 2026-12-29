# Playbook

How a change to Retro Riot goes from idea to the public site. State lives in GitHub labels. Scripts keep the books and refuse unsafe steps; people and bots do the thinking.

Nothing runs by itself: there is no scheduler. Each station works when someone hands it the issue. Write to GitHub in English, and remember the repo is public.

## Flow

```
idea → design / arch if needed → owner approves → ready → building → check → approved → merged = published
                                                            ↑ rework ┘  └→ parked
```

Each stage is a `factory:<stage>` label. `needs-human` means stopped for a decision. `parked` means waiting without blocking anything.

| Station | Bot | Does |
|---|---|---|
| `navigator` | Monica | Talks with the owner, writes issues, moves approved ones to `ready` |
| `designer` | Erlich | Decides how a visible change looks |
| `architect` | Richard | Decides changes to sync, data and hosting |
| `builder` | Dinesh | Builds one issue in one pull request |
| `checker` | Gilfoyle | Checks each pull request once: code and two browsers |
| `shipper` | Laurie | Merges, confirms the site, goes back if needed |
| `medic` | Laurie | Unblocks stuck pull requests |
| `improver` | Laurie | Proposes changes to this workflow |

## Who approves what

- **The owner** approves each design before it is built (`design:ok`), the goals, and any change to the files in `FACTORY_PROTECTED_PATHS` (the workflow, publishing settings, `AGENTS.md`, goals). The owner merges those protected changes on GitHub; `ship.sh` never does.
- **The Architect** decides `risk:*` work, **the Designer** visible work, both before the owner sees the design.
- **The Checker** passes or sends back a pull request.
- Money, accounts, choosing a host, and deleting people's data always go to the owner.

`design:ok` is added only after the owner's clear yes to that issue as written. If "Done when" or the scope changes afterwards, remove it and ask again. The bots use the owner's GitHub login, so GitHub cannot tell the two apart: this rule depends on bots keeping it.

## Sizes and risk

- `size:small`: one place, clear. The Checker reads the diff and does the test steps.
- `size:large`: anything bigger, or anything with a risk label. The Checker also reads all the code around the change.
- `risk:sync` (messages, relays), `risk:data` (encryption, link, stored boards), `risk:infra` (publishing, hosting, workflow files).

## Scripts

Run them in Git Bash, from a checkout of this repo. Each one fetches `main` and runs `main`'s copy of itself, so a pull request cannot change how it is judged.

| Command | Does |
|---|---|
| `factory/bin/stage.sh issue\|pr <n> <stage> [reason]` | Moves a stage. Refuses `ready` and `building` without `design:ok` and one size, and `check` without a green gate |
| `factory/bin/gate.sh` | Runs the gate, pushes the branch |
| `factory/bin/verdict.sh <pr> pass\|changes <report.md> <sha>` | Records the check of one exact commit |
| `factory/bin/ship.sh [--dry-run]` | Merges what is approved |

Set other labels with `gh issue edit <n> --add-label <label>`. Settings are in `factory/config.sh`, shared code in `factory/bin/lib.sh`. The run log is `factory/runs.tsv` inside the shared git folder (`git rev-parse --git-common-dir`); it is never committed.

## The gate

`gate.sh` runs on this machine. It needs Git Bash, `git`, `gh` (signed in), `node` and `tar`; a missing tool fails the gate. In order:

1. Refuses commits with a real email address, a secret or a local user path, before anything is pushed.
2. Pushes the branch.
3. Runs `tools/dev/verify.sh`: `index.html` is whole and its script parses, no other file would be published, shell scripts parse.
4. Writes the result on the commit as the status `factory/checks`.

The gate does not open the app. Only the Checker's browser test shows that it works.

## Navigator · `navigator`

1. Settle with the owner what the problem is and which goal it serves. Say so when it serves none.
2. Open the issue from the template: `gh issue create --template Task`, or on GitHub. Add its size and risk labels.
3. Risk label: `stage.sh issue <n> arch`, hand it to the Architect. Visible change: `stage.sh issue <n> design`, hand it to the Designer.
4. Ask the owner to approve. On a yes: add `design:ok`, then `stage.sh issue <n> ready`.
5. `parked` and `needs-human` items come back to you: rework the design, or close with the reason.

## Designer · `designer`

Decide the look and the empty, error and phone states. Write "Decided" in the issue with a picture or a clear description, then hand it back to the Navigator.

## Architect · `architect`

Write "Approved architecture" in the issue: what changes, what happens with an old tab open on the same board, what can go wrong, and how to go back. Then hand it back to the Navigator. A step that cannot be undone goes to the owner.

## Builder · `builder`

1. `stage.sh issue <n> building`. If it refuses, stop.
2. `git fetch origin && git switch --no-track -c factory/<n>-<slug> origin/main`. Set a GitHub noreply address for this repo only: `git config user.email <id>+<login>@users.noreply.github.com`.
3. Build only what the issue asks. Try it in two browsers.
4. Read your own diff, commit, then run `gate.sh`. After three failures: `stage.sh issue <n> needs-human "<why>"`.
5. `gh pr create --base main` with the issue's title. The body says what changed, how to test it, the risk, and `Closes #<n>`.
6. `stage.sh pr <pr> check` and `stage.sh issue <n> check`.
7. Sent back (`rework`): fix the findings on the same branch, then repeat from step 4 without step 5.

## Checker · `checker`

Never check your own build.

1. Read the commit first: `gh pr view <pr> --json headRefOid --jq .headRefOid`. Check out exactly that commit.
2. Read the issue and the diff, at the depth its size asks for.
3. Do the issue's test steps in two separate browser profiles. For `risk:sync`, also try a dropout, a refresh, and an old version of the page on the same board. Use an invented board, never a real retro.
4. Block only for a "Done when" line not met, a real defect, a security or privacy problem, or a weakened check. A second round looks only at the first round's findings. New ideas become new issues.
5. Write the report with what you did and saw, then run `verdict.sh`. Two failed checks park the pull request. A pass on protected files also parks it, for the owner to merge.

## Shipper · `shipper`

`ship.sh` merges a pull request only when its issue has `design:ok` and a size, the last check passed this exact commit, the gate is green on it, and no protected file changes. Any new commit, even a merge of `main`, needs a new check.

1. `ship.sh --dry-run`, then `ship.sh`. Avoid merging while a retro is running if you know of one.
2. Wait for the build: `gh api repos/{owner}/{repo}/pages/builds/latest --jq '.status, .commit'`.
3. Confirm the public page is the merged one; both commands must print the same id:
   `git fetch origin && git rev-parse origin/main:index.html`
   `curl -s https://imusiciandigital.github.io/retro-riot/ | git hash-object --stdin`
4. Open a board and join it from a second browser.

**The way back.** Fastest: the owner presses **Revert** on the merged pull request on GitHub and merges the new one. It publishes the earlier version in a few minutes, and people reload the page. A bot opens an issue for the revert, gets the owner's yes, and takes the revert commit through the gate, the check and `ship.sh` like any change. Never force-push `main`.

### The server, once there is one

Nothing is deployed today. The planned server is a Cloudflare Worker with a Durable Object that holds the boards, with its code in `server/`. Free plan only: it allows only SQLite-backed Durable Objects, and calls can fail once a daily limit is reached. No secrets in the repo: they go in with `wrangler secret put`, typed by a person.

1. **Test first.** Deploy to a separate Worker with its own boards: `npx wrangler deploy --env test`. Try it with two browsers. Never point the test at live boards.
2. **Then live**, only from a clean checkout of `origin/main`, after the pull request passed its check and was merged: `npx wrangler deploy --env=""`. Merging does not deploy the server.
3. The live server must work with the page that is public now. If a change needs both, deploy the server first and merge the page afterwards.
4. **Going back:** `npx wrangler rollback <version-id> --env=""` (find the id with `npx wrangler versions list --env=""`). It puts an earlier version of the code and its settings live for all visitors, among the 100 most recent versions that still exist.

A rollback **does not** restore stored data: boards stay as the newer code left them, so the older code must still be able to read them. Cloudflare also **refuses** a rollback past a change to the Durable Object classes (creating, deleting, renaming or transferring one, through `exports` or `migrations`). After such a change, the only way back is a new deploy that fixes it. So deploy a class change on its own, with nothing else in it, and take it to the Architect first.

**Never delete a Durable Object class**, in `exports` or `migrations`. That erases every board for good, and no rollback brings them back.

Sources: Cloudflare docs on [rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/), [class changes](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/), [free plan limits](https://developers.cloudflare.com/durable-objects/platform/pricing/).

## Medic · `medic`

Finds why something is stuck, does the smallest thing that frees it, and says so in the issue. For a conflict: merge `origin/main` into the branch, run `gate.sh`, then `stage.sh pr <pr> check`. Never edits workflow files, never sets `design:ok`, never merges around `ship.sh`.

## Improver · `improver`

Reads the run log and the sent-back pull requests, and opens at most one `factory:idea` issue at a time with the evidence, the change, and how to tell it worked. Changes to this workflow are the owner's decision.
