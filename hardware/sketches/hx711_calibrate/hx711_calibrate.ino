#include "HX711.h"

const int DT_PIN  = 8;
const int SCK_PIN = 9;

HX711 scale;

void setup() {
  Serial.begin(9600);
  scale.begin(DT_PIN, SCK_PIN);
  scale.set_scale();     // 先不換算，直接看原始數字
  scale.tare();          // 秤盤空的時候按下，當作零點
  Serial.println(F("請在秤盤上放已知重量，例如 100 g 砝碼"));
}

void loop() {
  if (scale.is_ready()) {
    Serial.println(scale.get_units(10));   // 放砝碼後，這個數字就是原始值
  }
  delay(500);
}
