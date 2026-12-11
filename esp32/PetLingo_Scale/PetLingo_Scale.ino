// 毛語蒟蒻 PetLingo｜主機範例程式（XIAO ESP32-S3 Sense）
// 透過 USB 序列埠（115200）每行送一段 JSON 給 PetLingo 網頁的「看見變化 → ESP32 USB 連線」。
//
// 需要的函式庫（Arduino IDE → 程式庫管理員）：
//   HX711（作者 bogde）、VL53L0X（作者 Pololu）
// 開發板：XIAO_ESP32S3；工具 → USB CDC On Boot 設為 Enabled（才會從 USB 送出序列資料）
//
// 先把 DEMO 設成 1：不用接任何感測器，就會送出模擬資料，可以先測試網頁連線。
// 感測器接好、校正完，再改成 0。
#define DEMO 1

#include <Wire.h>
#include <HX711.h>
#include <VL53L0X.h>

// ---- 接線（依實際接法修改） ----
const int W_DT = 1, W_SCK = 2;   // 體重秤 HX711
const int F_DT = 3, F_SCK = 4;   // 食物秤 HX711
const int SDA_PIN = 5, SCL_PIN = 6; // VL53L0X（I2C）
// 飲水秤同樣方式再接一顆 HX711（腳位不夠時可改用 XIAO 背面腳位或換板子）

// ---- 校正係數：放已知重量的東西，調到讀數正確為止 ----
const float W_CAL = 21500.0;     // 體重秤：讀數單位 kg
const float F_CAL = 420.0;       // 食物秤：讀數單位 g

HX711 wScale, fScale;
VL53L0X tof;
float bowlLast = -1;             // 上一次記錄的碗重（g），用來算「吃掉多少」

void sendWeight(float kg, bool steady, bool inPlace) {
  String reasons = "";
  if (!steady) reasons += "\"未站穩\"";
  if (!inPlace) reasons += String(reasons.length() ? "," : "") + "\"不在秤上範圍\"";
  Serial.printf("{\"kind\":\"weight\",\"value\":%.2f,\"quality\":\"%s\",\"reasons\":[%s]}\n",
                kg, reasons.length() ? "pending" : "ok", reasons.c_str());
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println("PetLingo 主機啟動");   // 非 JSON 行，網頁會自動略過
#if !DEMO
  wScale.begin(W_DT, W_SCK); wScale.set_scale(W_CAL); wScale.tare();   // 開機時秤上不能有東西
  fScale.begin(F_DT, F_SCK); fScale.set_scale(F_CAL); fScale.tare();
  Wire.begin(SDA_PIN, SCL_PIN);
  tof.setTimeout(500);
  if (!tof.init()) Serial.println("找不到 VL53L0X，請檢查接線");
#endif
}

#if DEMO
// ---------- 模擬資料：每 3 秒送一筆 ----------
void loop() {
  static int n = 0;
  n++;
  if (n % 4 == 1) sendWeight(4.15 + random(-5, 6) / 100.0, random(0, 5) > 0, true); // 偶爾未站穩
  if (n % 4 == 2) Serial.printf("{\"kind\":\"food\",\"value\":%d}\n", (int)random(8, 20));
  if (n % 4 == 3) Serial.printf("{\"kind\":\"water\",\"value\":%d}\n", (int)random(30, 60));
  if (n % 4 == 0) Serial.println("{\"kind\":\"zone\",\"zone\":\"床底\",\"minutes\":1}");
  delay(3000);
}
#else
// ---------- 實機 ----------
void loop() {
  // 1) 體重：連續讀 2 秒，晃動小於 50 g 且 ToF 量到毛孩在秤的範圍內，才算正式紀錄
  float mn = 999, mx = -999, sum = 0;
  for (int i = 0; i < 10; i++) {
    float w = wScale.get_units(1);
    mn = min(mn, w); mx = max(mx, w); sum += w;
    delay(200);
  }
  float kg = sum / 10;
  int mm = tof.readRangeSingleMillimeters();
  static unsigned long lastSent = 0;
  if (kg > 0.5 && millis() - lastSent > 60000) {   // 有東西站上去，且一分鐘最多記一次
    sendWeight(kg, (mx - mn) < 0.05, !tof.timeoutOccurred() && mm > 30 && mm < 250);
    lastSent = millis();
  }

  // 2) 食物：碗重減少 = 吃掉的量；碗重突然大增（加飼料）只更新基準，不算吃
  float g = fScale.get_units(5);
  if (bowlLast < 0) bowlLast = g;
  float eaten = bowlLast - g;
  if (eaten >= 3 && eaten < 200) {
    Serial.printf("{\"kind\":\"food\",\"value\":%d}\n", (int)round(eaten));
    bowlLast = g;
  } else if (eaten <= -20) {
    bowlLast = g;   // 加了飼料
  } else if (eaten >= 200) {
    Serial.printf("{\"kind\":\"food\",\"value\":%d,\"quality\":\"pending\",\"reasons\":[\"移碗\"]}\n", (int)round(eaten));
    bowlLast = g;
  }
  delay(1000);
}
#endif
