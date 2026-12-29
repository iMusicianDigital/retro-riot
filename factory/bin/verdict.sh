#!/usr/bin/env bash
# Records the Checker's verdict: verdict.sh <pr> pass|changes <report.md> <checked-sha>
# <checked-sha> is the PR's HEAD read before the check started. If HEAD has moved since, nothing is written.
# pass: approved, or parked for the owner when the PR touches FACTORY_PROTECTED_PATHS.
# changes: rework; the FACTORY_MAX_ROUNDS-th time, parked.
. "$(dirname "$0")/lib.sh"
pr="${1:?pr}"; verdict="${2:?pass|changes}"; report="${3:?report file}"; checked="${4:?checked sha}"
case "$verdict" in pass|changes) ;; *) die "a verdict is pass or changes" ;; esac
[ -s "$report" ] || die "report $report is missing or empty"
issue="$(issue_of_pr "$pr")" || die "PR #$pr is not a factory/<issue>- branch of this repo into $FACTORY_BASE"
labels_of "$pr" | grep -qx factory:check || die "PR #$pr is not at factory:check: no verdict written"
head="$(head_of "$pr")" || die "could not read the HEAD of PR #$pr: no verdict written"
[ "$checked" = "$head" ] || die "checked ${checked:0:12} but HEAD is ${head:0:12}: no verdict written, check the new HEAD"
next=rework; why=""
if [ "$verdict" = pass ]; then
	gate_green "$head" || die "no green $FACTORY_STATUS_CONTEXT on ${head:0:12}: run gate.sh first, no verdict written"
	next=approved
	prot="$(protected_files "$pr")" || die "could not read the files of PR #$pr: no verdict written"
	[ -z "$prot" ] || { next=parked; why="it changes protected files, so the owner merges it on GitHub: $(tr '\n' ' ' <<<"$prot")"; }
fi
comment "$pr" "$(printf '<!-- factory:check:%s sha=%s -->\n### Check · %s\n\n%s\n' "$verdict" "$head" "$verdict" "$(cat "$report")")"
if [ "$verdict" = changes ]; then
	marks="$(verdicts "$pr")" || die "could not count the rounds of PR #$pr; the PR stays at check"
	rounds="$(grep -c '^changes ' <<<"$marks" || true)"
	[ "$rounds" -lt "$FACTORY_MAX_ROUNDS" ] || { next=parked; why="$rounds checks failed; the Navigator reworks the design or closes it"; }
fi
issue_stage="$next"; [ "$next" != rework ] || issue_stage=building
set_stage "$pr" "$next" && set_stage "$issue" "$issue_stage" || die "could not move the labels of PR #$pr or issue #$issue"
[ -z "$why" ] || comment "$pr" "→ **$next**: $why"
log_run check "pr#$pr" "$verdict" "sha=$head stage=$next"
echo "PR #$pr: $verdict, now at $next"
