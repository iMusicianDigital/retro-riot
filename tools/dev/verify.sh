#!/usr/bin/env bash
# The gate's checks for this repo: verify.sh [<checkout>]  (default: the checkout this file is in)
# Exit 0: everything passed. Anything else is a failure, including a tool that is missing: nothing is ever skipped.
set -euo pipefail
fail() { echo "FAIL: $*" >&2; exit 1; }
for t in git node grep; do command -v "$t" >/dev/null || fail "$t is not installed"; done
root="${1:-$(dirname "$0")/../..}"
cd "$root" && root="$(git rev-parse --show-toplevel)" && cd "$root" || fail "not a git checkout: $root"

# 1. The app is there, looks like the app, and every inline script parses.
[ -s index.html ] || fail "index.html is missing or empty"
git ls-files --error-unmatch index.html >/dev/null 2>&1 || fail "index.html is not committed"
node - <<'JS' || fail "index.html"
const vm = require("vm"), html = require("fs").readFileSync("index.html", "utf8");
const bad = m => { console.error(m); process.exitCode = 1; };
if (!/^<!DOCTYPE html>/i.test(html)) bad("does not start with <!DOCTYPE html> (Jekyll rewrites a file that starts with ---)");
if (!/<\/html>\s*$/i.test(html)) bad("does not end with </html>: is the file cut off?");
for (const id of ["join", "app", "joinBtn", "board"]) if (!html.includes(`id="${id}"`)) bad(`no element with id="${id}"`);
let n = 0;
for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
  if (/\bsrc\s*=/i.test(m[1]) || !m[2].trim()) continue;
  if (/\btype\s*=\s*["']?(?!text\/javascript)/i.test(m[1])) { bad("an inline script has a type this check cannot parse"); continue; }
  n++;
  const line = html.slice(0, m.index + m[0].indexOf(">") + 1).split("\n").length;
  try { new vm.Script(m[2], { filename: "index.html", lineOffset: line - 1 }); }
  catch (e) { bad(String(e.stack).split("\n").slice(0, 4).join("\n")); }
}
if (!n) bad("no inline script found");
JS

# 2. Nothing but index.html reaches the public site, and nothing can break the Pages build.
[ ! -e .nojekyll ] || fail ".nojekyll would publish every file in the repo"
[ -s _config.yml ] || fail "_config.yml is missing: it keeps the project files off the public site"
grep -vE '^(#.*|exclude:|  - [A-Za-z0-9._-]+|)$' <(tr -d '\r' <_config.yml) && fail "_config.yml may hold only the exclude list"
while IFS= read -r f; do
	case "$f" in index.html|.*|_config.yml) continue ;; esac
	grep -qxF "  - $f" <(tr -d '\r' <_config.yml) || fail "$f would be published: add it to exclude in _config.yml"
done < <(git ls-files | cut -d/ -f1 | sort -u)

# 3. Every shell script parses.
while IFS= read -r f; do bash -n "$f" || fail "$f"; done < <(git ls-files '*.sh')
echo "ok: index.html, public files, shell scripts"
