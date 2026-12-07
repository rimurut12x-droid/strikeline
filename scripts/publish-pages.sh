#!/usr/bin/env bash
# Build the app and push web/dist to the gh-pages branch (GitHub Pages).
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
SSH_CMD="$(git config --get core.sshCommand || echo ssh)"
REMOTE="$(git remote get-url origin)"
TMP="$(mktemp -d)"
cp -R web/dist/. "$TMP/"
touch "$TMP/.nojekyll"
cd "$TMP"
git init -q -b gh-pages
git add -A
TZ=UTC git -c user.name="$(git -C "$OLDPWD" config user.name)" -c user.email="$(git -C "$OLDPWD" config user.email)" commit -qm "Deploy app"
GIT_SSH_COMMAND="$SSH_CMD" git push -f "$REMOTE" gh-pages
echo "pushed gh-pages"
