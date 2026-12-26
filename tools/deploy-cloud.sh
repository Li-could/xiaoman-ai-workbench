#!/usr/bin/env bash
# 仅用于已有 HTTPS、独立环境变量、备份及 systemd 服务的目标主机。
set -euo pipefail
: "${DEPLOY_HOST:?请设置目标主机 DEPLOY_HOST}"
: "${DEPLOY_USER:?请设置部署账号 DEPLOY_USER}"
DIR="${DEPLOY_DIR:-/opt/xiaoman-workbench}"
SERVICE="${DEPLOY_SERVICE:-xiaoman.service}"
[[ "$DIR" =~ ^/[a-zA-Z0-9_/.-]+$ && "$DIR" != *..* && "$DIR" != / ]]
[[ "$SERVICE" =~ ^[a-zA-Z0-9_.@-]+$ ]]
cd "$(dirname "$0")/.."
python3 tools/package-release.py
file="dist/xiaoman-ai-$(node -p "require('./package.json').version")-rc.zip"
# 不复制本地 .env、数据、上传文件或 Git 工作区。仅允许 SSH 已校验的主机。
ssh -o StrictHostKeyChecking=yes "$DEPLOY_USER@$DEPLOY_HOST" "
  set -eu
  cd '$DIR'
  tmp=\$(mktemp)
  trap 'rm -f \"\$tmp\"' EXIT
  cat > \"\$tmp\"
  unzip -oq \"\$tmp\"
  npm ci --omit=dev --ignore-scripts
  sudo systemctl restart '$SERVICE'
  curl --retry 8 --retry-connrefused --retry-delay 2 -fsS http://127.0.0.1:8787/api/health
  systemctl is-active '$SERVICE'
" < "$file"
