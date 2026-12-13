// 毛語蒟蒻 PetLingo｜主機設定檔（所有要依自己的家改的設定都在這裡）
// 改完存檔，再重新上傳到 XIAO ESP32-S3 即可。PetLingo_Scale.ino 本身通常不用改。
#pragma once

// =====================================================================
// 1) 執行模式
// =====================================================================
//   MODE_AUTO：開機時逐一偵測感測器。有回應的照常量測，沒回應的停用並送出
//              {"kind":"error",...}；一個感測器都沒有時，自動改送模擬資料（方便先測網頁）。
//   MODE_REAL：一樣偵測感測器，但永遠不送模擬資料（正式使用時建議）。
//   MODE_DEMO：完全不碰感測器，只送模擬資料（含待確認、加料等情況）。
#define MODE_REAL 1
#define MODE_DEMO 2
#define MODE_AUTO 3

#define PETLINGO_MODE MODE_AUTO

// 各感測器開關：沒裝的設成 0，開機就不會去偵測，也不會回報錯誤。
#define USE_WEIGHT_SCALE 1   // 體重台（放在碗前面，毛孩吃喝時四腳站上去）
#define USE_FOOD_SCALE   1   // 食物碗秤
#define USE_WATER_SCALE  1   // 水碗秤
#define USE_TOF          1   // VL53L0X 距離感測器（確認毛孩真的站在體重台上）

// =====================================================================
// 2) 接線腳位（XIAO ESP32-S3 的 GPIO 編號；括號是板子上印的腳位名稱）
//    XIAO 對照：D0=GPIO1 D1=GPIO2 D2=GPIO3 D3=GPIO4 D4=GPIO5 D5=GPIO6
//               D6=GPIO43 D7=GPIO44 D8=GPIO7 D9=GPIO8 D10=GPIO9
//    每顆 HX711 都要有自己的 SCK，不要共用。
// =====================================================================
#define PIN_WEIGHT_DT   1   // 體重台 HX711 DT  （D0）
#define PIN_WEIGHT_SCK  2   // 體重台 HX711 SCK （D1）
#define PIN_FOOD_DT     3   // 食物秤 HX711 DT  （D2）
#define PIN_FOOD_SCK    4   // 食物秤 HX711 SCK （D3）
#define PIN_I2C_SDA     5   // VL53L0X SDA      （D4）
#define PIN_I2C_SCL     6   // VL53L0X SCL      （D5）
#define PIN_WATER_DT    7   // 水碗秤 HX711 DT  （D8）
#define PIN_WATER_SCK   8   // 水碗秤 HX711 SCK （D9）
// D6/D7（GPIO43/44）是 UART 腳，D10（GPIO9）目前空著，可留給以後擴充。

// =====================================================================
// 3) 校正係數（HX711 原始讀數 ÷ 係數 = 重量）
//    做法：序列埠輸入 tare 歸零 → 放上已知重量的東西 → 輸入 cal w 5000（體重台放 5 kg 時）
//          或 cal f 500 / cal d 500（碗秤放 500 g 時），把印出的新係數抄回這裡。
//    體重台的單位是 kg，碗秤的單位是 g。係數是負的也正常（代表荷重元接反方向）。
// =====================================================================
#define CAL_WEIGHT  21500.0f   // 體重台：讀數 ÷ 係數 = kg
#define CAL_FOOD    420.0f     // 食物秤：讀數 ÷ 係數 = g
#define CAL_WATER   420.0f     // 水碗秤：讀數 ÷ 係數 = g（1 g 水 = 1 ml）

// =====================================================================
// 4) 空碗重量（g）
//    建議：開機／輸入 tare 時把兩個碗都「拿起來」，讓碗秤歸零在空秤盤；
//          再把空碗放上去看讀數（或用廚房秤量），填在這裡。
//    這個數字用來判斷「碗被拿起來」：讀數掉到空碗重量一半以下 = 移碗。
//    如果你習慣放著空碗歸零，這裡填 0（程式會改用「低於 -10 g」來判斷移碗）。
// =====================================================================
#define EMPTY_FOOD_BOWL_G   150.0f
#define EMPTY_WATER_BOWL_G  250.0f

// =====================================================================
// 5) 寵物名單：名字要和 PetLingo 網頁裡的寵物名字「一字不差」，後面是平常體重（kg）。
//    主機靠體重分辨是哪一隻。只有一隻就留一行（紀錄一律算牠的）。
//    不想分辨：只留一行 { "", 0 }（名字空白會被忽略，紀錄不帶 pet）。最多 8 隻。
// =====================================================================
struct PetProfile { const char *name; float kg; };
static const PetProfile PETS[] = {
  { "蒟蒻", 4.2f },
  { "麻糬", 11.5f },
};

// =====================================================================
// 6) 判斷門檻（一般不用動；誤判太多時再微調）
// =====================================================================
// ---- 體重台 ----
#define MIN_PET_KG          0.8f    // 超過這個重量才算有毛孩站上來
#define STABLE_WINDOW_MS    2000    // 判斷「站穩」看最近幾毫秒
#define STABLE_KG_P2P       0.06f   // 這段時間內最大－最小 < 這個值（kg）= 四腳站穩
#define VISIT_END_MS        1500    // 重量消失多久算「離開了」
#define MIN_VISIT_MS        1500    // 站上來不到這麼久（路過）就不記錄
#define RECORD_AFTER_STABLE_MS 8000 // 站穩超過這麼久就先記錄（不等離開），每次只記一筆
#define PET_MATCH_TOL       0.15f   // 體重差在 ±15% 內就認定是那隻
#define TOF_MIN_MM          30      // ToF 量到這個範圍內 = 毛孩在體重台上
#define TOF_MAX_MM          300
#define TOF_MIN_IN_RANGE    0.5f    // 有重量時，ToF 至少要有一半時間在範圍內，否則標「不在秤上範圍」
// 體重台長時間沒人時，慢慢把零點拉回來（補償溫度漂移）
#define AUTOZERO_AFTER_MS   60000   // 空台且穩定多久後才開始修正
#define AUTOZERO_PERIOD_MS  10000   // 每隔多久修正一次
#define AUTOZERO_MAX_KG     0.30f   // 偏移超過這個就不自動修（可能真的有東西在上面）
#define AUTOZERO_STEP_KG    0.01f   // 每次最多修正多少 kg

// ---- 碗秤（食物、水共用一套邏輯）----
#define BOWL_STABLE_WINDOW_MS 2000  // 判斷碗「靜止」看最近幾毫秒
#define BOWL_STABLE_G       2.0f    // 這段時間內最大－最小 < 這個值（g）= 靜止
#define BOWL_NOISE_G        3.0f    // 碗重和基準差超過這個值就開始一次「吃喝事件」
#define SESSION_END_S       5       // 碗靜止這麼多秒、且體重台上沒毛孩 = 這次吃喝結束
#define SESSION_MAX_S       1800    // 一次事件最長 30 分鐘（台上一直有東西時強制結束）
#define MIN_EAT_G           3.0f    // 少於這個量當作雜訊，不記錄
#define REFILL_G            20.0f   // 碗重增加超過這個值 = 主人加料，送 refill
#define MAX_MEAL_G          300.0f  // 一次吃超過這麼多 g 不合理 → 標「移碗」
#define MAX_DRINK_ML        500.0f  // 一次喝超過這麼多 ml 不合理 → 標「移碗」
#define BOWL_BUMP_G         40.0f   // 台上沒毛孩時，碗晃動超過這個值（最大－最小）→ 標「移碗」
#define FOOD_SPILL_STEP_G   20.0f   // 食物 1 秒多內突然掉這麼多 → 標「灑出」（正常是慢慢吃掉）
#define WATER_SPILL_STEP_G  40.0f   // 水 1 秒多內突然掉這麼多 → 標「灑出」
#define SPILL_STEP_MS       1500    // 「突然」的定義：兩次靜止之間不超過這麼久
#define FOOD_MAX_RATE_GPS   2.0f    // 平均每秒吃超過這麼多 g → 標「灑出」
#define WATER_MAX_RATE_GPS  5.0f    // 平均每秒喝超過這麼多 ml → 標「灑出」

// ---- 其他 ----
#define SAMPLE_INTERVAL_MS  100     // 每顆秤 10 次／秒取樣
#define SENSOR_TIMEOUT_MS   3000    // 秤超過這麼久沒資料 → 回報錯誤
#define HELLO_INTERVAL_MS   600000  // 每 10 分鐘送一次 hello（裝置狀態）
#define DEMO_INTERVAL_MS    3000    // 模擬模式每幾毫秒送一筆
