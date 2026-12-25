// 【舊版】含超音波，設計已不用超音波，只留作參考。現在請用 arduino/PetLingo_Uno_Shield/。
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include "HX711.h"

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_RESET   -1
#define OLED_ADDR    0x3C

const int TRIG_PIN   = A2;   // URF 接頭 A2（超音波 Trig）
const int ECHO_PIN   = A3;   // URF 接頭 A3（超音波 Echo）
const int HX_DT_PIN  = 8;    // HX711 DT，第 8 號腳的 S
const int HX_SCK_PIN = 9;    // HX711 SCK，第 9 號腳的 S

const float CALIBRATION_FACTOR = 840.0;   // 依校正步驟改成你自己的數字

Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, OLED_RESET);
HX711 scale;

float readDistanceCm() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  unsigned long duration = pulseIn(ECHO_PIN, HIGH, 30000UL);
  if (duration == 0) return -1;
  return duration * 0.0343 / 2.0;
}

void setup() {
  Serial.begin(9600);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);

  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    Serial.println(F("找不到 OLED，請檢查接線或位址"));
    while (true);
  }

  scale.begin(HX_DT_PIN, HX_SCK_PIN);
  scale.set_scale(CALIBRATION_FACTOR);
  scale.tare();              // 開機時秤盤上不要放東西

  display.clearDisplay();
  display.display();
}

void loop() {
  float d = readDistanceCm();
  float grams = scale.is_ready() ? scale.get_units(3) : 0;

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);

  display.setCursor(0, 0);
  display.print(F("Dist: "));
  if (d < 0) display.println(F("--"));
  else { display.print(d, 1); display.println(F(" cm")); }

  display.setCursor(0, 16);
  display.print(F("Weight: "));
  display.print(grams, 1);
  display.println(F(" g"));

  int bar = (d < 0) ? 0 : constrain(map((int)d, 0, 100, 0, 126), 0, 126);
  display.drawRect(0, 40, 128, 10, SSD1306_WHITE);
  display.fillRect(1, 41, bar, 8, SSD1306_WHITE);

  display.display();

  Serial.print(d);
  Serial.print(',');
  Serial.println(grams);
  delay(100);
}
