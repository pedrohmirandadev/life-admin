#!/usr/bin/env bash
# One-time setup on your Mac. Run from the project folder:  bash setup/install.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "→ Checking Node (needs 22.18 or newer, which runs TypeScript directly)…"
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<18)) { console.error("Node "+process.versions.node+" is too old. Run: nvm install 22 && nvm use 22"); process.exit(1) }'

echo "→ Installing the Claude agents and skills into .claude/ and the CI workflow into .github/…"
mkdir -p .claude .github
cp -R setup/claude/. .claude/
cp -R setup/github/. .github/

if [ ! -f .dev.vars ]; then
  echo "→ Creating .dev.vars for local runs (not committed to git)…"
  read -r -s -p "   Choose a password for the app: " PW; echo
  SECRET=$(openssl rand -base64 48 | tr -d '\n')
  printf 'APP_PASSWORD="%s"\nSESSION_SECRET="%s"\n' "$PW" "$SECRET" > .dev.vars
fi

echo "→ Installing Next.js, React, TypeScript and Wrangler…"
npm install

echo "→ Type-checking and running tests…"
npm run check --silent | tail -5

echo "→ Test build of the app…"
npx next build > /tmp/life-admin-build.log 2>&1 && echo "   build ok" || { echo "   build failed — see /tmp/life-admin-build.log"; exit 1; }

if [ ! -d .git ]; then
  git init -q && git add -A && git commit -qm "Life Admin v1 (TypeScript + Next.js)" && echo "→ Git repository created."
fi

cat <<'MSG'

All set. Next:
  npm run dev            → open http://localhost:3000
  README.md              → "Put it online for free" (about 15 minutes, once)
  claude                 → open Claude Code here; the agents in .claude/agents are ready
MSG
