#!/usr/bin/env bash
# Merges the PRs at factory:approved, and only when all of this holds for the exact commit being merged:
#   the issue has the owner's design:ok; the last check passed this commit; the gate is green on it; no protected file changes.
# Merging to main publishes the site. ship.sh --dry-run prints what it would do and changes nothing.
. "$(dirname "$0")/lib.sh"
dry=""; case "${1:-}" in "") ;; --dry-run) dry=1 ;; *) die "usage: ship.sh [--dry-run]" ;; esac
block() { # pr stage reason
	echo "PR #$1 NOT MERGED: $3"
	[ -z "$dry" ] || return 0
	set_stage "$1" "$2" || die "could not move PR #$1 to $2"
	comment "$1" "→ **$2**: not merged, $3."
	log_run ship "pr#$1" blocked "$3"
}
prs="$(api "repos/$FACTORY_REPO/issues?state=open&labels=factory:approved&per_page=100" --jq '.[]|select(.pull_request)|.number')"
[ -n "$prs" ] || { echo "nothing to ship"; exit 0; }
for pr in $prs; do
	issue="$(issue_of_pr "$pr")" || { block "$pr" needs-human "it is not a factory/<issue>- branch of this repo into $FACTORY_BASE"; continue; }
	sha="$(head_of "$pr")" || die "could not read the HEAD of PR #$pr"
	design_ok "$issue" || { block "$pr" needs-human "issue #$issue lacks the owner's design:ok or a size"; continue; }
	marks="$(verdicts "$pr")" || die "could not read the verdicts of PR #$pr"
	[ "$(tail -n 1 <<<"$marks")" = "pass $sha" ] || { block "$pr" check "the last check did not pass the current commit ${sha:0:12}"; continue; }
	gate_green "$sha" || { block "$pr" needs-human "$FACTORY_STATUS_CONTEXT is not green on ${sha:0:12}"; continue; }
	prot="$(protected_files "$pr")" || die "could not read the files of PR #$pr"
	[ -z "$prot" ] || { block "$pr" parked "it changes protected files; the owner merges it on GitHub"; continue; }
	if [ -n "$dry" ]; then echo "PR #$pr WOULD MERGE ${sha:0:12}"; continue; fi
	# The author address of the merge commit is public: use the noreply address gate.sh already checked on this commit.
	mail="$(api "repos/$FACTORY_REPO/commits/$sha" --jq .commit.author.email)"
	# --match-head-commit: if HEAD moves after the checks above, GitHub refuses the merge.
	if gh pr merge "$pr" -R "$FACTORY_REPO" --squash --delete-branch --match-head-commit "$sha" --author-email "$mail" >/dev/null; then
		log_run ship "pr#$pr" merged "$sha"; echo "PR #$pr MERGED"
		api -X PATCH "repos/$FACTORY_REPO/issues/$issue" -f state=closed -f state_reason=completed >/dev/null || echo "issue #$issue NOT CLOSED: close it by hand"
	else block "$pr" needs-human "GitHub refused the merge (a conflict with $FACTORY_BASE, or HEAD moved)"; fi
done
