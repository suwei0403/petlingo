# PetLingo 硬體：引腳、安裝步驟、測試程式

要做的功能和進度見[完整清單](../docs/petlingo-plan.md)。整理日期：2026-12-25，電腦端在 Windows 11 上使用。

## 資料夾

| 位置 | 內容 | 狀態 |
|---|---|---|
| [`on-boards-now/`](on-boards-now/) | **目前板子上正在跑的程式**（Uno 和鏡頭） | 使用中。Uno 這版還留著超音波的程式，沒接也能跑 |
| [`../arduino/PetLingo_Uno_Shield/`](../arduino/PetLingo_Uno_Shield/)、[`../arduino/amb82_camera/`](../arduino/amb82_camera/) | **新版**，會和樹莓派串接，沒有超音波 | 只編譯過，**還沒上傳到板子** |
| [`test-page/live.html`](test-page/live.html) | 測試網頁：鏡頭、秤、OLED、RGB，也能校正秤 | 使用中，兩種版本的 Uno 程式都能用 |
| [`tools/`](tools/) | 設定 Wi-Fi、上傳鏡頭程式的小工具（PowerShell） | **改過檔案路徑後還沒重新執行過** |
| [`../raspberrypi/test_petlingo_bridge.py`](../raspberrypi/test_petlingo_bridge.py) | 樹莓派程式的自動測試，不需要硬體 | 使用中 |
| [`sketches/hx711_calibrate/`](sketches/hx711_calibrate/hx711_calibrate.ino) | 只看秤的原始數字（序列埠 9600） | 可單獨使用 |
| [`sketches/petlingo_rgb/`](sketches/petlingo_rgb/petlingo_rgb.ino) | 只測 RGB 燈（序列埠 115200） | 最早的版本 |
| [`old/petlingo_combined/`](old/petlingo_combined/petlingo_combined.ino) | OLED＋超音波＋秤 | **舊版**，設計已不用超音波 |

## 引腳

![接線圖](wiring.svg)

| 元件 | 元件腳位 | 擴充板 |
|---|---|---|
| RGB 燈 | 綠／紅／藍 | D2／D3／D4 的 S |
| | 共用腳 | G（共陰極）或 V（共陽極） |
| HX711 | VCC、GND | D8 的 V、G |
| | DT、SCK | D8 的 S、D9 的 S |
| OLED SSD1306（位址 0x3C） | SCL、SDA、GND、VCC | 印「IIO」的接頭：SCL（A5）、SDA（A4）、−、＋ |
| 鏡頭 | 不接 Arduino | 用自己的 USB 供電，走 Wi-Fi |

- 單顆的 RGB LED，三隻顏色腳各要串一顆 220～330 Ω 電阻；已經做成模組的通常內建。
- D0、D1 給 USB 用，不要接。拔插線之前先拔掉 USB。
- **Arduino 的 5V 不可以接到鏡頭板的腳位。**
- 目前板子上的版本另外保留了兩個可以不接的東西：超音波（Trig A2、Echo A3）和鏡頭訊息線（鏡頭 21 → D10）。新版都不用。

## 軟體版本

| 項目 | 版本 |
|---|---|
| Arduino IDE | 2.3.11（內附 arduino-cli 1.6.0） |
| Arduino AVR Boards | 1.8.8 |
| Realtek Ameba Boards（AmebaPro2） | 4.1.0 |
| 函式庫 U8g2 | 2.36.19 |

- Realtek 套件要先在 Arduino IDE 的「偏好設定 → 其他開發板管理員網址」加入：
  `https://github.com/ambiot/ambpro2_arduino/raw/main/Arduino_package/package_realtek_amebapro2_index.json`
- 只有 `hx711_calibrate` 需要另外裝函式庫 **HX711**（作者 bogde）。

## 安裝

原本的電腦上，Uno 是 COM3，鏡頭（CH340 晶片）是 COM5。換電腦或 USB 孔後可能不同，請看 Arduino IDE 的「工具 → 連接埠」。
**上傳前先關掉測試網頁和序列埠監控視窗**，一個連接埠一次只能給一個程式用。

### 1. Arduino Uno
1. 用 Arduino IDE 開啟程式的 `.ino` 檔。
2. 開發板選 Arduino Uno，選對連接埠，按上傳。

### 2. 鏡頭 AMB82-MINI
1. **先接上外接天線**（IPEX 接頭），沒有天線幾乎收不到 Wi-Fi。
2. 設定 Wi-Fi：執行 `tools/set-wifi.ps1`，或把 `wifi_secret.example.h` 複製成 `wifi_secret.h` 再填入。**`wifi_secret.h` 不可以上傳到 GitHub**（已設定 git 略過）。
3. 進入上傳模式：按住 **UART DOWNLOAD** 不放，按一下 **RESET**，再放開 UART DOWNLOAD。
4. 開發板選 AMB82-MINI，按上傳，約 1 分鐘。
5. 上傳完**只按一下 RESET**，程式才會開始跑。藍燈亮表示已連上 Wi-Fi。

也可以用工具帶你一步一步做，並測試 Wi-Fi 和串流（在 `hardware` 資料夾裡執行）：
```powershell
powershell -ExecutionPolicy Bypass -File tools\upload-camera.ps1 -Port COM5
```
預設是目前板子上的版本。要用新版，`upload-camera.ps1` 和 `set-wifi.ps1` 都加上 `-Sketch ..\arduino\amb82_camera`。

### 3. Raspberry Pi 5
```bash
git clone https://github.com/suwei0403/petlingo.git
cd petlingo/raspberrypi
sh install.sh
sudo reboot
```
把裝了**新版程式**的 Arduino 用 USB 接到樹莓派，鏡頭和樹莓派連同一個 Wi-Fi。手機打開 `http://<Pi 的 IP>:8080/`，到「看見變化」頁看 Raspberry Pi 連線。細節見 [`raspberrypi/README.md`](../raspberrypi/README.md)。
這一步還沒在真的樹莓派 5 上試過。

## 測試

**測試網頁**
1. 下載 [`live.html`](test-page/live.html)，用電腦版 Chrome 或 Edge 開啟。
2. 按「連接 Arduino」，選擇 Uno 的連接埠。
3. 鏡頭會自動連線；第一次請按「自動連接鏡頭」，用藍牙選「PetLingo-CAM」。
4. 校正秤：清空秤盤按「歸零」，放上已知重量的東西，輸入公克數，按「校正」。
5. 按「開始全部測試」。

「更換鏡頭的 Wi-Fi（用藍牙）」要新版的鏡頭程式才有作用，而且目前沒有配對或加密。

**樹莓派程式**：在 `raspberrypi` 資料夾執行 `python3 -m unittest`。不接 Arduino 想試試看，執行 `python3 petlingo_bridge.py --fake`。

### 目前的測試結果

| 項目 | 結果 |
|---|---|
| Arduino、OLED、HX711 | 程式有偵測到 |
| 鏡頭 Wi-Fi 串流 | 正常，每秒約 20 到 29 張 |
| 鏡頭藍牙 | 電腦找得到，也連得上 |
| RGB 顏色、OLED 文字 | 還沒有人用眼睛確認 |
| 秤 | 還沒校正 |
| 新版 Arduino 和鏡頭程式 | 只編譯成功，沒有上板測試 |
| 樹莓派程式和網頁 | 用模擬的裝置測試通過，沒有在真的樹莓派上執行過 |

## 鏡頭連不上 Wi-Fi 時
- 確認天線有接好。實測接上天線前後，訊號從約 -89 dBm 變成約 -50 dBm。
- 電腦和鏡頭要連同一個 Wi-Fi。
- 手機熱點：名稱要一模一樣，包括前後的空白；熱點要保持開啟，建議開 2.4 GHz。
- 程式每次重試之間要留幾秒。改成很快重試的那一版一直連不上，換回來就好了；確切原因沒有查明。
- 目前板子上的版本一次只能有一個裝置看影像，新版可以 3 個。
