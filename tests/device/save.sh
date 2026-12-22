#!/usr/bin/env bash
# save.sh <name> <folder>: puts the folder on branch ci-results/<name>.
set -e
url=$(git config --get remote.origin.url); header=$(git config --get http.https://github.com/.extraheader || true)
cd "$2"; echo "$GITHUB_SHA" > commit.txt; rm -rf .git; git init -q
git config user.name ci; git config user.email ci@users.noreply.github.com
[ -n "$header" ] && git config http.https://github.com/.extraheader "$header"
git add -A; git commit -qm "$1 $GITHUB_SHA"; git push -qf "$url" "HEAD:refs/heads/ci-results-$1"
