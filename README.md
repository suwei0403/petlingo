# 毛語蒟蒻 PetLingo｜AIoT 寵物健康軌跡與行為風險提示系統（原型 App）

依初審作品說明書（TWEIC26004）做出的可操作原型。

## 怎麼開
- 雙擊 `開啟程式-Windows.bat`（第一次會自動安裝套件，需要 Node.js），瀏覽器會打開 http://localhost:5191/
- 首頁按「載入示範資料（貓＋狗）」即可展示。示範資料日期會跟著今天自動調整。

## 對應說明書的功能
| 說明書 | App 頁面 | 做了什麼 |
|---|---|---|
| (一) 看見變化：AIoT 三區感測＋生活熱區圖 | 看見變化 | 主機量測模擬（體重／食物／飲水）；四腳站穩才正式紀錄，未站穩、移碗、灑出、多寵共食 →「待確認」，不進分析；熱區圖（今天 vs 平常）；30 天趨勢圖＋個體基準帶 |
| Personal Baseline＋多訊號 | 今日總覽 | 前 21 天中位數＋MAD 當基準（至少 7 天）；只有一項偏離 →「已記錄」不提醒；兩項 →「多留意」；三項以上且持續、或貓幾乎沒吃／體重掉 5% →「建議諮詢獸醫」 |
| (二) 毛語解碼：動物行為學＋RAG | 毛語解碼 | 貓 FGS 五項（0～2 分，切點 4/10）、狗壓力訊號、情境排除（剛吃完的舔嘴不算）；本機知識庫 17 段（`src/kb.ts`）檢索後才說明，每點標引用 |
| (三) 外出提醒＋多寵健康護照 | 外出提醒／健康護照 | Open-Meteo 即時天氣與 AQI（免金鑰）→ 適合／注意／不建議；短吻、高齡、厚毛、心臟／呼吸道、過重各降 2°C 門檻；護照含疫苗、用藥、檢查、回診、排便、照片、到期提醒 |
| (四) 專業接手：獸醫端一分鐘摘要 | 獸醫摘要 | 近 7／14 天「和平常差異最大的 3 項」、每日數據、異常時間、觀察、用藥、外出；可列印／存 PDF；限時分享連結＋QR Code |

## AI（Claude）
- 在這個資料夾建 `.env`，寫 `ANTHROPIC_API_KEY=你的金鑰`，重新啟動。沒有金鑰也能用（規則版）。
- `server/aiApi.ts`：模型 `claude-opus-5-5`，結構化輸出，已開啟 server-side fallback。AI 只能用前端檢索到的段落；伺服器檢查「引用編號都在提供的段落裡」和「沒有診斷字眼」，不合格就退回規則版。
- 提醒程度一律由規則決定，AI 只負責把說明寫得好懂。

## 行為學文件知識庫（RAG）
- 「知識庫」頁上傳 PDF（需可選取文字）／Word（.docx）／.txt，系統切段後存在瀏覽器 IndexedDB（`src/docs.ts`）。
- 毛語解碼時用 BM25（中文兩字一組、英文單字＋中英同義詞表 `SYNONYMS`）找出最相關 3 段，和內建 17 段一起交給 AI／規則版引用，引用編號如 `D1-3`（第 1 份文件第 3 段）。
- 這是檢索，不是訓練模型；刪掉文件就不會再被引用。

## 鏡頭觀察
- 「鏡頭觀察」頁用手機／筆電鏡頭（`src/camera.ts`）：畫面前後差異＝動靜、和「背景照」差異＝在場；每分鐘結算，寫入今天的活動分鐘與該區停留分鐘。切到其他頁仍持續記錄。
- 拍快照 →（電腦版＋金鑰）Claude 只整理照片中看得到的姿勢、從清單挑訊號、貓臉清楚時給 FGS 初評 → 帶到毛語解碼由飼主確認。網頁版沒有 AI，改為帶照片自己評分。

## 骨架點偵測（src/pose.ts）
- 「鏡頭觀察」頁按「開啟骨架點」：瀏覽器內用 onnxruntime-web（wasm）跑兩個公開模型，影像不上傳：
  - `public/models/yolox_nano.onnx`：YOLOX-nano（COCO，Apache-2.0，Megvii）找出貓（類別 15）或狗（16）。
  - `public/models/rtmpose-m_ap10k_256.onnx`：RTMPose-m（OpenMMLab，Apache-2.0）在 AP-10K 動物姿勢資料集訓練，17 個關鍵點。**AP-10K 資料集限非商業用途**，正式商用前要換模型或重新訓練。
  - `public/ort/`：onnxruntime-web 的 wasm 檔（版本需和 package.json 的 onnxruntime-web 一致）。
- 每秒一次：頭（鼻／眼）比肩膀低超過身體長度 15%＝低頭；畫面中心左右折返＝徘徊。
- 開始記錄時每分鐘結算到 `DayLog.pose`（看得到、低頭、進食姿勢、徘徊分鐘），那天看得到 30 分鐘以上才進「看見變化」的個體基準比對。
- 也可上傳照片分析（沒有鏡頭時可測）。第一次開啟約下載 58 MB。

## AI 看連拍（VLM）
- 「🎞️ 連拍 4 張」間隔 2 秒，連同每張的骨架點數據一起送 Claude（`server/aiApi.ts` 的 vision 任務，`images[]` 1–4 張），回傳看得到的事實、這幾秒的動作（behavior）、訊號與 FGS；仍禁止診斷字詞，結果帶到毛語解碼由飼主確認。需要電腦版＋金鑰；網頁版沒有。

## 網頁版的 Claude（Cloudflare 中繼伺服器）
GitHub Pages 只能放網頁檔，金鑰不能寫進網頁，所以另外用 Cloudflare Worker（`worker/`）當中繼：
- 金鑰（`ANTHROPIC_API_KEY`）和「AI 通行碼」（`ACCESS_CODE`）都存在 Cloudflare 的加密設定裡，不在程式碼中。
- 只接受 `worker/wrangler.toml` 的 `ALLOWED_ORIGINS` 列出的網址；要帶正確的通行碼；同一個 IP 每分鐘最多 30 次。
- Prompt 與輸出把關和本機版共用 `server/core.ts`，兩邊行為一樣。
- 第一次設定／換金鑰／換通行碼：雙擊 `設定AI中繼伺服器-Windows.bat`。
- 使用者在網頁版「設定」頁輸入通行碼（只存在那台裝置）就能用 AI 解碼和 AI 看圖。
- 費用依 Claude API 用量計費，建議在 Claude Console 設定每月用量上限。

## ESP32 USB 連線
- 「看見變化」頁 →「連接 ESP32」，用 Web Serial 讀 ESP32 每行送出的 JSON（鮑率 115200）。只支援電腦版 Chrome／Edge。
- 範例程式：`esp32/PetLingo_Scale/PetLingo_Scale.ino`（HX711＋VL53L0X）。`#define DEMO 1` 時不接感測器也會送模擬資料，可先測連線。
- 格式：`{"kind":"weight|food|water","value":數字,"quality":"ok|pending","reasons":[]}`、`{"kind":"zone","zone":"床底","minutes":1}`、`{"kind":"activity","minutes":1}`，可加 `"pet":"名字"`。

## Arduino＋Raspberry Pi 硬體原型
- `arduino/PetLingo_Uno/`：Arduino Uno／Nano 程式（碗下荷重元＋HX711、超音波、伺服馬達逗貓棒、水位感測器、OLED、LED）。接線表、函式庫、校正步驟見 `arduino/README.md`。輸出格式和 ESP32 相同，也能直接插電腦用網頁讀。
- `raspberrypi/petlingo_bridge.py`：Pi 只負責收集 Arduino 資料（存成每日 JSONL）並轉發（區域網路 HTTP API、可選 POST 到伺服器），不跑模型。說明見 `raspberrypi/README.md`。

## 已知限制（原型）
- USB 連線已用模擬序列埠測過，尚未接真的 ESP32 實測；攝影機節點的停留時間需 ESP32 自己算好再送。
- 資料只存在瀏覽器 localStorage；照片多了可能塞滿。
- 分享連結是「限時」（到期就打不開），但無法做到真正「一次性」——那需要伺服器。手機掃 QR 需和電腦在同一個網路。
- 知識庫中標「PetLingo 團隊整理」的段落不是單一文獻，正式比賽前建議請老師或獸醫確認文字。

## 網頁版（GitHub Pages）
- 網址：https://suwei0403.github.io/petlingo/ （任何裝置的瀏覽器都能開；毛語解碼為規則版）
- 更新網頁：改完程式後雙擊 `更新網頁-Windows.bat`（會自動編譯並上傳）。
