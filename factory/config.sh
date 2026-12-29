# Settings of this repo's workflow. Read by factory/bin/lib.sh. No local paths: scripts work them out when they run.
FACTORY_REPO="iMusicianDigital/retro-riot"
FACTORY_BASE="main"
FACTORY_STATUS_CONTEXT="factory/checks"   # the commit status gate.sh writes
FACTORY_STAGES="idea design arch ready building check rework approved parked needs-human"   # each is a factory:<stage> label
FACTORY_WIP=1          # issues being built or checked at once: the app is one file, so two at once would conflict
FACTORY_MAX_ROUNDS=2   # safety: this many failed checks park a PR; only the owner may change it
# safety: bots never merge a PR that touches one of these; the owner merges it. Only the owner may change the list.
FACTORY_PROTECTED_PATHS="factory/ tools/ .github/ .gitattributes _config.yml .nojekyll CNAME AGENTS.md docs/product/GOALS.md"
FACTORY_CHAT_LANGUAGE="English"           # the language bots use in chat with the owner
