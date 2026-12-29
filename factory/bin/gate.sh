#!/usr/bin/env bash
# The gate. Run it from the worktree of a factory/<issue>-<slug> branch with everything committed.
# In order: refuse private email addresses and secrets in the new commits, push the branch, run verify.sh, and write
# the result on the commit as the factory/checks status. Only this script writes that status. verify.sh is main's copy too.
. "$(dirname "$0")/lib.sh"
cd "$REPO_ROOT"
branch="$(git rev-parse --abbrev-ref HEAD)"
[[ "$branch" =~ ^factory/[0-9]+- ]] || die "the gate runs on a factory/<issue>-<slug> branch, not on $branch"
[ -z "$(git status --porcelain)" ] || die "uncommitted or untracked files: commit or remove them first"
sha="$(git rev-parse HEAD)"; range="origin/$FACTORY_BASE..HEAD"
[ "$(git rev-list --count "$range")" -gt 0 ] || die "no commits on top of origin/$FACTORY_BASE"
log="$STATE_DIR/logs/gate-${sha:0:12}.log"
fail() { log_run gate "$sha" "fail:$1" "$log"; echo "GATE=fail:$1 LOG=$log"; exit 1; }

# Everything below up to the push runs before any commit leaves this machine.
if git log --format='%ae%n%ce' "$range" | grep -vxE '[^@ ]+@users\.noreply\.github\.com|noreply@github\.com' >/dev/null; then
	echo "A commit carries a real email address, and this repo is public. Set a GitHub noreply address (PLAYBOOK, Builder) and redo the commits."
	fail email
fi
rules=(   # name, pattern; a finding prints the rule, file and commit, never the value
	key-assignment '(api[_-]?key|secret|token|password)["'"'"' ]*[:=] *["'"'"'][A-Za-z0-9_\-]{16,}'
	openai-key 'sk-[A-Za-z0-9]{20,}|sk-proj-[A-Za-z0-9_\-]{20,}'
	anthropic-key 'sk-ant-[A-Za-z0-9_\-]{20,}'
	aws-access-key 'AKIA[0-9A-Z]{16}'
	private-key '-----BEGIN [A-Z ]*PRIVATE KEY'
	github-token 'gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,}'
	google-api-key 'AIza[0-9A-Za-z_\-]{30,}'
	linear-api-key 'lin_api_[A-Za-z0-9]{30,}'
	local-path '[A-Z]:[\\/]+Users[\\/]|/[a-z]/Users/[A-Za-z0-9]'
)
# Every commit, so a secret removed again in a later commit is still found; -m also shows what a merge commit adds.
git -c core.quotePath=false log -m -p --text --no-ext-diff --no-textconv --format='commit %h' "$range" >"$log.scan" || { rm -f "$log.scan"; fail scanner; }
found=""
for ((i = 0; i < ${#rules[@]}; i += 2)); do
	rc=0; lines="$(LC_ALL=C grep -naiE -e "^\+.*(${rules[i+1]})" "$log.scan")" || rc=$?
	[ "$rc" -le 1 ] || { rm -f "$log.scan"; fail scanner; }
	for l in $(cut -d: -f1 <<<"$lines"); do
		where="$(LC_ALL=C awk -v n="$l" '/^commit /{c=$2} /^\+\+\+ b\//{f=substr($0,7)} NR==n{print f " in " c; exit}' "$log.scan")"
		found+="${rules[i]}: $where"$'\n'
	done
done
rm -f "$log.scan"
[ -z "$found" ] || { echo "Secret or local path found (value not shown), nothing pushed:"; sort -u <<<"$found"; fail secret; }

git push -q origin "$branch:refs/heads/$branch" || fail push
status() { api -X POST "repos/$FACTORY_REPO/statuses/$sha" -f state="$1" -f context="$FACTORY_STATUS_CONTEXT" -f description="$2" >/dev/null; }
status pending "verify.sh is running"
if bash "$FACTORY_DIR/../tools/dev/verify.sh" "$REPO_ROOT" >"$log" 2>&1; then
	status success "secret scan and verify.sh passed"; log_run gate "$sha" pass; cat "$log"; echo "GATE=pass $sha"
else
	cat "$log"; status failure "verify.sh failed"; fail verify
fi
