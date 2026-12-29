#!/usr/bin/env bash
# Moves an issue or PR to a stage: stage.sh issue|pr <number> <stage> [reason]
# An issue enters ready or building only with the owner's design:ok and a size, and building only while there is room (FACTORY_WIP).
# A PR enters check only with a green gate on its HEAD.
# approved is not set here: only a passed check (verdict.sh) gives it.
. "$(dirname "$0")/lib.sh"
kind="${1:?issue|pr}"; n="${2:?number}"; stage="${3:?stage}"; why="${4:-}"
case "$kind" in issue|pr) ;; *) die "first argument is issue or pr" ;; esac
[[ "$n" =~ ^[0-9]+$ ]] || die "not a number: $n"
case " $FACTORY_STAGES " in *" $stage "*) ;; *) die "unknown stage '$stage' (stages: $FACTORY_STAGES)" ;; esac
[ "$stage" != approved ] || die "only a passed check gives approved: use verdict.sh"
if [ "$kind" = issue ]; then case "$stage" in ready|building)
	design_ok "$n" || die "issue #$n needs the owner's design:ok and one size label before $stage" ;;
esac; fi
if [ "$kind $stage" = "pr check" ]; then
	issue_of_pr "$n" >/dev/null || die "PR #$n is not a factory/<issue>- branch of this repo into $FACTORY_BASE"
	head="$(head_of "$n")" || die "could not read the HEAD of PR #$n"
	gate_green "$head" || die "no green $FACTORY_STATUS_CONTEXT on ${head:0:12}: run gate.sh first"
fi
if [ "$kind $stage" = "issue building" ]; then
	busy=0
	for s in building check; do
		c="$(api "repos/$FACTORY_REPO/issues?state=open&labels=factory:$s&per_page=100" --jq "[.[]|select((.pull_request|not) and .number != $n)]|length")"
		busy=$((busy + c))
	done
	[ "$busy" -lt "$FACTORY_WIP" ] || die "$busy issue(s) already being built or checked (FACTORY_WIP=$FACTORY_WIP)"
fi
set_stage "$n" "$stage" || die "could not move #$n to $stage"
[ -z "$why" ] || comment "$n" "→ **$stage**: $why"
log_run stage "$kind#$n" "$stage" "$why"
echo "$kind #$n is at $stage"
