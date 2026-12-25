# PetLingo 硬體：引腳、安裝步驟、測試程式

要做的功能和進度見[完整清單](../docs/petlingo-plan.md)。

## 引腳

![接線圖](wiring.svg)

| 元件 | 元件腳位 | 擴充板 |
|---|---|---|
| RGB 燈 | 綠／紅／藍 | D2／D3／D4 的 S |
| | 共用腳 | G（共陰極）或 V（共陽極） |
| HX711 | VCC、GND | D8 的 V、G |
| | DT、SCK | D8 的 S、D9 的 S |
| OLED SSD1306 | SCL、SDA、GND、VCC | 印「IIO」的接頭：SCL、SDA、−、＋ |

- 單顆的 RGB LED，三隻顏色腳各要串一顆 220～330 Ω 電阻；已經做成模組的通常內建。
- D0、D1 給 USB 用，不要接。拔插線之前先拔掉 USB。
- 空著可用：D5、D6、D7、D10～D13、A0～A3。

## 安裝

### 1. Arduino Uno
1. 安裝 Arduino IDE（目前用 2.3.11）。
2. 工具 → 管理程式庫，安裝 **U8g2**。只有單獨測秤的 `hx711_calibrate` 需要另外裝 **HX711**（作者 bogde）。
3. 開發板選 **Arduino Uno**，選對連接埠，上傳 [`arduino/PetLingo_Uno_Shield/`](../arduino/PetLingo_Uno_Shield/)。
4. 第一次要校正秤：打開測試網頁，清空秤盤按「歸零」，放上已知重量的東西，輸入公克數按「校正」。

### 2. 鏡頭 AMB82-MINI
1. 接上**外接天線**，沒接會找不到 Wi-Fi。
2. Arduino IDE 安裝 Realtek AmebaPro2 開發板套件，開發板選 AMB82-MINI。
3. 在 [`arduino/amb82_camera/`](../arduino/amb82_camera/) 把 `wifi_secret.example.h` 複製成 `wifi_secret.h`，填入自己的 Wi-Fi。**這個檔案不要上傳到 GitHub**（已設定 git 略過）。
4. 按住 UART DOWNLOAD，按一下 RESET，放開 UART DOWNLOAD，再上傳。
5. 上傳完按一下 RESET。藍燈亮表示已連上 Wi-Fi。

### 3. Raspberry Pi 5
```bash
git clone https://github.com/suwei0403/petlingo.git
cd petlingo/raspberrypi
sh install.sh
sudo reboot
```
把 Arduino 用 USB 接到樹莓派，鏡頭和樹莓派連同一個 Wi-Fi。手機打開 `http://<Pi 的 IP>:8080/`，到「看見變化」頁看 Raspberry Pi 連線。細節見 [`raspberrypi/README.md`](../raspberrypi/README.md)。
這一步還沒在真的樹莓派 5 上試過。

## 測試程式

| 檔案 | 測什麼 | 狀態 |
|---|---|---|
| [`test-page/live.html`](test-page/live.html) | 一頁測完鏡頭、OLED、秤、RGB，也能校正秤。下載後用電腦版 Chrome 或 Edge 開 | 目前使用 |
| [`../raspberrypi/test_petlingo_bridge.py`](../raspberrypi/test_petlingo_bridge.py) | 樹莓派程式的自動測試，不需要硬體。在 `raspberrypi` 裡執行 `python3 -m unittest` | 目前使用 |
| [`sketches/hx711_calibrate/`](sketches/hx711_calibrate/hx711_calibrate.ino) | 只看秤的原始數字（序列埠 9600） | 可單獨使用 |
| [`sketches/petlingo_rgb/`](sketches/petlingo_rgb/petlingo_rgb.ino) | 只測 RGB 燈（序列埠 115200） | 早期版本 |
| [`old/petlingo_combined/`](old/petlingo_combined/petlingo_combined.ino) | OLED＋超音波＋秤 | **舊版**，設計已不用超音波 |

也可以不接 Arduino，用模擬資料試樹莓派程式：`python3 petlingo_bridge.py --fake`。
