#!/bin/sh
# PetLingo Raspberry Pi 一鍵安裝：
#   1. 安裝 pyserial、把自己加進 dialout 群組（可以讀 Arduino 的序列埠）
#   2. 下載 PetLingo 網頁到 web/（手機開 http://<Pi 的 IP>:8080/ 就是 App）
#   3. 設定開機自動執行（systemd 服務 petlingo-bridge），用目前的使用者與資料夾
#
# 用法（在 raspberrypi 資料夾裡）：
#   sh install.sh              全部做
#   sh install.sh --fake       服務用模擬資料（還沒接 Arduino 時先試）
#   sh install.sh --no-web     不下載網頁
#   sh install.sh --web-only   只更新網頁（網站改版後重跑這個）
set -e
cd "$(dirname "$0")"
DIR="$(pwd)"
USER_NAME="$(id -un)"
FAKE=""
WEB=1
SERVICE=1
for a in "$@"; do
  case "$a" in
    --fake) FAKE=" --fake" ;;
    --no-web) WEB=0 ;;
    --web-only) SERVICE=0 ;;
    *) echo "不認得的參數：$a"; exit 1 ;;
  esac
done

if [ "$SERVICE" = 1 ]; then
  echo "== 1/3 安裝 pyserial、序列埠權限"
  sudo apt-get update -q
  sudo apt-get install -y python3-serial
  sudo usermod -aG dialout "$USER_NAME"
fi

if [ "$WEB" = 1 ]; then
  echo "== 2/3 下載 PetLingo 網頁到 web/"
  TMP="$(mktemp -d)"
  if curl -fsSL https://codeload.github.com/suwei0403/petlingo/tar.gz/refs/heads/gh-pages -o "$TMP/web.tgz"; then
    mkdir -p "$TMP/x"
    tar -xzf "$TMP/web.tgz" -C "$TMP/x" --strip-components=1
    rm -rf web
    mv "$TMP/x" web
    echo "   完成：$(du -sh web | cut -f1)"
  else
    echo "   下載失敗（沒有網路？）。之後重跑：sh install.sh --web-only"
  fi
  rm -rf "$TMP"
fi

if [ "$SERVICE" = 1 ]; then
  echo "== 3/3 設定開機自動執行"
  sudo tee /etc/systemd/system/petlingo-bridge.service > /dev/null <<EOF
[Unit]
Description=PetLingo Arduino bridge (collect + forward)
After=network-online.target

[Service]
User=$USER_NAME
WorkingDirectory=$DIR
ExecStart=/usr/bin/python3 $DIR/petlingo_bridge.py$FAKE
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  sudo systemctl daemon-reload
  sudo systemctl enable petlingo-bridge
  sudo systemctl restart petlingo-bridge
fi

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo
echo "好了！同一個 Wi-Fi 的手機／電腦打開： http://${IP:-<Pi 的 IP>}:8080/"
echo "看即時紀錄：journalctl -u petlingo-bridge -f"
[ "$SERVICE" = 1 ] && echo "（第一次安裝要重新開機一次，序列埠權限才會生效：sudo reboot）"
exit 0
