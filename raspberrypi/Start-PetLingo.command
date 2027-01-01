#!/bin/sh
cd "$(dirname "$0")" || exit 1
echo 'PetLingo  •  請先關閉舊的 USB 測試頁與 Arduino IDE 序列埠監控視窗。'
if ! python3 -c 'import sys; sys.exit(sys.version_info < (3,9))' 2>/dev/null; then
  echo '需要 Python 3.9 或以上版本。請安裝 Python 3 再試。'
  read -r _
  exit 1
fi
python3 competition.py --port 0 || { echo '請按 Return 離開'; read -r _; exit 1; }
