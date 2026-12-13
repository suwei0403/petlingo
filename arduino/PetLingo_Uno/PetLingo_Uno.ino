// 毛語蒟蒻 PetLingo｜Arduino 原型程式（Arduino Uno / Nano，ATmega328P）
//
// 對應作品說明書「(二) 硬體原型：Arduino 與 Raspberry Pi 整合」（圖01～03）：
//   - 重量感測器（荷重元＋HX711）：量不鏽鋼碗內重量變化 → 推算吃掉的食物／喝掉的水
//   - OLED（SSD1306 128x64，I2C）：顯示碗重與今天累計
//   - 超音波感測器（HC-SR04）：感應寵物靠近碗
//   - 伺服馬達（SG90）：接逗貓棒，寵物靠近時（或主機下指令）搖幾秒
//   - 水位感測器：飲水盒水量過低時亮紅燈提醒
//   - LED 顯示燈（綠／黃／紅）：正常／寵物在旁／需要處理，亮度調低避免驚嚇寵物
//
// Arduino 只負責「讀感測器、控制元件、每行送一段 JSON」；
// 判讀（個體基準、待確認處理、每日統計）交給 Raspberry Pi 與 PetLingo App。
//
// 輸出格式和 esp32/PetLingo_Scale 相同（115200 鮑，一行一段 JSON），
// 所以也可以把 Arduino 直接插電腦，用 PetLingo 網頁「看見變化 → 連接 ESP32」讀取：
//   {"kind":"food","value":12,"quality":"ok","reasons":[]}          吃掉 12 g（或 kind:"water" 喝掉 ml）
//   {"kind":"zone","zone":"餐碗","minutes":1}                       寵物在碗前累計滿 1 分鐘
// 以下幾種網頁會略過，由 Raspberry Pi 記錄：
//   {"kind":"level","percent":63,"low":false}                       水位
//   {"kind":"event","type":"approach|leave|refill|bowl_off|bowl_on|tease|low_water",...}
//   {"kind":"status",...}                                           狀態（開機、每分鐘、STATUS 指令）
//
// 可從序列埠下指令（Raspberry Pi 或序列埠監控視窗，結尾換行）：
//   TARE          把目前重量歸零（開機時碗要先放好、碗內清空）
//   CAL 100       放上已知重量（例：100 g）再下這個指令，自動算出校正係數並存進 EEPROM
//   TEASE         搖逗貓棒
//   AUTOTEASE 0/1 關閉／開啟「寵物靠近就自動搖」
//   RESET         今天累計歸零（Raspberry Pi 每天 0 點會送）
//   STATUS        立刻回報狀態
//
// 需要的函式庫（Arduino IDE → 程式庫管理員）：HX711（bogde）、U8g2（olikraus）、Servo（Arduino）
// 接線請看同資料夾的 README.md。

#include <EEPROM.h>
#include <Wire.h>
#include <HX711.h>
#include <Servo.h>
#include <U8x8lib.h>

// ======================= 設定（依實際情況修改） =======================

// 1 = 不接任何感測器，送模擬資料（先測 Raspberry Pi／網頁連線用）
#define DEMO 0

// 圖01 用了兩塊 Arduino。可以全部接在一塊，也可以拆成兩塊：
//   Arduino 1：USE_SCALE、USE_OLED、USE_WATER_LEVEL
//   Arduino 2：USE_ULTRASONIC、USE_SERVO、USE_LEDS
// 拆開時兩塊都燒這個程式，把沒接的模組設成 0，BOARD_ID 改成不同名字。
#define USE_SCALE       1
#define USE_OLED        1
#define USE_WATER_LEVEL 1
#define USE_ULTRASONIC  1
#define USE_SERVO       1
#define USE_LEDS        1
const char BOARD_ID[] = "uno1";

// 碗裡裝的是什麼："food"（單位 g）或 "water"（單位 ml，水 1 ml ≈ 1 g）
const char BOWL_KIND[] = "food";
// 寵物待在碗前的時間記到哪個區域（要和 App「設定 → 區域」的名字一模一樣）
const char ZONE_NAME[] = "餐碗";
// 指定寵物名字（多寵時用）；空字串 = 記在 App 目前選的寵物
const char PET_NAME[] = "";

// ---- 腳位（Uno／Nano） ----
const uint8_t PIN_HX_DT    = 2;
const uint8_t PIN_HX_SCK   = 4;
const uint8_t PIN_TRIG     = 7;
const uint8_t PIN_ECHO     = 8;
const uint8_t PIN_SERVO    = 9;    // Servo 函式庫會佔用 Timer1，所以 LED 不放 9、10
const uint8_t PIN_LED_G    = 5;    // PWM
const uint8_t PIN_LED_Y    = 6;    // PWM
const uint8_t PIN_LED_R    = 11;   // PWM
const uint8_t PIN_WATER    = A0;   // 水位感測器 S
const uint8_t PIN_WATER_PWR = 12;  // 水位感測器 +（量的時候才通電，減少電極腐蝕）
// OLED：SDA = A4、SCL = A5（Uno 固定的 I2C 腳位）

// ---- 重量 ----
const float   DEFAULT_CAL   = 420.0;  // 校正係數預設值；用 CAL 指令校正後會存在 EEPROM
const float   STABLE_G      = 2.0;    // 3 秒內晃動小於這個值才算「穩定」
const float   MIN_CHANGE_G  = 3.0;    // 減少 3 g 以上才記一筆（濾掉雜訊）
const float   REFILL_G      = 15.0;   // 增加 15 g 以上 = 加飼料／加水，不算吃
const float   MOVE_BOWL_G   = 200.0;  // 一次少 200 g 以上，多半是移碗或打翻 → 待確認
const float   BOWL_OFF_G    = -30.0;  // 比歸零時輕 30 g 以上 = 碗被拿起來了
const unsigned long PET_RECENT_MS = 90000UL; // 重量減少前 90 秒內有寵物靠近，才算「有吃」

// ---- 超音波 ----
const int     NEAR_CM       = 30;     // 30 cm 內 = 寵物在碗前
const uint8_t NEAR_CONFIRM  = 3;      // 連續 3 次（約 0.6 秒）才算靠近／離開，避免誤觸

// ---- 逗貓棒（伺服馬達） ----
const bool    AUTO_TEASE_DEFAULT = true;
const unsigned long TEASE_MS       = 4000UL;    // 每次搖 4 秒
const unsigned long TEASE_COOLDOWN = 300000UL;  // 自動搖之後 5 分鐘內不再自動搖
const uint8_t SERVO_REST = 90, SERVO_A = 55, SERVO_B = 125;

// ---- 水位 ----
const int     WATER_DRY_RAW  = 20;    // 感測器完全乾的讀數
const int     WATER_FULL_RAW = 520;   // 感測器泡到最高刻度的讀數
const uint8_t WATER_LOW_PCT  = 25;    // 低於 25% 亮紅燈
const uint8_t WATER_OK_PCT   = 35;    // 回到 35% 以上才解除（遲滯，避免一直跳）

// ---- LED 亮度（0～255）：調低避免驚嚇寵物 ----
const uint8_t LED_BRIGHT = 40;

// ======================= 程式本體 =======================

const uint16_t EEPROM_MAGIC = 0x504C;   // "PL"
struct Saved { uint16_t magic; float cal; };

HX711 scale;
Servo wand;
U8X8_SSD1306_128X64_NONAME_HW_I2C oled(U8X8_PIN_NONE);

float calFactor = DEFAULT_CAL;

// 重量狀態
float win[6];                 // 最近 6 筆（每 0.5 秒一筆 = 3 秒）
uint8_t winN = 0, winI = 0;
float bowlRef = NAN;          // 上一次記錄時的穩定碗重
float bowlNow = 0;            // 顯示用
bool  bowlOff = false;
bool  scaleOk = false;
float totalToday = 0;         // 開機或 RESET 後累計吃掉／喝掉

// 寵物靠近狀態
bool  petNear = false;
uint8_t nearCnt = 0, farCnt = 0;
int   lastCm = -1;
unsigned long nearSince = 0, lastNearMs = 0, presenceMs = 0;
bool  everNear = false;

// 逗貓棒
bool  autoTease = AUTO_TEASE_DEFAULT;
bool  teasing = false;
unsigned long teaseStart = 0, lastAutoTease = 0, lastSwing = 0;
bool  swingSide = false;

// 水位
int   waterPct = -1, lastSentPct = -100;
bool  waterLow = false;

// 序列指令
char  cmdBuf[24];
uint8_t cmdLen = 0;

bool oledDirty = true;

// ---------- 函式宣告 ----------
void jsonStart(const __FlashStringHelper* kind);
void jsonStartS(const char* kind);
void jsonEnd();
void sendEvent(const __FlashStringHelper* type);
void sendEventVal(const __FlashStringHelper* type, const __FlashStringHelper* key, long v);
void sendIntake(long amount, const __FlashStringHelper* reason);
void sendZoneMinute();
void sendLevel();
void sendStatus();
void updateLeds();
void drawOled();
void startTease();
void updateTease();
int readCm();
void onPetNear(bool near);
void updateUltrasonic();
void pushWindow(float g);
bool windowStable(float* avg);
void judgeBowl(float g);
void updateScale();
void updateWater();
void saveCal();
void runCommand(char* c);
void readCommands();
void demoTick();
void setup();
void loop();

// ---------- JSON 輸出小工具 ----------
void jsonStart(const __FlashStringHelper* kind) {
  Serial.print(F("{\"kind\":\""));
  Serial.print(kind);
  Serial.print('"');
}
void jsonStartS(const char* kind) {
  Serial.print(F("{\"kind\":\""));
  Serial.print(kind);
  Serial.print('"');
}
void jsonEnd() {
  if (PET_NAME[0]) { Serial.print(F(",\"pet\":\"")); Serial.print(PET_NAME); Serial.print('"'); }
  Serial.print(F(",\"board\":\""));
  Serial.print(BOARD_ID);
  Serial.println(F("\"}"));
}
void sendEvent(const __FlashStringHelper* type) {
  jsonStart(F("event"));
  Serial.print(F(",\"type\":\"")); Serial.print(type); Serial.print('"');
  jsonEnd();
}
void sendEventVal(const __FlashStringHelper* type, const __FlashStringHelper* key, long v) {
  jsonStart(F("event"));
  Serial.print(F(",\"type\":\"")); Serial.print(type);
  Serial.print(F("\",\"")); Serial.print(key); Serial.print(F("\":")); Serial.print(v);
  jsonEnd();
}

// 吃掉／喝掉的量；reason 不是 NULL 就標「待確認」
void sendIntake(long amount, const __FlashStringHelper* reason) {
  jsonStartS(BOWL_KIND);
  Serial.print(F(",\"value\":")); Serial.print(amount);
  if (reason) {
    Serial.print(F(",\"quality\":\"pending\",\"reasons\":[\"")); Serial.print(reason); Serial.print(F("\"]"));
  } else {
    Serial.print(F(",\"quality\":\"ok\",\"reasons\":[]"));
  }
  jsonEnd();
}

void sendZoneMinute() {
  jsonStart(F("zone"));
  Serial.print(F(",\"zone\":\"")); Serial.print(ZONE_NAME); Serial.print(F("\",\"minutes\":1"));
  jsonEnd();
}

void sendLevel() {
  jsonStart(F("level"));
  Serial.print(F(",\"percent\":")); Serial.print(waterPct);
  Serial.print(F(",\"low\":")); Serial.print(waterLow ? F("true") : F("false"));
  jsonEnd();
}

void sendStatus() {
  jsonStart(F("status"));
  Serial.print(F(",\"uptime\":")); Serial.print(millis() / 1000);
  Serial.print(F(",\"demo\":")); Serial.print(DEMO ? F("true") : F("false"));
#if USE_SCALE
  Serial.print(F(",\"scale\":")); Serial.print(scaleOk ? F("true") : F("false"));
  Serial.print(F(",\"bowl\":")); Serial.print(bowlNow, 1);
  Serial.print(F(",\"bowlOff\":")); Serial.print(bowlOff ? F("true") : F("false"));
  Serial.print(F(",\"total\":")); Serial.print((long)round(totalToday));
  Serial.print(F(",\"cal\":")); Serial.print(calFactor, 2);
#endif
#if USE_ULTRASONIC
  Serial.print(F(",\"near\":")); Serial.print(petNear ? F("true") : F("false"));
  Serial.print(F(",\"cm\":")); Serial.print(lastCm);
#endif
#if USE_WATER_LEVEL
  Serial.print(F(",\"water\":")); Serial.print(waterPct);
#endif
#if USE_SERVO
  Serial.print(F(",\"autoTease\":")); Serial.print(autoTease ? F("true") : F("false"));
#endif
  jsonEnd();
}

// ---------- LED ----------
void updateLeds() {
#if USE_LEDS
  bool alert = waterLow || bowlOff || (USE_SCALE && !scaleOk && !DEMO);
  analogWrite(PIN_LED_R, alert ? LED_BRIGHT : 0);
  analogWrite(PIN_LED_Y, (!alert && petNear) ? LED_BRIGHT : 0);
  // 綠燈：正常時慢慢呼吸（每 4 秒一次），表示程式有在跑
  uint8_t g = 0;
  if (!alert && !petNear) {
    unsigned long t = millis() % 4000UL;
    unsigned long tri = t < 2000UL ? t : 4000UL - t;   // 0→2000→0
    g = (uint8_t)(LED_BRIGHT / 4 + (unsigned long)(LED_BRIGHT - LED_BRIGHT / 4) * tri / 2000UL);
  }
  analogWrite(PIN_LED_G, g);
#endif
}

// ---------- OLED（只用 ASCII，u8x8 字型沒有中文） ----------
void drawOled() {
#if USE_OLED
  if (!oledDirty) return;
  oledDirty = false;
  char line[17];
  oled.drawString(0, 0, "PetLingo  ");
  oled.drawString(10, 0, BOARD_ID);
#if USE_SCALE
  if (!scaleOk && !DEMO)  snprintf(line, sizeof line, "Scale: ERROR    ");
  else if (bowlOff)       snprintf(line, sizeof line, "Bowl: lifted    ");
  else                    snprintf(line, sizeof line, "Bowl:%6ld g    ", (long)round(bowlNow));
  oled.drawString(0, 2, line);
  snprintf(line, sizeof line, "%s:%6ld %s  ", BOWL_KIND[0] == 'w' ? "Drank" : "Eaten",
           (long)round(totalToday), BOWL_KIND[0] == 'w' ? "ml" : "g ");
  oled.drawString(0, 3, line);
#endif
#if USE_WATER_LEVEL
  if (waterPct < 0) snprintf(line, sizeof line, "Water:  --      ");
  else snprintf(line, sizeof line, "Water:%4d%% %s", waterPct, waterLow ? "LOW " : "    ");
  oled.drawString(0, 5, line);
#endif
#if USE_ULTRASONIC
  if (petNear) snprintf(line, sizeof line, "Pet: near %3dcm ", lastCm);
  else         snprintf(line, sizeof line, "Pet: away       ");
  oled.drawString(0, 6, line);
  snprintf(line, sizeof line, "At bowl:%4lu min", presenceMs / 60000UL);
  oled.drawString(0, 7, line);
#endif
#endif
}

// ---------- 逗貓棒 ----------
void startTease() {
#if USE_SERVO
  if (teasing) return;
  teasing = true;
  teaseStart = millis();
  lastSwing = 0;
  wand.attach(PIN_SERVO);
  sendEvent(F("tease"));
#endif
}

void updateTease() {
#if USE_SERVO
  if (!teasing) return;
  unsigned long now = millis();
  if (now - teaseStart >= TEASE_MS) {
    wand.write(SERVO_REST);
    if (now - teaseStart >= TEASE_MS + 400) {   // 等它轉回原位再放開，減少抖動與噪音
      wand.detach();
      teasing = false;
    }
    return;
  }
  if (now - lastSwing >= 300) {
    lastSwing = now;
    swingSide = !swingSide;
    wand.write(swingSide ? SERVO_A : SERVO_B);
  }
#endif
}

// ---------- 超音波：寵物靠近 ----------
int readCm() {
  digitalWrite(PIN_TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  unsigned long us = pulseIn(PIN_ECHO, HIGH, 25000UL);   // 最多等 25 ms（約 4 m）
  if (us == 0) return -1;                                // 沒回波 = 很遠或沒東西
  return (int)(us / 58UL);
}

void onPetNear(bool near) {
  unsigned long now = millis();
  petNear = near;
  oledDirty = true;
  if (near) {
    nearSince = now;
    everNear = true;
    sendEventVal(F("approach"), F("cm"), lastCm);
    if (autoTease && USE_SERVO && (lastAutoTease == 0 || now - lastAutoTease >= TEASE_COOLDOWN)) {
      lastAutoTease = now;
      startTease();
    }
  } else {
    sendEventVal(F("leave"), F("seconds"), (long)((now - nearSince) / 1000UL));
  }
}

void updateUltrasonic() {
#if USE_ULTRASONIC
  static unsigned long last = 0;
  static unsigned long lastTick = 0;
  static unsigned long accum = 0;     // 還沒滿 1 分鐘的停留
  unsigned long now = millis();
  if (now - last < 200) return;
  last = now;

  int cm = readCm();
  bool isNear = cm > 0 && cm <= NEAR_CM;
  if (cm != lastCm) { lastCm = cm; if (petNear) oledDirty = true; }
  if (isNear) { farCnt = 0; if (!petNear && ++nearCnt >= NEAR_CONFIRM) { nearCnt = 0; onPetNear(true); } }
  else        { nearCnt = 0; if (petNear && ++farCnt >= NEAR_CONFIRM) { farCnt = 0; onPetNear(false); } }

  if (petNear) lastNearMs = now;
  // 停留時間：寵物在碗前每累計滿 60 秒送一筆 zone
  if (lastTick && petNear) {
    unsigned long d = now - lastTick;
    accum += d;
    presenceMs += d;
    if (accum >= 60000UL) { accum -= 60000UL; sendZoneMinute(); oledDirty = true; }
  }
  lastTick = now;
#endif
}

// ---------- 重量 ----------
void pushWindow(float g) {
  win[winI] = g;
  winI = (winI + 1) % 6;
  if (winN < 6) winN++;
}

bool windowStable(float* avg) {
  if (winN < 6) return false;
  float mn = win[0], mx = win[0], s = 0;
  for (uint8_t i = 0; i < 6; i++) { mn = min(mn, win[i]); mx = max(mx, win[i]); s += win[i]; }
  *avg = s / 6;
  return (mx - mn) < STABLE_G;
}

// 用穩定的碗重和上一次比較，決定要不要記一筆
void judgeBowl(float g) {
  if (isnan(bowlRef)) { bowlRef = g; return; }

  if (g < BOWL_OFF_G) {                       // 碗被拿起來
    if (!bowlOff) { bowlOff = true; sendEvent(F("bowl_off")); oledDirty = true; }
    return;
  }
  if (bowlOff) {                              // 碗放回來：重新當基準，不算吃（可能加了東西）
    bowlOff = false;
    sendEventVal(F("bowl_on"), F("value"), (long)round(g));
    float diff = bowlRef - g;
    if (diff >= MIN_CHANGE_G) sendIntake((long)round(diff), F("移碗"));
    bowlRef = g;
    oledDirty = true;
    return;
  }

  float diff = bowlRef - g;                   // 正數 = 變少
  if (diff >= MOVE_BOWL_G) {
    sendIntake((long)round(diff), F("移碗或打翻"));
    bowlRef = g;
  } else if (diff >= MIN_CHANGE_G) {
    bool petSeen = !USE_ULTRASONIC || (everNear && (petNear || millis() - lastNearMs <= PET_RECENT_MS));
    sendIntake((long)round(diff), petSeen ? NULL : F("沒偵測到寵物靠近"));
    if (petSeen) totalToday += diff;
    bowlRef = g;
    oledDirty = true;
  } else if (diff <= -REFILL_G) {
    sendEventVal(F("refill"), F("value"), (long)round(-diff));
    bowlRef = g;
  }
}

void updateScale() {
#if USE_SCALE
  static unsigned long last = 0;
  static unsigned long lastReady = 0;
  unsigned long now = millis();
  if (now - last < 500) return;
  last = now;

  if (!scale.is_ready()) {                    // HX711 超過 3 秒沒資料 = 接線有問題
    if (scaleOk && now - lastReady > 3000UL) { scaleOk = false; oledDirty = true; sendEvent(F("scale_error")); }
    return;
  }
  lastReady = now;
  if (!scaleOk) { scaleOk = true; oledDirty = true; }

  float g = scale.get_units(1);
  pushWindow(g);
  float avg;
  if (windowStable(&avg)) {
    if (fabs(avg - bowlNow) >= 1.0) { bowlNow = avg; oledDirty = true; }
    // 寵物在碗前時（頭或腳可能壓到碗）先不判斷，等牠離開、重量穩定後再結算
    if (!(USE_ULTRASONIC && petNear)) judgeBowl(avg);
  }
#endif
}

// ---------- 水位 ----------
void updateWater() {
#if USE_WATER_LEVEL
  static unsigned long last = 0;
  unsigned long now = millis();
  if (last && now - last < 2000) return;
  last = now;

  digitalWrite(PIN_WATER_PWR, HIGH);
  delay(10);
  int raw = analogRead(PIN_WATER);
  digitalWrite(PIN_WATER_PWR, LOW);

  long pct = (long)(raw - WATER_DRY_RAW) * 100L / (WATER_FULL_RAW - WATER_DRY_RAW);
  pct = constrain(pct, 0, 100);
  if (pct != waterPct) oledDirty = true;
  waterPct = (int)pct;

  bool wasLow = waterLow;
  if (!waterLow && waterPct < WATER_LOW_PCT) waterLow = true;
  else if (waterLow && waterPct >= WATER_OK_PCT) waterLow = false;
  if (waterLow && !wasLow) sendEventVal(F("low_water"), F("percent"), waterPct);

  if (abs(waterPct - lastSentPct) >= 10 || waterLow != wasLow) { lastSentPct = waterPct; sendLevel(); }
#endif
}

// ---------- 序列指令 ----------
void saveCal() {
  Saved s = { EEPROM_MAGIC, calFactor };
  EEPROM.put(0, s);
}

void runCommand(char* c) {
  for (char* p = c; *p; p++) *p = toupper(*p);
  if (!strcmp(c, "TARE")) {
#if USE_SCALE
    scale.tare(10);
    bowlRef = NAN; winN = 0; bowlNow = 0; bowlOff = false; oledDirty = true;
#endif
    sendEvent(F("tared"));
  } else if (!strncmp(c, "CAL ", 4)) {
#if USE_SCALE
    float known = atof(c + 4);
    if (known > 0) {
      scale.set_scale(1.0);
      float raw = scale.get_units(10);        // 已扣掉歸零值的原始讀數
      if (raw != 0) {
        calFactor = raw / known;
        saveCal();
      }
      scale.set_scale(calFactor);
      bowlRef = NAN; winN = 0;
    }
#endif
    sendStatus();
  } else if (!strcmp(c, "TEASE")) {
    startTease();
  } else if (!strcmp(c, "AUTOTEASE 0")) {
    autoTease = false; sendStatus();
  } else if (!strcmp(c, "AUTOTEASE 1")) {
    autoTease = true; sendStatus();
  } else if (!strcmp(c, "RESET")) {
    totalToday = 0; presenceMs = 0; oledDirty = true;
    sendEvent(F("reset"));
  } else if (!strcmp(c, "STATUS") || !strcmp(c, "PING")) {
    sendStatus();
  } else if (c[0]) {
    Serial.print(F("unknown command: "));   // 非 JSON，網頁和 Pi 都會略過
    Serial.println(c);
  }
}

void readCommands() {
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\r') continue;
    if (ch == '\n') { cmdBuf[cmdLen] = 0; runCommand(cmdBuf); cmdLen = 0; }
    else if (cmdLen < sizeof cmdBuf - 1) cmdBuf[cmdLen++] = ch;
  }
}

// ---------- 模擬資料 ----------
#if DEMO
void demoTick() {
  static unsigned long last = 0;
  static uint8_t n = 0;
  if (millis() - last < 3000) return;
  last = millis();
  n++;
  switch (n % 6) {
    case 1: lastCm = random(8, 25); onPetNear(true); break;
    case 2: { long g = random(4, 15); bool odd = random(0, 6) == 0;
              sendIntake(g, odd ? F("沒偵測到寵物靠近") : NULL); if (!odd) totalToday += g;
              bowlNow = max(0.0, 180 - totalToday); oledDirty = true; } break;
    case 3: sendZoneMinute(); presenceMs += 60000UL; break;
    case 4: onPetNear(false); break;
    case 5: waterPct = random(15, 90); waterLow = waterPct < WATER_LOW_PCT; oledDirty = true; sendLevel(); break;
    case 0: sendStatus(); break;
  }
}
#endif

// ======================= setup / loop =======================

void setup() {
  Serial.begin(115200);
  Serial.println(F("PetLingo Arduino start"));   // 非 JSON 行，網頁與 Pi 會略過

#if USE_LEDS
  pinMode(PIN_LED_G, OUTPUT); pinMode(PIN_LED_Y, OUTPUT); pinMode(PIN_LED_R, OUTPUT);
#endif
#if USE_ULTRASONIC
  pinMode(PIN_TRIG, OUTPUT); pinMode(PIN_ECHO, INPUT);
#endif
#if USE_WATER_LEVEL
  pinMode(PIN_WATER_PWR, OUTPUT); digitalWrite(PIN_WATER_PWR, LOW);
#endif
#if USE_OLED
  oled.begin();
  oled.setPowerSave(0);
  oled.setFont(u8x8_font_chroma48medium8_r);
  oled.clear();
  oled.drawString(0, 0, "PetLingo");
  oled.drawString(0, 2, DEMO ? "DEMO mode" : "Taring...");
#endif
#if USE_SERVO
  wand.attach(PIN_SERVO);
  wand.write(SERVO_REST);
  delay(400);
  wand.detach();
#endif

#if USE_SCALE && !DEMO
  Saved s;
  EEPROM.get(0, s);
  if (s.magic == EEPROM_MAGIC && s.cal == s.cal && s.cal != 0) calFactor = s.cal;  // s.cal == s.cal：排除 NaN
  scale.begin(PIN_HX_DT, PIN_HX_SCK);
  unsigned long t0 = millis();
  while (!scale.is_ready() && millis() - t0 < 2000) delay(10);
  scaleOk = scale.is_ready();
  if (scaleOk) {
    scale.set_scale(calFactor);
    scale.tare(20);                           // 開機時碗要放好、碗內清空
  } else {
    Serial.println(F("HX711 not found, check wiring"));
  }
#endif

#if USE_OLED
  oled.clear();
#endif
  oledDirty = true;
  sendStatus();
}

void loop() {
  readCommands();
#if DEMO
  demoTick();
#else
  updateScale();
  updateUltrasonic();
  updateWater();
#endif
  updateTease();
  updateLeds();

  static unsigned long lastStatus = 0, lastDraw = 0;
  if (millis() - lastStatus >= 60000UL) { lastStatus = millis(); sendStatus(); }
  if (millis() - lastDraw >= 250) { lastDraw = millis(); drawOled(); }
}
