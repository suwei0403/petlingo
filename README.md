# 毛語蒟蒻 PetLingo

**AIoT 寵物健康軌跡與行為風險提示系統**（原型 App，依初審作品說明書 TWEIC26004 製作）

PetLingo 用居家感測（體重、食物、飲水、位置停留）和鏡頭觀察，為每隻貓狗建立自己的健康基準，只在「和自己平常不一樣」時提醒飼主。遇到需要看醫生的情況，它會把一分鐘摘要整理好交給獸醫。

- 線上版：https://suwei0403.github.io/petlingo/（任何裝置的瀏覽器都能開；設定好 Firebase 後可用 Google／Email 帳號登入、自動雲端同步，或用訪客模式）
- 本機版：可接 ESP32 感測器、可用 Claude 做 AI 說明、可跑骨架點偵測

> 提醒程度一律由規則決定（個體基準＋多訊號），AI 只負責把說明寫得好懂，不做診斷。

## 功能總覽

| 功能 | 頁面 | 說明 |
|---|---|---|
| 個體基準與今日總覽 | 今日總覽 | 前 21 天用中位數＋MAD 建立基準（至少 7 天）。只有一項偏離記為「已記錄」；兩項為「多留意」；三項以上且持續、或貓幾乎沒吃／體重掉 5%，建議諮詢獸醫 |
| 多訊號感測與待確認機制 | 看見變化 | 體重、食物、飲水、各區停留、活動分鐘。四腳未站穩、移碗、灑出、多寵共食等情況會標為「待確認」，不進分析。含生活熱區圖（今天 vs 平常）與 30 天趨勢圖 |
| ESP32 感測＋手動輸入 | 看見變化 | Web Serial 讀取 ESP32 的 JSON 資料，也能手動輸入 |
| 鏡頭觀察 | 鏡頭觀察 | 用手機或電腦鏡頭計算動靜與在場，每分鐘結算到當天的活動與停留分鐘 |
| 多鏡頭合併 | 鏡頭觀察、看見變化 | 每支手機／筆電拍一個區域，各節點每天記 1440 位元的分鐘資料，用 QR Code／連結（`#merge=`）或 .json 檔匯入主要裝置後做聯集：同一分鐘被兩支鏡頭拍到只算一次、重複匯入不會重複計算。不經伺服器 |
| 瀏覽器內骨架點偵測 | 鏡頭觀察 | YOLOX-nano 找貓狗，RTMPose 估關鍵點，判斷低頭、進食姿勢與徘徊。影像不離開瀏覽器 |
| AI 看連拍（VLM） | 鏡頭觀察 | 連拍 4 張（間隔 2 秒）連同骨架點數據送 Claude，回傳看得到的事實、動作與訊號，需電腦版或網頁版的中繼伺服器與金鑰 |
| 毛語解碼（FGS 與狗壓力訊號） | 毛語解碼 | 貓 FGS 五項（0～2 分，切點 4／10），狗壓力訊號，並排除情境（例如剛吃完的舔嘴） |
| RAG 行為學知識庫與引用 | 毛語解碼、知識庫 | 內建 17 段，加上上傳的 PDF／Word／txt。BM25 檢索後，AI 只能根據檢索到的段落說明，每點標引用編號 |
| 外出提醒 | 外出提醒 | Open-Meteo 即時天氣與 AQI（免金鑰）。依短吻、高齡、厚毛、心臟或呼吸道問題、過重調整門檻，給出適合／注意／不建議 |
| 健康護照 | 健康護照 | 疫苗、用藥、檢查、回診、排便、照片與到期提醒。可選類別產生一次性／限時 QR Code 給獸醫（唯讀、可附照片、可撤銷） |
| 獸醫一分鐘摘要 | 獸醫摘要 | 近 7／14 天與平常差異最大的 3 項、每日數據、異常時間、觀察、用藥與外出紀錄。附期間內照片。可列印或存 PDF，並產生一次性／限時 QR Code 分享 |
| 登入與雲端同步 | 登入畫面、設定 | 開啟時先選 Google 登入、Email（Gmail）登入或訪客模式。登入後每筆資料自動雙向同步（Firestore），別台裝置的改動即時出現；離線時先存本機，連線後補傳；多支鏡頭的同一天紀錄會合併。只有本人能讀寫 |
| 響應式版面 | 全站 | 電腦版為側邊欄，手機為底部分頁列（常用 4 項，其餘放「更多」） |

## 運算分工

| 層級 | 負責 | 位置 |
|---|---|---|
| 邊緣感測 | 秤重、ToF 測距、穩定判斷、吃掉量計算 | ESP32（XIAO ESP32-S3），或 Pi |
| 輕量推論 | 骨架點偵測、動靜判斷、停留計時、BM25 檢索、規則引擎 | 瀏覽器（onnxruntime-web 的 wasm） |
| 重度推論 | 影像說明（VLM）、毛語解碼的文字說明 | 雲端 Claude（經本機伺服器或 Cloudflare Worker） |

資料存在使用者自己的瀏覽器（localStorage、IndexedDB）；登入帳號後自動同步到該帳號的 Firestore，訪客模式不上傳。影像與骨架點資料不上傳，只有在按下 AI 功能時才會送出必要內容。

## 專案結構

```
src/
  analysis.ts      基準與多訊號判斷
  store.ts         資料存取（localStorage）
  serial.ts        ESP32 USB（Web Serial）
  pi.ts            Raspberry Pi 連線（讀 Pi 的 HTTP API）
  camera.ts        鏡頭動靜與在場
  merge.ts         多鏡頭分鐘資料合併
  share.ts         加密分享（AES-GCM＋Worker KV）
  pose.ts          骨架點偵測（YOLOX-nano＋RTMPose）
  decode.ts        毛語解碼（FGS、狗壓力訊號）
  kb.ts            內建 17 段行為學知識
  docs.ts          上傳文件切段與 BM25 檢索
  outing.ts        外出提醒（Open-Meteo）
  vet.ts           獸醫摘要與分享連結
  ai.ts            前端呼叫 AI 的介面
  cloud.ts         登入（Google／Email／訪客）與雲端同步（Firebase，用到才載入）
  pages/           各頁面
server/
  core.ts          Prompt 與輸出把關（本機與 Worker 共用）
  aiApi.ts         本機 Vite 中介層，呼叫 Claude
worker/
  src/index.ts     Cloudflare Worker 中繼伺服器
esp32/PetLingo_Scale/   ESP32 韌體 v2（設定在 config.h）
arduino/PetLingo_Uno/                    Arduino Uno／Nano 原型程式
raspberrypi/petlingo_bridge.py           Pi 收集轉發程式（install.sh 一鍵安裝）
public/models/     兩個 ONNX 模型
src/firebaseConfig.ts   Firebase 網頁設定（Google 登入用，從主控台貼過來）
firestore.rules    雲端備份的安全規則（只有本人能讀寫）
```

## 在本機執行

### 需要
- Node.js 20 以上
- 電腦版 Chrome 或 Edge（ESP32 USB 功能只支援這兩者）

### Windows（最簡單）
1. 雙擊 `開啟程式-Windows.bat`（第一次會自動安裝套件）。
2. 瀏覽器會開啟 http://localhost:5191/。
3. 首頁按「載入示範資料（貓＋狗）」即可展示。示範資料的日期會跟著今天自動調整。

### macOS／Linux／手動
```bash
npm install
npm run dev          # 開發模式，http://localhost:5191/
npm run build        # 型別檢查＋編譯到 dist/
npm run preview      # 預覽編譯後的版本，同樣使用 5191 埠
```

### 啟用 Claude（選用）
沒有金鑰也能用，毛語解碼會使用規則版。要啟用 AI：

1. 在專案根目錄建立 `.env`，內容參考 `.env.example`：
   ```
   ANTHROPIC_API_KEY=你的金鑰
   ```
2. 重新啟動 `npm run dev`（或雙擊開啟程式）。

`.env` 已列在 `.gitignore`，不要提交到 GitHub。模型為 `claude-opus-5-5`，輸出為結構化格式。伺服器會檢查「引用編號都在提供的段落內」與「沒有診斷字眼」，不合格就退回規則版。

## 網頁版的 Claude（Cloudflare Worker）

GitHub Pages 只能放靜態網頁，金鑰不能放進網頁，所以另外用 Cloudflare Worker（`worker/`）當中繼：

- `ANTHROPIC_API_KEY` 與 `ACCESS_CODE`（AI 通行碼）存在 Cloudflare 的加密設定中，不在程式碼裡。
- 只接受 `worker/wrangler.toml` 的 `ALLOWED_ORIGINS` 列出的網址。
- 每個 IP 每分鐘最多 30 次。
- 第一次設定、換金鑰或換通行碼：雙擊 `設定AI中繼伺服器-Windows.bat`。
- 使用者在網頁版「設定」頁輸入通行碼（只存在該裝置），就能使用 AI 解碼與 AI 看圖。

費用依 Claude API 用量計算，建議在 Claude Console 設定每月用量上限。

### 更新線上網頁
改完程式後雙擊 `更新網頁-Windows.bat`，會編譯並把 `dist` 推到 `gh-pages` 分支。macOS／Linux 可執行 `sh deploy-pages.sh`。

## 登入與雲端同步（Firebase）

網站仍放 GitHub Pages，Firebase 只負責登入（Authentication）和存資料（Firestore）。未提供 Firebase Web 設定時不顯示登入畫面，其他功能照常。

### 第一次設定（在 https://console.firebase.google.com ，只做一次）
1. 建立專案（Google Analytics 可以關掉）→ 首頁按「</>」新增**網頁應用程式**（不用勾 Firebase Hosting）。
2. 將 Web app 的 apiKey、authDomain、projectId、appId 填入本機 `.env`（參考 `.env.example`），建置時由 `VITE_FIREBASE_*` 提供。Web 設定會出現在前端；不要提交 `.env` 或服務帳戶私鑰，資料權限由 Firestore 規則保護。
3. **Authentication** →「開始使用」→「登入方式」→ 啟用 **Google**（填支援電子郵件）和 **電子郵件/密碼**。
4. **Authentication** →「設定」→「已授權網域」→ 新增 `suwei0403.github.io`（`localhost` 預設就有）。
5. Firestore Database：若已存在資料庫，保留原資料與既有規則。先比對並合併線上規則與本專案的 `firestore.rules`，測試後再確認發布；不要直接覆蓋不相同的規則。
6. 雙擊 `更新網頁-Windows.bat` 更新網頁。

### 登入畫面
- 沒登入、也沒選訪客模式時，打開網頁會先看到登入畫面：**用 Google 帳號登入**、**用 Email（Gmail）登入**（註冊、登入、忘記密碼）、**先用訪客模式看看**。
- 訪客模式的資料只在這台裝置；之後到「設定」→「帳號與雲端同步」按登入，現有資料會一起上傳到帳號。
- 獸醫打開分享連結（`#s=`、`#share=`）不需要登入。用區網 IP 開（樹莓派、本機版的手機掃碼）時不會出現登入。

### 同步怎麼運作
- 每筆資料（毛孩、量測、每日紀錄、觀察、健康紀錄、外出、區域與設定）是 `users/{uid}/items/{種類~id}` 一份文件。改資料約 1.5 秒後只上傳有變的那幾筆；刪除會寫成「墓碑」讓其他裝置也刪掉。
- 別台裝置的改動用 Firestore 即時監聽，幾秒內出現。兩台同時改同一筆時以最後上傳的為準；但同一天的鏡頭紀錄會把各鏡頭的分鐘做聯集，不會互相蓋掉。
- 離線時照常使用，改動先存本機（重新整理也不會丟），連上網路自動補傳。
- 「選哪隻毛孩」、AI 通行碼、鏡頭節點名稱是每台裝置自己的，不同步。
- 登出時可以選擇清除這台裝置上的資料（共用裝置用）。換另一個帳號登入時，若裝置上還有前一個帳號的資料，會先詢問。
- 一筆資料上限 1 MiB（照片很多的單筆紀錄可能超過，會在設定頁提示）。免費方案（Spark）每天 2 萬次寫入、5 萬次讀取，一般使用夠用。
- 本機測試：在一個終端執行 `npx firebase-tools emulators:start --only auth,firestore --project demo-petlingo --config firebase.test.json`（需要 Java 25）。
- 另一終端執行 `VITE_FIREBASE_API_KEY=demo VITE_FIREBASE_AUTH_DOMAIN=demo-petlingo.firebaseapp.com VITE_FIREBASE_PROJECT_ID=demo-petlingo VITE_FIREBASE_APP_ID=demo VITE_FIREBASE_EMULATOR=1 npm run dev -- --host localhost`，由 localhost 開啟；使用測試帳號與假資料，不連接正式 Firebase。
- 規則測試：安裝依賴並使用 Java 25 後執行 `npm run test:rules`，只在 `demo-petlingo` 本機模擬器驗證，不會修改線上資料或發布規則。


## 分享給獸醫（健康護照、獸醫摘要）
兩種方式，在「健康護照」和「獸醫摘要」頁都有：
- **🔒 安全分享**（建議）：資料在飼主裝置用 AES-GCM 加密，只把密文暫存到中繼伺服器（Cloudflare KV）；解密金鑰只在 QR Code 的 `#` 後面，瀏覽器不會送給伺服器，所以伺服器看不到內容。可選「一次性」（獸醫開一次後伺服器就刪掉）、1 小時／24 小時／3 天到期、可附照片、飼主可隨時「撤銷」並看到「已被開啟」。獸醫打開後網址裡的金鑰會被清掉。
- **🔗 離線限時連結**：資料壓縮在網址裡，不經過伺服器；只能等到期，不能撤銷，也放不下照片（會註明省略了幾張）。中繼伺服器沒設定、沒通行碼或沒網路時自動改用這種。
- 開啟安全分享（一次就好）：`cd worker && npx wrangler kv namespace create SHARES`，把印出的 id 填進 `wrangler.toml` 最下面被註解的 `[[kv_namespaces]]`（取消註解），再 `npx wrangler deploy`。產生分享需要「AI 通行碼」，防止陌生人塞資料；獸醫讀取不需要。

## ESP32 感測器（韌體 v2）

韌體在 `esp32/PetLingo_Scale/`，所有要改的設定（模式、腳位、校正係數、空碗重量、寵物名單、判斷門檻）都在 `config.h`。完整的材料、接線、擺放、校正與判斷規則見 [`esp32/README.md`](esp32/README.md)。

### 硬體與接線（XIAO ESP32-S3，全部接 3.3 V）
| 用途 | DT／SDA | SCK／SCL |
|---|---|---|
| 體重台 HX711 | D0（GPIO1） | D1（GPIO2） |
| 食物碗秤 HX711 | D2（GPIO3） | D3（GPIO4） |
| 水碗秤 HX711 | D8（GPIO7） | D9（GPIO8） |
| VL53L0X（I2C） | D4（GPIO5） | D5（GPIO6） |

### 燒錄
1. Arduino IDE 安裝 ESP32 開發板套件，選擇 **XIAO_ESP32S3**，工具 → **USB CDC On Boot → Enabled**。
2. 程式庫管理員安裝 **HX711**（bogde）與 **VL53L0X**（Pololu）。
3. 模式：`MODE_AUTO`（預設，有接的感測器實測、全沒接就送模擬資料）、`MODE_REAL`、`MODE_DEMO`。

### 連接網頁
用 USB 連接 ESP32，開啟「看見變化」頁，按「連接 ESP32」選擇序列埠（鮑率 115200，只支援電腦版 Chrome／Edge）。網頁會顯示裝置模式與各感測器狀態。

### 自動判斷「待確認」
韌體會自己判斷未站穩、不在秤上範圍、移碗、灑出、多寵共食、認不出是哪隻，並靠體重分辨寵物（帶 `"pet"`）。網頁收到這些旗標後自動列為「待確認」，不進分析。

### 資料格式（每行一筆 JSON，協定 v2）
```json
{"kind":"weight","value":4.21,"quality":"ok","reasons":[],"flags":[],"pet":"名字"}
{"kind":"food","value":12,"flags":["spill"]}
{"kind":"water","value":45}
{"kind":"hello", ...}  {"kind":"refill", ...}  {"kind":"error", ...}
{"kind":"zone","zone":"床底","minutes":1}
{"kind":"activity","minutes":1}
```
- `zone` 的區域名稱必須和「設定」頁的區域一模一樣。非 JSON 的行會被略過。
- 完整協定說明在 `src/serial.ts` 開頭。

## Arduino＋Raspberry Pi 硬體原型
- `arduino/PetLingo_Uno/`：Arduino Uno／Nano 程式（碗下荷重元＋HX711、超音波、伺服馬達逗貓棒、水位感測器、OLED、LED）。接線表、函式庫、校正步驟見 [`arduino/README.md`](arduino/README.md)。`food`／`water`／`zone` 的格式和 ESP32 相同，也能直接插電腦用網頁讀；網頁不認得的 `level`／`event`／`status` 會略過。
- `raspberrypi/petlingo_bridge.py`：Pi 只負責收集 Arduino 資料（存成每日 JSONL）並轉發（區域網路 HTTP API、可選 POST 到伺服器），不跑模型。一鍵安裝 `sh raspberrypi/install.sh` 後，手機開 `http://<Pi 的 IP>:8080/` 就是 App，「看見變化」頁的 🍓 Raspberry Pi 連線會自動讀 Pi 的資料。說明見 [`raspberrypi/README.md`](raspberrypi/README.md)。

## 行為學知識庫（RAG）
- 在「知識庫」頁上傳 PDF（需可選取文字）、Word（.docx）或 .txt。系統切段後存在瀏覽器的 IndexedDB。
- 毛語解碼時，BM25 會找出最相關的 3 段，和內建段落一起交給 AI 或規則版引用。引用格式如 `D1-3`（第 1 份文件第 3 段）。
- 這是檢索，不是訓練模型。刪除文件後就不會再被引用。

## 已知限制
- USB 連線與韌體 v2 已用模擬序列埠和電腦端模擬測過、可編譯，尚未接真的 ESP32 實測，判斷門檻需實機微調。攝影機節點的停留時間需 ESP32 自己算好再送。
- 資料存在瀏覽器 localStorage，照片多時可能塞滿儲存空間。兩台裝置同時改「同一筆」資料時以最後上傳的為準（鏡頭分鐘除外，會合併）。Google 登入在部分手機瀏覽器擋彈出視窗時會改成整頁跳轉，Safari 若仍失敗可改用 Email 登入。
- 一次性與撤銷靠 Cloudflare KV：KV 在全球節點有約 60 秒的快取，兩個不同地區的人在同一分鐘內打開，理論上兩個都可能讀到；要百分之百保證需改用 Durable Objects。離線限時連結發出後收不回來。本機版（localhost）產生的 QR 是區網網址，手機需和電腦在同一個網路。
- 骨架點模型 RTMPose 使用的 AP-10K 資料集**限非商業用途**。正式商用前需更換模型或重新訓練。
- 知識庫中標示「PetLingo 團隊整理」的段落不是單一文獻。正式比賽前建議請老師或獸醫確認內容。

## 授權與第三方資源
- YOLOX-nano：Apache-2.0（Megvii）
- RTMPose-m：Apache-2.0（OpenMMLab），AP-10K 資料集為非商業用途
- onnxruntime-web：MIT
- Open-Meteo 天氣與空氣品質 API：免金鑰，依其使用條款
