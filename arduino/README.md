# PetLingo Arduino 原型程式

對應作品說明書「(二) 硬體原型：Arduino 與 Raspberry Pi 整合」（圖01～03）。
程式：`PetLingo_Uno/PetLingo_Uno.ino`（Arduino Uno／Nano，ATmega328P）。

Arduino 只負責**讀感測器、控制元件、每行送一段 JSON**；判讀（個體基準、待確認、每日統計）交給 Raspberry Pi 和 PetLingo App。
ESP32-S3 主機（體重秤＋ToF）是另一支程式：`esp32/`，兩邊輸出格式相同。

## 元件做什麼

| 元件 | 功能 |
|---|---|
| 荷重元＋HX711（不鏽鋼碗下方） | 量碗內重量。3 秒內晃動小於 2 g 才算穩定；穩定後比上一次少 3 g 以上記一筆「吃掉／喝掉」 |
| 超音波 HC-SR04 | 30 cm 內＝寵物在碗前。靠近時亮黃燈；每累計 1 分鐘送一筆 `zone 餐碗` |
| 伺服馬達 SG90＋逗貓棒 | 寵物靠近時自動搖 4 秒（5 分鐘內不重複），或由 Pi 下 `TEASE` 指令 |
| 水位感測器 | 飲水盒水量；低於 25% 亮紅燈並送 `low_water`，回到 35% 才解除 |
| OLED 0.96" SSD1306（I2C） | 顯示碗重、今天累計、水位、寵物是否在旁（英文，u8x8 字型沒有中文） |
| LED 綠／黃／紅 | 綠＝正常（慢慢呼吸）、黃＝寵物在旁、紅＝水太少／碗被拿起／秤異常。亮度 `LED_BRIGHT` 預設 40/255，避免驚嚇寵物 |

### 「待確認」怎麼判斷（對應說明書「可疑資料先確認」）
- 寵物在碗前時（超音波偵測到）**先不結算**，牠的頭或腳可能壓到碗；離開、重量穩定後才算。
- 重量減少，但前 90 秒內**沒偵測到寵物靠近** → `pending`，原因「沒偵測到寵物靠近」（可能灑出、蒸發）。
- 一次少 200 g 以上 → `pending`，原因「移碗或打翻」。
- 碗被拿起（比歸零時輕 30 g 以上）→ 暫停判斷；放回後重新當基準，期間少掉的量標「移碗」。
- 重量增加 15 g 以上 → 當作加飼料／加水（`refill` 事件），不算吃。

## 接線（單一 Arduino Uno／Nano）

| 元件 | 元件腳位 | Arduino |
|---|---|---|
| HX711 | VCC / GND | 5V / GND |
| | DT (DOUT) | D2 |
| | SCK | D4 |
| 荷重元 → HX711 | 紅 E+、黑 E−、白 A−、綠 A+ | （接 HX711 板子上，顏色依荷重元說明為準） |
| HC-SR04 | VCC / GND | 5V / GND |
| | Trig | D7 |
| | Echo | D8 |
| 伺服馬達 SG90 | 紅 / 棕 | 5V / GND（建議外接 5V 電源，GND 和 Arduino 共地） |
| | 橘（訊號） | D9 |
| LED 綠 | 長腳 → 220Ω → | D5 |
| LED 黃 | 長腳 → 220Ω → | D6 |
| LED 紅 | 長腳 → 220Ω → | D11 |
| | 短腳 | GND |
| 水位感測器 | + | D12（量的時候才通電，減少電極腐蝕） |
| | − | GND |
| | S | A0 |
| OLED SSD1306 I2C | VCC / GND | 5V / GND |
| | SDA / SCL | A4 / A5 |

> 為什麼 LED 不放 D9／D10：Servo 函式庫用 Timer1，會讓 D9、D10 不能調亮度。

### 拆成兩塊 Arduino（圖01 的 Arduino 1、Arduino 2）
兩塊都燒同一支程式，只改最上面的開關，`BOARD_ID` 取不同名字，兩條 USB 都接 Raspberry Pi：

| | USE_SCALE | USE_OLED | USE_WATER_LEVEL | USE_ULTRASONIC | USE_SERVO | USE_LEDS | BOARD_ID |
|---|---|---|---|---|---|---|---|
| Arduino 1（秤＋顯示） | 1 | 1 | 1 | 0 | 0 | 0 | `"uno1"` |
| Arduino 2（靠近＋逗貓棒） | 0 | 0 | 0 | 1 | 1 | 1 | `"uno2"` |

拆開時 Arduino 1 不知道寵物有沒有靠近，「沒偵測到寵物靠近」這項判斷會自動關掉（每筆都當正式紀錄），由 Pi／App 再比對 Arduino 2 的 `approach` 時間。

## 函式庫（Arduino IDE → 工具 → 管理程式庫）
- **HX711**（作者 bogde，Rob Tillaart 那套不同，請選 bogde）
- **U8g2**（作者 olikraus；用其中的 U8x8 純文字模式，記憶體用得少）
- **Servo**（Arduino 內建）
- EEPROM、Wire（內建）

開發板選 Arduino Uno（或 Arduino Nano → ATmega328P；舊版 Nano 要選 Old Bootloader）。

## 第一次使用
1. 先把 `#define DEMO 1`，不接感測器燒進去，打開序列埠監控視窗（115200、結尾 NL）應該每 3 秒看到一行 JSON。
2. 接好感測器，改回 `DEMO 0` 燒錄。**開機時碗要先放在秤上、碗內清空**（會自動歸零）。
3. 校正重量：放一個已知重量的東西（例如 100 g 砝碼或裝 100 ml 水），在序列埠輸入 `CAL 100`，係數會存進 EEPROM，下次開機不用再校正。
4. 水位：把感測器放乾的、再泡到最高刻度，看狀態裡 `water` 的原始值調整 `WATER_DRY_RAW`／`WATER_FULL_RAW`。
5. 碗裡裝水時把 `BOWL_KIND` 改成 `"water"`。

## 序列埠指令（115200，結尾換行）
| 指令 | 做什麼 |
|---|---|
| `TARE` | 目前重量歸零 |
| `CAL 100` | 放上 100 g 後校正，存進 EEPROM |
| `TEASE` | 搖逗貓棒 |
| `AUTOTEASE 0`／`1` | 關閉／開啟寵物靠近自動搖 |
| `RESET` | 今天累計歸零（Pi 每天 0 點自動送） |
| `STATUS` | 回報狀態 |

## 輸出格式（一行一段 JSON）
```
{"kind":"food","value":12,"quality":"ok","reasons":[],"board":"uno1"}
{"kind":"food","value":250,"quality":"pending","reasons":["移碗或打翻"],"board":"uno1"}
{"kind":"zone","zone":"餐碗","minutes":1,"board":"uno1"}
{"kind":"level","percent":63,"low":false,"board":"uno1"}
{"kind":"event","type":"approach","cm":18,"board":"uno1"}
{"kind":"status","uptime":60,"scale":true,"bowl":182.4,"total":12,...}
```
`food`／`water`／`zone` 和 ESP32 的格式相同，所以 Arduino 直接插電腦，也能用 PetLingo 網頁「看見變化 → 連接 ESP32」讀取（`level`、`event`、`status` 網頁會略過）。
`zone` 名稱 `餐碗` 要和 App「設定 → 區域」一樣。

## 編譯檢查
已用 arduino-cli（arduino:avr 1.8.6；HX711 0.7.5、U8g2 2.37.1、Servo 1.3.0）對 Uno 與 Nano 編譯通過，含單板與兩種拆板設定、DEMO 0／1：
單板約用 20 KB Flash（63%）、1.1 KB RAM（53%）。**尚未接實體硬體測試**，腳位與校正值請依實際接線調整。

## 擴充板版：`PetLingo_Uno_Shield/`（目前的原型）
一塊 Uno 加擴充板，只有秤、RGB 燈和 OLED，**沒有超音波、伺服馬達和水位**。用 USB 接 Raspberry Pi，JSON 格式同上，另外多一種 `{"kind":"bowl","value":85}`（碗裡剩多少）。

| 元件 | 接法 |
|---|---|
| RGB 燈 | 綠 D2、紅 D3、藍 D4 |
| HX711 | DT D8、SCK D9 |
| OLED SSD1306 | 擴充板的 IIO 接頭（位址 0x3C） |

- RGB：綠＝正常、藍＝正在吃（重量在變）、紅＝秤沒反應、碗被拿起，或一分鐘沒收到 Pi 的訊息。
- OLED：碗裡剩多少、今天吃多少、鏡頭位址。
- 指令：`TARE`、`CAL <克數>`、`RESET`、`STATUS`、`C <紅> <綠> <藍>`、`CAM <位址|none>`（Pi 自動送）。
- 沒有超音波，所以不會標「沒偵測到寵物靠近」；移碗和一次少太多仍會標成待確認。

## 鏡頭：`amb82_camera/`（Realtek AMB82-MINI）
1. 把 `wifi_secret.example.h` 複製成 `wifi_secret.h`，填入 Wi-Fi 名稱和密碼。`wifi_secret.h` 不會進 git。
2. 一定要接外接天線。開發板套件用 Realtek AmebaPro2。
3. 上傳：按住 UART DOWNLOAD，按一下 RESET，放開 UART DOWNLOAD；上傳完再按一下 RESET。

網址：`/stream` 即時影像、`/photo.jpg` 一張照片、`/status` 狀態。藍燈亮＝已連上 Wi-Fi。
換地方時，鏡頭離線後可以用藍牙寫入新的 Wi-Fi，不用重新上傳。這一步目前沒有配對或加密，請只在自己的場地使用。