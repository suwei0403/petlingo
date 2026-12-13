// 毛語蒟蒻 PetLingo｜主機韌體 v2（XIAO ESP32-S3 Sense）
// 透過 USB 序列埠（115200）每行送一段 JSON 給 PetLingo 網頁的「看見變化 → ESP32 USB 連線」。
// 協定：每行一個 JSON（weight / food / water / hello / refill / error / zone），其他文字行網頁會略過。
//
// 需要的函式庫（Arduino IDE → 程式庫管理員）：
//   HX711（作者 bogde）、VL53L0X（作者 Pololu）
// 開發板：XIAO_ESP32S3；工具 → USB CDC On Boot 設為 Enabled（才會從 USB 送出序列資料）
//
// 所有設定（模式、腳位、校正係數、空碗重、寵物名單、門檻）都在 config.h。
// 預設 MODE_AUTO：有接的感測器照常量測，一個都沒接就送模擬資料，可以先測試網頁連線。
//
// 序列埠指令（在序列埠監控視窗輸入，結尾換行）：
//   info              重送 hello（裝置狀態）
//   tare              全部秤歸零並存起來（體重台要淨空、兩個碗先拿起來）
//   tare w|f|d        只歸零體重台(w)／食物秤(f)／水碗秤(d)
//   raw               印出原始讀數（校正用）
//   cal w|f|d <克數>  放上已知重量後輸入，算出新的校正係數（暫時套用，請抄回 config.h）
//
// 「四腳站穩才正式紀錄；未站穩、移碗、灑出或多寵共食標示『待確認』」：
//   每筆紀錄若有任何疑點，就帶 "quality":"pending" 和 "flags"／"reasons"，由主人在網頁確認。

#include "config.h"
#include <Wire.h>
#include <HX711.h>
#include <VL53L0X.h>
#include <Preferences.h>

#define FW_VERSION "2.0"
#define RING_N 40          // 每顆秤保留最近 40 筆（10 次／秒 = 4 秒）
#define MED_N 120          // 體重台：每次造訪最多存 120 筆（2 次／秒）算中位數

// ---- 待確認旗標（位元）----
#define F_UNSTABLE    0x01
#define F_OUT_RANGE   0x02
#define F_BOWL_MOVED  0x04
#define F_SPILL       0x08
#define F_MULTI_PET   0x10
#define F_UNKNOWN_PET 0x20

// 旗標代碼與中文原因（和網頁對照表相同，舊版網頁看 reasons 也懂）
const char *const FLAG_CODE[6]   = { "unstable", "out_of_range", "bowl_moved", "spill", "multi_pet", "unknown_pet" };
const char *const FLAG_REASON[6] = { "未站穩", "不在秤上範圍", "移碗", "灑出", "多寵共食", "認不出是哪隻" };

// =====================================================================
// 一顆 HX711 秤
// =====================================================================
struct Scale {
  const char *code;      // 協定裡的名字：weight / food / water
  char key;              // 指令代號：w / f / d
  const char *label;     // 中文名稱
  bool isKg;             // 體重台用 kg，碗秤用 g
  int dt, sck;
  bool enabled, present, stale, stuckReported, satReported;
  bool zeroIsEmpty;      // 零點是「空秤盤」（tare 存過）；開機臨時歸零時不確定碗在不在上面
  float cal;             // 校正係數
  long offset;           // 零點（原始讀數）
  float zeroCorr;        // 體重台自動歸零的微調量（單位同讀數）
  HX711 hx;
  float val[RING_N];
  unsigned long t[RING_N];
  int head, count;
  long lastRaw;
  int sameCount;
  unsigned long lastSampleMs, lastReadyMs;
  bool fresh;            // 這一圈 loop 有新讀數
  float last;            // 最新讀數
};

// 一個碗（食物、水共用）
struct Bowl {
  Scale *sc;
  const char *kind;      // food / water
  float emptyG, maxDelta, spillStep, maxRate;
  bool baseValid;
  float baseline;        // 靜止時的碗重基準
  unsigned long lastTrackMs;
  bool inSession;
  unsigned long sStart, stableSince, plateauEndMs;
  bool wasStable;
  float lastPlateau, minG;
  bool moved, spillSeen, petAny, tofAny, pairSeen;
  uint8_t petMask;
  float petKgStable, petKgSum;
  int petKgN;
};

// 體重台的一次造訪
struct Visit {
  bool active, recorded, hasStable, pairSeen;
  unsigned long start, lastPresentMs, stableSince, bestRunMs, lastMedMs;
  float bestMean;
  uint8_t petMask;
  int tofIn, tofTotal;
  float med[MED_N];
  int medN, medIdx;
};

// 簡單的 JSON 組字串工具：字串會跳脫引號和反斜線，數字不會出現 nan
class JsonLine {
 public:
  String s;
  explicit JsonLine(const char *kind) { s = "{\"kind\":\""; s += kind; s += "\""; }
  static void esc(String &out, const char *v) {
    for (const char *p = v; *p; p++) {
      char c = *p;
      if (c == '"' || c == '\\') { out += '\\'; out += c; }
      else if ((unsigned char)c < 0x20) out += ' ';
      else out += c;
    }
  }
  void key(const char *k) { s += ",\""; s += k; s += "\":"; }
  void str(const char *k, const char *v) { key(k); s += '"'; esc(s, v); s += '"'; }
  void num(const char *k, float v, int dec) { key(k); s += isfinite(v) ? String(v, dec) : String("0"); }
  void integer(const char *k, long v) { key(k); s += String(v); }
  void boolean(const char *k, bool v) { key(k); s += v ? "true" : "false"; }
  void raw(const char *k, const String &json) { key(k); s += json; }
  void send() { s += "}"; Serial.print(s); Serial.print('\n'); }
};

// =====================================================================
// 全域狀態
// =====================================================================
Scale wS, fS, dS;        // 體重台、食物秤、水碗秤
Bowl foodBowl, waterBowl;
Visit visit;
VL53L0X tof;
Preferences prefs;

bool demoMode = false;
bool tofPresent = false, tofErrReported = false;
int tofMm = -1;
unsigned long tofMs = 0, tofPollMs = 0;

// 體重台的即時狀態（給碗的邏輯參考）
bool platPresent = false;   // 台上有毛孩
bool platStable = false;    // 台上有毛孩且站穩
float platMean = 0;         // 站穩時的平均體重
unsigned long emptySince = 0, lastAutoZeroMs = 0;

unsigned long lastHelloMs = 0;
char cmdBuf[64];
int cmdLen = 0;

const int PET_SLOTS = (int)(sizeof(PETS) / sizeof(PETS[0])) > 8 ? 8 : (int)(sizeof(PETS) / sizeof(PETS[0]));

// =====================================================================
// 寵物名單與辨識
// =====================================================================
bool petValid(int i) { return i >= 0 && i < PET_SLOTS && PETS[i].name && PETS[i].name[0] && PETS[i].kg > 0; }

int numPets() {
  int n = 0;
  for (int i = 0; i < PET_SLOTS; i++) if (petValid(i)) n++;
  return n;
}

int firstPet() {
  for (int i = 0; i < PET_SLOTS; i++) if (petValid(i)) return i;
  return -1;
}

// 用體重找最像的那隻：回傳寵物編號（-1 = 認不出）。
// 如果「兩隻加起來」比任何單隻更接近，就當作兩隻同時站上來（*pair = true）。
int classifyPet(float kg, bool *pair) {
  *pair = false;
  int best = -1;
  float bestErr = 1e9;
  for (int i = 0; i < PET_SLOTS; i++) {
    if (!petValid(i)) continue;
    float e = fabsf(kg - PETS[i].kg) / PETS[i].kg;
    if (e < bestErr) { bestErr = e; best = i; }
  }
  float pairErr = 1e9;
  for (int i = 0; i < PET_SLOTS; i++) {
    if (!petValid(i)) continue;
    for (int j = i + 1; j < PET_SLOTS; j++) {
      if (!petValid(j)) continue;
      float sum = PETS[i].kg + PETS[j].kg;
      float e = fabsf(kg - sum) / sum;
      if (e < pairErr) pairErr = e;
    }
  }
  if (pairErr < bestErr && pairErr <= PET_MATCH_TOL) { *pair = true; return -1; }
  if (bestErr <= PET_MATCH_TOL) return best;
  return -1;
}

// =====================================================================
// 送出各種 JSON 行
// =====================================================================
void sendError(const char *sensor, const char *msg) {
  JsonLine j("error");
  j.str("sensor", sensor);
  j.str("message", msg);
  j.send();
}

void sendHello() {
  JsonLine j("hello");
  j.str("fw", FW_VERSION);
  // 缺的感測器是「停用」不是「模擬」，所以實機時一律是 real；只有全模擬才是 demo
  j.str("mode", demoMode ? "demo" : "real");
  String sensors = "{\"weight\":";
  sensors += (!demoMode && wS.present) ? "true" : "false";
  sensors += ",\"food\":";   sensors += (!demoMode && fS.present) ? "true" : "false";
  sensors += ",\"water\":";  sensors += (!demoMode && dS.present) ? "true" : "false";
  sensors += ",\"tof\":";    sensors += (!demoMode && tofPresent) ? "true" : "false";
  sensors += "}";
  j.raw("sensors", sensors);
  String pets = "[";
  bool first = true;
  for (int i = 0; i < PET_SLOTS; i++) {
    if (!petValid(i)) continue;
    if (!first) pets += ",";
    pets += '"'; JsonLine::esc(pets, PETS[i].name); pets += '"';
    first = false;
  }
  pets += "]";
  j.raw("pets", pets);
  j.send();
  lastHelloMs = millis();
}

void sendRefill(const char *bowl, float grams) {
  JsonLine j("refill");
  j.str("bowl", bowl);
  j.integer("value", lround(grams));
  j.send();
}

// 量測紀錄：kind = weight/food/water。dur < 0 或 petKg <= 0 就不送那個欄位。
void sendReading(const char *kind, float value, int dec, uint8_t flags, int pet, float dur, float petKg) {
  JsonLine j(kind);
  if (dec == 0) j.integer("value", lround(value));
  else j.num("value", value, dec);
  j.str("quality", flags ? "pending" : "ok");
  String reasons = "[", codes = "[";
  bool first = true;
  for (int i = 0; i < 6; i++) {
    if (!(flags & (1 << i))) continue;
    if (!first) { reasons += ","; codes += ","; }
    reasons += '"'; reasons += FLAG_REASON[i]; reasons += '"';
    codes += '"'; codes += FLAG_CODE[i]; codes += '"';
    first = false;
  }
  reasons += "]"; codes += "]";
  j.raw("reasons", reasons);
  j.raw("flags", codes);
  if (petValid(pet)) j.str("pet", PETS[pet].name);
  if (dur >= 0) j.integer("dur", lround(dur));
  if (petKg > 0) j.num("petKg", petKg, 2);
  j.send();
}

// 依照碗事件／造訪期間看到的體重，決定 pet 欄位和多寵／認不出旗標
int decidePet(uint8_t mask, bool pairSeen, bool sawPet, uint8_t *flags) {
  int pc = numPets();
  if (pc == 0) return -1;
  if (pairSeen || __builtin_popcount(mask) > 1) { *flags |= F_MULTI_PET; return -1; }
  if (mask) {
    for (int i = 0; i < PET_SLOTS; i++) if (mask & (1 << i)) return i;
  }
  if (pc == 1) return firstPet();   // 只有一隻：就是牠
  (void)sawPet;
  *flags |= F_UNKNOWN_PET;          // 好幾隻但認不出（或沒站上體重台）
  return -1;
}

// =====================================================================
// HX711：取樣（不卡住）、歸零、統計
// =====================================================================
void scaleInit(Scale &s, const char *code, char key, const char *label, bool isKg, int dt, int sck, float cal, bool enabled) {
  s.code = code; s.key = key; s.label = label; s.isKg = isKg;
  s.dt = dt; s.sck = sck; s.cal = cal; s.enabled = enabled;
  s.present = false; s.stale = false; s.stuckReported = false; s.satReported = false;
  s.offset = 0; s.zeroCorr = 0; s.head = 0; s.count = 0; s.zeroIsEmpty = false;
  s.lastRaw = 0; s.sameCount = 0; s.lastSampleMs = 0; s.lastReadyMs = 0;
  s.fresh = false; s.last = 0;
}

// 平均幾筆原始讀數；每筆最多等 300 ms，HX711 沒接也不會卡死
bool scaleAverageRaw(Scale &s, int times, long *out) {
  int64_t sum = 0;
  int n = 0;
  for (int i = 0; i < times; i++) {
    if (s.hx.wait_ready_timeout(300)) { sum += s.hx.read(); n++; }
  }
  if (n < (times + 1) / 2) return false;
  *out = (long)(sum / n);
  return true;
}

String prefKey(const Scale &s) { String k = "off_"; k += s.key; return k; }

bool scaleTare(Scale &s, bool save) {
  long raw;
  if (!scaleAverageRaw(s, 15, &raw)) return false;
  s.offset = raw;
  s.zeroCorr = 0;
  s.count = 0;
  s.zeroIsEmpty = save;
  if (save) prefs.putLong(prefKey(s).c_str(), raw);
  return true;
}

// 開機偵測：DT 有拉低（資料就緒）才算有接
void scaleProbe(Scale &s) {
  if (!s.enabled) return;
  s.hx.begin(s.dt, s.sck);
  if (!s.hx.wait_ready_timeout(1000)) {
    String m = String("找不到") + s.label + "的 HX711（DT=GPIO" + s.dt + "、SCK=GPIO" + s.sck + "），已停用";
    sendError(s.code, m.c_str());
    return;
  }
  String k = prefKey(s);
  bool haveSaved = prefs.isKey(k.c_str());
  long saved = haveSaved ? prefs.getLong(k.c_str(), 0) : 0;
  if (haveSaved && s.isKg) {
    // 體重台：如果現在讀數離存好的零點不遠（台上沒毛孩），就重新歸零；否則沿用存好的零點
    long now;
    if (scaleAverageRaw(s, 10, &now) && fabsf((now - saved) / s.cal) < MIN_PET_KG * 0.5f) {
      s.offset = now;
    } else {
      s.offset = saved;
      Serial.println("體重台開機時好像有東西，沿用上次存的零點");
    }
  } else if (haveSaved) {
    s.offset = saved;   // 碗秤：碗一直放著，用上次 tare 存的零點
    s.zeroIsEmpty = true;
  } else {
    if (!scaleTare(s, false)) { sendError(s.code, "HX711 讀數不穩定，無法歸零，已停用"); return; }
    Serial.printf("%s還沒存過零點，先用開機讀數歸零；請淨空後輸入 tare %c 存起來\n", s.label, s.key);
  }
  s.present = true;
  s.lastReadyMs = millis();
  Serial.printf("%s OK（係數 %.1f）\n", s.label, s.cal);
}

void scalePush(Scale &s, float v, unsigned long now) {
  s.val[s.head] = v;
  s.t[s.head] = now;
  s.head = (s.head + 1) % RING_N;
  if (s.count < RING_N) s.count++;
}

// 有新資料才讀（is_ready），沒有就立刻返回，不卡住 loop
bool scaleUpdate(Scale &s, unsigned long now) {
  s.fresh = false;
  if (!s.present) return false;
  if (now - s.lastSampleMs < SAMPLE_INTERVAL_MS) return false;
  if (!s.hx.is_ready()) {
    if (!s.stale && now - s.lastReadyMs > SENSOR_TIMEOUT_MS) {
      s.stale = true;
      sendError(s.code, "超過 3 秒沒有讀數，請檢查 HX711 接線");
    }
    return false;
  }
  long raw = s.hx.read();
  s.lastSampleMs = now;
  s.lastReadyMs = now;
  if (s.stale) { s.stale = false; Serial.printf("%s恢復讀數\n", s.label); }
  if (raw == s.lastRaw) {
    if (++s.sameCount == 50 && !s.stuckReported) { s.stuckReported = true; sendError(s.code, "讀數 5 秒完全不變，可能接線鬆脫或荷重元損壞"); }
  } else {
    s.sameCount = 0;
  }
  s.lastRaw = raw;
  if ((raw >= 8388607 || raw <= -8388608) && !s.satReported) {
    s.satReported = true;
    sendError(s.code, "讀數爆表，請檢查荷重元 E+/E-/A+/A- 接線");
  }
  float v = (float)(raw - s.offset) / s.cal - s.zeroCorr;
  scalePush(s, v, now);
  s.last = v;
  s.fresh = true;
  return true;
}

// 最近 windowMs 毫秒內的平均、「最大－最小」和最舊的一筆（用來分辨「一步掉下去」和「來回晃動」）；回傳筆數
int windowStats2(const Scale &s, unsigned long windowMs, unsigned long now, float *mean, float *p2p, float *oldest) {
  float sum = 0, mn = 1e9, mx = -1e9;
  int n = 0;
  *oldest = s.last;
  for (int k = 0; k < s.count; k++) {
    int i = (s.head - 1 - k + RING_N) % RING_N;
    if (now - s.t[i] > windowMs) break;
    float v = s.val[i];
    *oldest = v;
    sum += v; n++;
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  *mean = n ? sum / n : 0;
  *p2p = n ? mx - mn : 0;
  return n;
}

int windowStats(const Scale &s, unsigned long windowMs, unsigned long now, float *mean, float *p2p) {
  float oldest;
  return windowStats2(s, windowMs, now, mean, p2p, &oldest);
}

// 視窗要有七成的資料才算數（剛開機、剛歸零時不判斷）
int minCount(unsigned long windowMs) { return (int)(windowMs / SAMPLE_INTERVAL_MS) * 7 / 10; }

// =====================================================================
// VL53L0X（連續量測，有新資料才讀，不卡住）
// =====================================================================
void tofProbe() {
  if (!USE_TOF) return;
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  tof.setTimeout(100);
  if (!tof.init()) {
    sendError("tof", "找不到 VL53L0X（請檢查 SDA=GPIO5、SCL=GPIO6、VIN、GND），已停用");
    return;
  }
  tof.startContinuous(100);
  tofPresent = true;
  tofMs = millis();
  Serial.println("VL53L0X OK");
}

void tofUpdate(unsigned long now) {
  if (!tofPresent || now - tofPollMs < 20) return;
  tofPollMs = now;
  // 中斷狀態暫存器不為 0 = 有新的距離可以讀（readRangeContinuousMillimeters 就不會等待）
  if ((tof.readReg(VL53L0X::RESULT_INTERRUPT_STATUS) & 0x07) == 0) {
    if (!tofErrReported && now - tofMs > 2000) { tofErrReported = true; sendError("tof", "VL53L0X 超過 2 秒沒有資料"); }
    return;
  }
  uint16_t mm = tof.readRangeContinuousMillimeters();
  if (tof.timeoutOccurred()) return;
  tofMm = mm;           // 量不到東西時約 8190
  tofMs = now;
  if (tofErrReported) { tofErrReported = false; Serial.println("VL53L0X 恢復"); }
}

bool tofFresh() { return tofPresent && millis() - tofMs < 500; }
bool tofInRange() { return tofFresh() && tofMm >= TOF_MIN_MM && tofMm <= TOF_MAX_MM; }

// =====================================================================
// 1) 體重台
// =====================================================================
void visitStart(unsigned long now) {
  visit.active = true; visit.recorded = false; visit.hasStable = false; visit.pairSeen = false;
  visit.start = now; visit.lastPresentMs = now; visit.stableSince = 0; visit.bestRunMs = 0;
  visit.lastMedMs = 0; visit.bestMean = 0; visit.petMask = 0;
  visit.tofIn = 0; visit.tofTotal = 0; visit.medN = 0; visit.medIdx = 0;
}

float visitMedian() {
  float tmp[MED_N];
  int n = visit.medN;
  if (n == 0) return 0;
  for (int i = 0; i < n; i++) tmp[i] = visit.med[i];
  for (int i = 1; i < n; i++) {           // 插入排序（最多 120 筆，很快）
    float x = tmp[i];
    int j = i - 1;
    while (j >= 0 && tmp[j] > x) { tmp[j + 1] = tmp[j]; j--; }
    tmp[j + 1] = x;
  }
  return n % 2 ? tmp[n / 2] : (tmp[n / 2 - 1] + tmp[n / 2]) / 2;
}

// 每次造訪只記一筆：有站穩過就用「站穩最久那段」的平均，否則用中位數並標「未站穩」
void visitRecord() {
  visit.recorded = true;
  uint8_t flags = 0;
  float kg;
  if (visit.hasStable) kg = visit.bestMean;
  else { kg = visitMedian(); flags |= F_UNSTABLE; }
  // ToF：有重量但大部分時間 ToF 沒看到毛孩在台上 → 可能只踩一半、或東西壓在台上
  if (tofPresent && visit.tofTotal > 0 && visit.tofIn < TOF_MIN_IN_RANGE * visit.tofTotal) flags |= F_OUT_RANGE;
  bool pair = false;
  int single = classifyPet(kg, &pair);
  uint8_t mask = visit.petMask;
  if (single >= 0) mask |= (1 << single);
  int pet = decidePet(mask, pair || visit.pairSeen, true, &flags);
  sendReading("weight", kg, 2, flags, pet, -1, 0);
}

void weightUpdate(unsigned long now) {
  if (!wS.fresh) return;
  float w = wS.last, mean, p2p;
  int n = windowStats(wS, STABLE_WINDOW_MS, now, &mean, &p2p);
  bool stable = n >= minCount(STABLE_WINDOW_MS) && p2p < STABLE_KG_P2P;
  platPresent = w > MIN_PET_KG;
  platStable = stable && mean > MIN_PET_KG;
  if (platStable) platMean = mean;

  if (!visit.active) {
    if (platPresent) {
      visitStart(now);
    } else if (stable && fabsf(mean) < AUTOZERO_MAX_KG) {
      // 自動歸零：空台且穩定很久，才每次最多修一點點
      if (!emptySince) emptySince = now;
      if (now - emptySince >= AUTOZERO_AFTER_MS && now - lastAutoZeroMs >= AUTOZERO_PERIOD_MS) {
        wS.zeroCorr += constrain(mean, -AUTOZERO_STEP_KG, AUTOZERO_STEP_KG);
        lastAutoZeroMs = now;
      }
      return;
    } else {
      emptySince = 0;
      return;
    }
  }
  emptySince = 0;

  // ---- 造訪中 ----
  if (w > MIN_PET_KG * 0.5f) visit.lastPresentMs = now;   // 一半門檻當離開判斷（避免抖動）
  if (platPresent) {
    if (now - visit.lastMedMs >= 500) {
      visit.lastMedMs = now;
      visit.med[visit.medIdx] = w;
      visit.medIdx = (visit.medIdx + 1) % MED_N;
      if (visit.medN < MED_N) visit.medN++;
    }
    if (tofFresh()) { visit.tofTotal++; if (tofInRange()) visit.tofIn++; }
  }
  if (platStable) {
    if (!visit.stableSince) visit.stableSince = now;
    unsigned long run = now - visit.stableSince;
    if (!visit.hasStable || run >= visit.bestRunMs) { visit.bestRunMs = run; visit.bestMean = mean; visit.hasStable = true; }
    // 站穩時的體重落在哪一隻（或兩隻相加）→ 中途換成另一隻的體重 = 多寵
    bool pair = false;
    int idx = classifyPet(mean, &pair);
    if (pair) visit.pairSeen = true;
    else if (idx >= 0) visit.petMask |= (1 << idx);
    if (!visit.recorded && run >= RECORD_AFTER_STABLE_MS) visitRecord();
  } else {
    visit.stableSince = 0;
  }
  if (now - visit.lastPresentMs > VISIT_END_MS) {
    visit.active = false;
    if (!visit.recorded) {
      if (visit.lastPresentMs - visit.start >= MIN_VISIT_MS) visitRecord();
      else Serial.println("體重台：停留太短（路過），不記錄");
    }
  }
}

// =====================================================================
// 2) 碗（食物、水同一套）
// =====================================================================
void bowlInit(Bowl &b, Scale *sc, const char *kind, float emptyG, float maxDelta, float spillStep, float maxRate) {
  b.sc = sc; b.kind = kind; b.emptyG = emptyG; b.maxDelta = maxDelta; b.spillStep = spillStep; b.maxRate = maxRate;
  b.baseValid = false; b.inSession = false; b.lastTrackMs = 0;
}

// 讀數低於這個值 = 碗不在秤上（被拿起來）
// 只有零點確定是空秤盤時才用空碗重量；開機臨時歸零（可能連碗一起歸零）時改用 -10 g
float bowlLiftThreshold(const Bowl &b) { return (b.emptyG > 0 && b.sc->zeroIsEmpty) ? b.emptyG * 0.5f : -10.0f; }

// 現在有沒有毛孩在碗前面（體重台有重量、還在造訪中，或 ToF 看到）
bool petNearNow() { return platPresent || visit.active || tofInRange(); }

void bowlStartSession(Bowl &b, unsigned long now) {
  b.inSession = true; b.sStart = now; b.stableSince = 0; b.plateauEndMs = now;
  b.wasStable = false; b.lastPlateau = b.baseline; b.minG = 1e9;
  b.moved = false; b.spillSeen = false; b.petAny = false; b.tofAny = false; b.pairSeen = false;
  b.petMask = 0; b.petKgStable = 0; b.petKgSum = 0; b.petKgN = 0;
}

// 每次體重台有新讀數時，把「誰站在台上」記進進行中的碗事件
void bowlFoldPet(Bowl &b) {
  if (!b.inSession || !wS.fresh || !platPresent) return;
  b.petAny = true;
  b.petKgSum += wS.last; b.petKgN++;
  if (platStable) {
    b.petKgStable = platMean;
    bool pair = false;
    int idx = classifyPet(platMean, &pair);
    if (pair) b.pairSeen = true;
    else if (idx >= 0) b.petMask |= (1 << idx);
  }
}

void bowlEndSession(Bowl &b, float final, unsigned long now) {
  b.inSession = false;
  float delta = b.baseline - final;                      // 正數 = 少掉的量
  float dur = (b.stableSince > b.sStart ? b.stableSince - b.sStart : now - b.sStart) / 1000.0f;
  if (dur < 1) dur = 1;
  b.baseline = final;

  if (-delta > REFILL_G) {                               // 碗變重很多 = 主人加料
    sendRefill(b.kind, -delta);
    return;
  }
  uint8_t flags = 0;
  if (b.moved || delta > b.maxDelta) flags |= F_BOWL_MOVED;
  if (delta < MIN_EAT_G) {                               // 雜訊或小幅增加：只更新基準
    if (flags) Serial.printf("%s碗被動過，已重新取基準\n", b.kind);
    return;
  }
  // 灑出：突然一大段落差、平均速度太快、或沒有任何毛孩在旁邊卻少了
  // （已經標移碗時不再用「速度」和「沒毛孩」這兩條：多半是主人在動碗，時間和在場都不準）
  bool movedAlready = flags & F_BOWL_MOVED;
  bool petEvidence = wS.present || tofPresent;
  bool noPet = petEvidence && !b.petAny && !b.tofAny;
  if (b.spillSeen || (!movedAlready && (delta / dur > b.maxRate || noPet))) flags |= F_SPILL;
  int pet = decidePet(b.petMask, b.pairSeen, b.petAny, &flags);
  float petKg = b.petKgStable > 0 ? b.petKgStable : (b.petKgN ? b.petKgSum / b.petKgN : 0);
  sendReading(b.kind, delta, 0, flags, pet, dur, petKg);
}

void bowlUpdate(Bowl &b, unsigned long now) {
  Scale &s = *b.sc;
  bowlFoldPet(b);
  if (!s.fresh) return;
  float v = s.last, mean, p2p, oldest;
  int n = windowStats2(s, BOWL_STABLE_WINDOW_MS, now, &mean, &p2p, &oldest);
  bool full = n >= minCount(BOWL_STABLE_WINDOW_MS);
  // 晃動量 = 最大－最小，扣掉頭尾的淨變化：一步掉下去（灑出）≈ 0，壓下去又彈回來（碰碗）= 很大
  float wobble = p2p - fabsf(v - oldest);
  bool stable = full && p2p < BOWL_STABLE_G;
  float liftTh = bowlLiftThreshold(b);

  if (!b.baseValid) {                     // 還沒有基準：等碗放好、靜止下來
    if (stable && mean >= liftTh) {
      b.baseline = mean; b.baseValid = true;
      Serial.printf("%s碗基準 %.1f g\n", b.kind, mean);
    }
    return;
  }

  if (!b.inSession) {
    bool changed = fabsf(v - b.baseline) > BOWL_NOISE_G || (full && p2p > BOWL_NOISE_G);
    if (changed || petNearNow()) {
      bowlStartSession(b, now);
    } else {
      // 閒置時慢慢跟著零點漂移（每秒只修 10%，而且只修 1 g 以內的差）
      if (stable && now - b.lastTrackMs >= 1000 && fabsf(mean - b.baseline) < 1.0f) {
        b.baseline += (mean - b.baseline) * 0.1f;
        b.lastTrackMs = now;
      }
      return;
    }
  }

  // ---- 吃喝事件進行中 ----
  if (v < b.minG) b.minG = v;
  if (v < liftTh) b.moved = true;                                   // 碗被拿起來
  if (full && wobble > BOWL_BUMP_G && !petNearNow()) b.moved = true; // 台上沒毛孩卻大晃動
  if (tofInRange()) b.tofAny = true;

  if (stable) {
    if (!b.wasStable) {
      // 新的靜止段：和上一段比，短時間內掉很多 = 一次倒掉／打翻
      unsigned long quietStart = now - BOWL_STABLE_WINDOW_MS;
      unsigned long gap = quietStart > b.plateauEndMs ? quietStart - b.plateauEndMs : 0;
      // （碗不在秤上時的靜止段不算，那是移碗不是灑出）
      if (mean >= liftTh && b.lastPlateau - mean > b.spillStep && gap <= SPILL_STEP_MS) b.spillSeen = true;
      b.wasStable = true;
      b.stableSince = now;
    }
    if (mean >= liftTh) b.lastPlateau = mean;
  } else {
    if (b.wasStable) { b.wasStable = false; b.plateauEndMs = now; }
    b.stableSince = 0;
  }

  bool bowlAbsent = stable && mean < liftTh;
  bool quietLongEnough = stable && b.stableSince && now - b.stableSince >= (unsigned long)SESSION_END_S * 1000UL;
  bool tooLong = now - b.sStart > (unsigned long)SESSION_MAX_S * 1000UL;
  if (quietLongEnough && !bowlAbsent && !petNearNow()) {
    bowlEndSession(b, mean, now);
  } else if (tooLong && stable) {
    if (bowlAbsent) {                     // 碗一直沒放回來：放棄這次，等碗回來再取基準
      b.inSession = false; b.baseValid = false;
      Serial.printf("%s碗一直不在秤上，等放回後重新取基準\n", b.kind);
    } else {
      bowlEndSession(b, mean, now);
    }
  }
}

// =====================================================================
// 序列埠指令
// =====================================================================
Scale *scaleByKey(char k) {
  if (k == 'w') return &wS;
  if (k == 'f') return &fS;
  if (k == 'd') return &dS;
  return nullptr;
}

void afterTare(Scale &s) {
  if (&s == &wS) { visit.active = false; emptySince = 0; }
  if (&s == &fS) { foodBowl.baseValid = false; foodBowl.inSession = false; }
  if (&s == &dS) { waterBowl.baseValid = false; waterBowl.inSession = false; }
}

void cmdTare(char which) {
  Serial.println("歸零中：體重台要淨空；碗秤請先把碗拿起來（歸零在空秤盤，空碗重量寫在 config.h）");
  Scale *list[3] = { &wS, &fS, &dS };
  for (int i = 0; i < 3; i++) {
    Scale &s = *list[i];
    if (which && s.key != which) continue;
    if (!s.present) { if (which) Serial.printf("%s沒有接，略過\n", s.label); continue; }
    if (scaleTare(s, true)) { afterTare(s); Serial.printf("%s已歸零並存起來（零點 %ld）\n", s.label, s.offset); }
    else Serial.printf("%s歸零失敗：讀不到 HX711\n", s.label);
  }
  Serial.println("完成。碗可以放回去了，靜止後會自動取基準。");
}

void cmdRaw() {
  Scale *list[3] = { &wS, &fS, &dS };
  for (int i = 0; i < 3; i++) {
    Scale &s = *list[i];
    if (!s.present) { Serial.printf("%s：未接\n", s.label); continue; }
    long raw;
    if (!scaleAverageRaw(s, 10, &raw)) { Serial.printf("%s：讀不到\n", s.label); continue; }
    float units = (float)(raw - s.offset) / s.cal - s.zeroCorr;
    Serial.printf("%s：原始 %ld  零點 %ld  係數 %.2f  讀數 %.3f %s\n", s.label, raw, s.offset, s.cal, units, s.isKg ? "kg" : "g");
  }
  if (tofPresent) Serial.printf("VL53L0X：%d mm（%s）\n", tofMm, tofInRange() ? "在範圍內" : "不在範圍");
  else Serial.println("VL53L0X：未接");
}

void cmdCal(char which, float grams) {
  Scale *sp = scaleByKey(which);
  if (!sp || grams <= 0) { Serial.println("用法：cal w|f|d <克數>，例如 cal f 500"); return; }
  Scale &s = *sp;
  if (!s.present) { Serial.printf("%s沒有接\n", s.label); return; }
  long raw;
  if (!scaleAverageRaw(s, 20, &raw)) { Serial.println("讀不到 HX711"); return; }
  float known = s.isKg ? grams / 1000.0f : grams;   // 體重台的單位是 kg
  float diff = (float)(raw - s.offset);
  if (fabsf(diff) < 1000) { Serial.println("讀數跟零點幾乎一樣：請先 tare（秤上淨空），再放上已知重量"); return; }
  s.cal = diff / known;
  s.zeroCorr = 0;
  s.count = 0;
  const char *name = which == 'w' ? "CAL_WEIGHT" : (which == 'f' ? "CAL_FOOD" : "CAL_WATER");
  Serial.printf("新的校正係數已暫時套用。請把這行抄回 config.h：\n#define %s  %.1ff\n", name, s.cal);
}

void handleCommand(char *line) {
  while (*line == ' ') line++;
  for (char *p = line; *p; p++) if (*p >= 'A' && *p <= 'Z') *p += 32;
  if (!line[0]) return;
  if (!strcmp(line, "info") || !strcmp(line, "hello")) { sendHello(); return; }
  if (demoMode && (strncmp(line, "tare", 4) == 0 || !strcmp(line, "raw") || strncmp(line, "cal", 3) == 0)) {
    Serial.println("模擬模式：沒有感測器可以操作");
    return;
  }
  if (!strcmp(line, "tare")) { cmdTare(0); return; }
  if (!strncmp(line, "tare ", 5)) {
    char k = line[5];
    if (scaleByKey(k)) cmdTare(k); else Serial.println("用法：tare 或 tare w|f|d");
    return;
  }
  if (!strcmp(line, "raw")) { cmdRaw(); return; }
  if (!strncmp(line, "cal", 3)) {
    char k = 0;
    float g = 0;
    char *p = line + 3;
    while (*p == ' ') p++;
    if (*p) { k = *p; p++; }
    g = atof(p);
    cmdCal(k, g);
    return;
  }
  Serial.println("指令：info、tare、tare w|f|d、raw、cal w|f|d <克數>");
}

void readCommands() {
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') {
      cmdBuf[cmdLen] = 0;
      if (cmdLen) handleCommand(cmdBuf);
      cmdLen = 0;
    } else if (cmdLen < (int)sizeof(cmdBuf) - 1) {
      cmdBuf[cmdLen++] = c;
    }
  }
}

// =====================================================================
// 3) 模擬資料：每 3 秒送一筆，偶爾帶待確認旗標和加料，方便測網頁
// =====================================================================
void demoStep() {
  static int n = 0;
  static unsigned long last = 0;
  if (millis() - last < DEMO_INTERVAL_MS) return;
  last = millis();
  n++;
  int p0 = firstPet();
  float kg0 = petValid(p0) ? PETS[p0].kg : 4.15f;
  int p1 = -1;
  for (int i = 0; i < PET_SLOTS; i++) if (petValid(i) && i != p0) { p1 = i; break; }
  float jitter = random(-5, 6) / 100.0f;
  switch (n % 10) {
    case 1: sendReading("weight", kg0 + jitter, 2, 0, p0, -1, 0); break;
    case 2: sendReading("food", random(8, 20), 0, 0, p0, random(40, 120), kg0); break;
    case 3: sendReading("water", random(30, 60), 0, 0, p0, random(20, 60), kg0); break;
    case 4: Serial.print("{\"kind\":\"zone\",\"zone\":\"床底\",\"minutes\":1}\n"); break;
    case 5: sendReading("weight", kg0 + jitter * 4, 2, F_UNSTABLE, p0, -1, 0); break;
    case 6: sendReading("food", random(150, 400), 0, F_BOWL_MOVED | (numPets() > 1 ? F_UNKNOWN_PET : 0), numPets() > 1 ? -1 : p0, random(5, 20), 0); break;
    case 7: sendRefill(random(0, 2) ? "food" : "water", random(60, 200)); break;
    case 8: sendReading("water", random(60, 120), 0, F_SPILL, p0, random(2, 6), kg0); break;
    case 9:
      if (p1 >= 0) sendReading("food", random(15, 30), 0, F_MULTI_PET, -1, random(60, 180), kg0 + PETS[p1].kg);
      else sendReading("weight", kg0 + jitter, 2, F_OUT_RANGE, p0, -1, 0);
      break;
    default: sendReading("weight", kg0 + jitter, 2, F_OUT_RANGE, p0, -1, 0); break;
  }
}

// =====================================================================
// setup / loop
// =====================================================================
void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println("PetLingo 主機啟動（韌體 " FW_VERSION "）");   // 非 JSON 行，網頁會自動略過
  prefs.begin("petlingo", false);

  scaleInit(wS, "weight", 'w', "體重台", true, PIN_WEIGHT_DT, PIN_WEIGHT_SCK, CAL_WEIGHT, USE_WEIGHT_SCALE);
  scaleInit(fS, "food", 'f', "食物秤", false, PIN_FOOD_DT, PIN_FOOD_SCK, CAL_FOOD, USE_FOOD_SCALE);
  scaleInit(dS, "water", 'd', "水碗秤", false, PIN_WATER_DT, PIN_WATER_SCK, CAL_WATER, USE_WATER_SCALE);
  bowlInit(foodBowl, &fS, "food", EMPTY_FOOD_BOWL_G, MAX_MEAL_G, FOOD_SPILL_STEP_G, FOOD_MAX_RATE_GPS);
  bowlInit(waterBowl, &dS, "water", EMPTY_WATER_BOWL_G, MAX_DRINK_ML, WATER_SPILL_STEP_G, WATER_MAX_RATE_GPS);
  visit.active = false;

#if PETLINGO_MODE == MODE_DEMO
  demoMode = true;
  Serial.println("模擬模式（config.h 的 PETLINGO_MODE = MODE_DEMO）");
#else
  scaleProbe(wS);
  scaleProbe(fS);
  scaleProbe(dS);
  tofProbe();
  bool any = wS.present || fS.present || dS.present || tofPresent;
#if PETLINGO_MODE == MODE_AUTO
  if (!any) {
    demoMode = true;
    Serial.println("沒有偵測到任何感測器 → 改送模擬資料（接好感測器後重新開機即可）");
  }
#else
  if (!any) Serial.println("實機模式但沒有偵測到任何感測器，請檢查接線");
#endif
#endif
  sendHello();
}

void loop() {
  unsigned long now = millis();
  readCommands();
  if (now - lastHelloMs >= HELLO_INTERVAL_MS) sendHello();

  if (demoMode) { demoStep(); delay(5); return; }

  scaleUpdate(wS, now);
  scaleUpdate(fS, now);
  scaleUpdate(dS, now);
  tofUpdate(now);

  if (wS.present) weightUpdate(now);
  if (fS.present) bowlUpdate(foodBowl, now);
  if (dS.present) bowlUpdate(waterBowl, now);
  delay(2);
}
