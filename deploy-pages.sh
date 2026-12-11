#!/bin/sh
# 編譯後把 dist 推到 gh-pages 分支（GitHub Pages 從這個分支提供網頁）
set -e
cd "$(dirname "$0")"
npm run build
cd dist
touch .nojekyll
rm -rf .git
git init -q -b gh-pages
git add -A
git -c user.name=suwei0403 -c user.email=58391886+suwei0403@users.noreply.github.com commit -qm "Deploy $(date +%F)"
git push -f https://github.com/suwei0403/petlingo.git gh-pages
rm -rf .git
