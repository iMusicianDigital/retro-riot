#!/usr/bin/env bash
# Shared by gate.sh, stage.sh, verdict.sh and ship.sh; not run on its own.
# The scripts always run as they are on the newest origin/main, never as they are in the checked-out branch, so a PR
# cannot change how it is judged. The first start snapshots main's copy and hands over to it; if main cannot be read, it stops.
set -Eeuo pipefail
die() { echo "factory: $*" >&2; exit 1; }
trap 'echo "factory: error $? at ${BASH_SOURCE[0]##*/}:$LINENO: $BASH_COMMAND" >&2' ERR
for t in git gh tar; do command -v "$t" >/dev/null || die "$t not found"; done
FACTORY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# shellcheck source=/dev/null
. "$FACTORY_DIR/config.sh"
REPO_ROOT="$(git rev-parse --show-toplevel)" || die "run this from a checkout of $FACTORY_REPO"
STATE_DIR="$(git rev-parse --path-format=absolute --git-common-dir)/factory"   # local, shared by every worktree, never committed
if [ -z "${FACTORY_MAIN_SHA:-}" ]; then
	git fetch -q origin "+refs/heads/$FACTORY_BASE:refs/remotes/origin/$FACTORY_BASE" || die "could not read origin/$FACTORY_BASE; ${0##*/} not run"
	sha="$(git rev-parse "origin/$FACTORY_BASE")"
	snap="$STATE_DIR/main/$sha"
	if [ ! -d "$snap" ]; then
		tmp="$snap.tmp.$$"; mkdir -p "$tmp"
		{ git -C "$REPO_ROOT" -c core.autocrlf=false archive "$sha" factory tools | tar -x -C "$tmp"; } \
			|| { rm -rf "$tmp"; die "origin/$FACTORY_BASE has no factory/ and tools/ yet; ${0##*/} not run"; }
		mv "$tmp" "$snap" 2>/dev/null || { rm -rf "$tmp"; [ -d "$snap" ] || die "could not save main's scripts in $snap"; }
	fi
	FACTORY_MAIN_SHA="$sha" exec bash "$snap/factory/bin/${0##*/}" "$@"
fi
mkdir -p "$STATE_DIR/logs"

log_run() { # station ref result [note]: one tab-separated line in the local run log
	printf '%s\t%s\t%s\t%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$3" "$(tr '\t\r\n' '   ' <<<"${4:-}")" >>"$STATE_DIR/runs.tsv"
}
api() { gh api "$@"; }
comment() { api -X POST "repos/$FACTORY_REPO/issues/$1/comments" -f body="$2" >/dev/null; }   # number text (issues and PRs)
labels_of() { api "repos/$FACTORY_REPO/issues/$1/labels" --paginate --jq '.[].name'; }          # number (issues and PRs)
set_stage() { # number stage: add the new stage label, then remove the others
	local cur s
	api -X POST "repos/$FACTORY_REPO/issues/$1/labels" -f "labels[]=factory:$2" >/dev/null || return 1
	cur="$(labels_of "$1")" || return 1
	for s in $FACTORY_STAGES; do
		[ "$s" != "$2" ] && grep -qxF "factory:$s" <<<"$cur" || continue
		api -X DELETE "repos/$FACTORY_REPO/issues/$1/labels/factory:$s" >/dev/null || return 1
	done
}
design_ok() { # issue: the owner approved the design (design:ok) and it has exactly one size
	local l; l="$(labels_of "$1")" || return 1
	grep -qx 'design:ok' <<<"$l" && [ "$(grep -cE '^size:(small|large)$' <<<"$l")" = 1 ]
}
issue_of_pr() { # pr -> the issue its branch factory/<n>-<slug> names; fails for any other branch, a fork, or another base
	api "repos/$FACTORY_REPO/pulls/$1" --jq 'select(.head.repo.full_name == .base.repo.full_name and .base.ref == "'"$FACTORY_BASE"'")
		| .head.ref | capture("^factory/(?<n>[0-9]+)-").n' | grep -E '^[0-9]+$'
}
head_of() { api "repos/$FACTORY_REPO/pulls/$1" --jq .head.sha | grep -E '^[0-9a-f]{40}$'; }   # pr
gate_green() { # sha: the newest factory/checks status on it is success
	[ "$(api "repos/$FACTORY_REPO/commits/$1/statuses?per_page=100" --jq "[.[]|select(.context==\"$FACTORY_STATUS_CONTEXT\")][0].state // \"none\"")" = success ]
}
protected_files() { # pr -> its changed files (old and new names) under FACTORY_PROTECTED_PATHS; fails if the list cannot be read
	local files f p
	files="$(api "repos/$FACTORY_REPO/pulls/$1/files?per_page=100" --paginate --jq '.[]|.filename, (.previous_filename // empty)')" || return 1
	[ -n "$files" ] || return 1
	while IFS= read -r f; do
		for p in $FACTORY_PROTECTED_PATHS; do case "$f" in "$p"*) echo "$f"; break ;; esac; done
	done <<<"$files"
}
# The hidden marks verdict.sh writes, oldest first: "pass <sha>" or "changes <sha>". The repo is public and anyone can comment,
# so only marks from people with a role in the repo count.
verdicts() { # pr
	api "repos/$FACTORY_REPO/issues/$1/comments?per_page=100" --paginate --jq '.[]
		| select(.author_association | IN("OWNER", "MEMBER", "COLLABORATOR"))
		| .body | capture("\\A<!-- factory:check:(?<v>pass|changes) sha=(?<s>[0-9a-f]{40}) -->") | "\(.v) \(.s)"'
}
