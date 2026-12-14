# PetLingo Raspberry Pi 主機程式

`petlingo_bridge.py`：Raspberry Pi 用 USB 接 Arduino（一塊或兩塊），**只收集與轉發資料，不跑模型**。
影像與骨架點偵測在 ESP32／PetLingo 網頁那一端，不在 Pi 上。

- 收集：每行 JSON 加上時間，存成 `data/YYYY-MM-DD.jsonl`（一天一個檔，可直接用 Excel／Python 分析）。
- 整理：今天的吃掉 g、喝掉 ml（只算正式紀錄）、待確認筆數、碗前停留分鐘、水位、靠近次數。Pi 重開機會把今天的檔讀回來。
- 轉發：同一個 Wi-Fi 下的手機／電腦用瀏覽器開 `http://<Pi 的 IP>:8080/api/today` 就看得到；`--forward URL` 可再把每筆 POST 到伺服器。
- 午夜自動送 `RESET` 給 Arduino，讓 OLED 的今日累計歸零。

## 一鍵安裝（建議）
```bash
git clone https://github.com/suwei0403/petlingo.git
cd petlingo/raspberrypi
sh install.sh            # 裝 pyserial、序列埠權限、下載 PetLingo 網頁、設定開機自動執行
sudo reboot              # 第一次要重開機一次，序列埠權限才會生效
```
- 還沒接 Arduino 想先試：`sh install.sh --fake`（服務用模擬資料）。
- 網站改版後只更新網頁：`sh install.sh --web-only`。不要網頁：`--no-web`。
- 裝好後，同一個 Wi-Fi 的手機／電腦打開 `http://<Pi 的 IP>:8080/` 就是 PetLingo App；「看見變化」頁的 **🍓 Raspberry Pi 連線** 會自動連上這台 Pi，Arduino 的吃喝量就進到 App 裡，也能按鈕啟動逗貓棒、秤歸零。
- 電腦上的本機版（`http://localhost:5191/`）也可以在那一區輸入 Pi 的 IP 連線。GitHub Pages 的 https 網站不行（瀏覽器不讓 https 頁面讀 http 的 Pi）。
- 從 Pi 提供的網頁（http）打開時，鏡頭觀察等需要相機的功能，手機瀏覽器會擋；那些功能請用 GitHub Pages 網站。

## 手動安裝與執行
```bash
sudo apt install python3-serial          # 只需要 pyserial，其餘都是 Python 內建
sudo usermod -aG dialout $USER           # 讓自己有權限讀序列埠（做完要重新登入）
python3 petlingo_bridge.py --fake        # 先不接 Arduino，用模擬資料測試
python3 petlingo_bridge.py               # 自動找 /dev/ttyACM*、/dev/ttyUSB*
python3 petlingo_bridge.py --port /dev/ttyACM0 --port /dev/ttyACM1   # 兩塊 Arduino
```
參數：`--data-dir` 資料夾、`--http 0.0.0.0:8080`（`off` 不開）、`--forward URL`、`--web 資料夾`（預設 `web/`，裡面有 `index.html` 才會提供網頁；`off` 不提供）。

## HTTP API
| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/today` | 今天的累計 |
| GET | `/api/latest` | 最近 50 筆原始資料 |
| GET | `/api/readings?since=N` | 第 N 筆之後的資料，回傳 `next` 給下一次輪詢 |
| POST | `/api/cmd` | `{"cmd":"TEASE"}` 轉送給 Arduino；只接受 `TARE`、`TEASE`、`STATUS`、`RESET`、`AUTOTEASE 0/1`、`CAL <克數>` |

例：`curl -X POST -d '{"cmd":"TEASE"}' http://<Pi 的 IP>:8080/api/cmd`

API 沒有密碼，只適合在家裡／比賽現場的區域網路使用，不要開到網際網路上。

## 開機自動執行（systemd，手動版；install.sh 已經幫你做好）
```bash
sudo cp petlingo-bridge.service /etc/systemd/system/
sudo nano /etc/systemd/system/petlingo-bridge.service   # 改 User 與路徑
sudo systemctl enable --now petlingo-bridge
journalctl -u petlingo-bridge -f                         # 看即時紀錄
```
