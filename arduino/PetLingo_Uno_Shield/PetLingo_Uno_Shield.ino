// PetLingo: RGB LED, OLED and HX711 scale together on one Arduino Uno.
// Library needed: U8g2. A missing module never stops the others.
//
// Two listeners, one at a time, both at 115200 baud:
//   Raspberry Pi (raspberrypi/petlingo_bridge.py): one JSON object per line, the format of
//     PetLingo_Uno.ino: food/water, event, status, and bowl (what is left in it). Commands TARE, CAL <grams>, RESET, STATUS,
//     C r g b (LED) and CAM <address|none> (the camera talks to the Pi over Wi-Fi; shown on the OLED).
//   Test page (live.html): sends "?" first, which switches on the readings described below.
//
// Without the test page the LED shows the state: green = fine, blue = eating (the weight is
// changing), red = no scale, bowl lifted, or nothing heard from the Pi for a minute.
//
// Wiring (sensor shield):
//   RGB LED     green D2, red D3, blue D4, common leg to G (cathode) or V (anode)
//   OLED        IIO header: SDA A4, SCL A5 (SSD1306 128x64)
//   HX711       DT D8, SCK D9 (if the two are swapped, the program finds out by itself)
//
// Test page commands, one per line:
//   ?          -> starts the readings, answers PETLINGO-UNO common=cathode oled=3C scale=ok cal=no
//   C r g b    -> LED colours, each 0 or 1. Reply: OK C r g b
//   T          -> LED test: red, green, blue, white, off
//   M C | M A  -> common cathode or common anode
//   Z          -> set the scale to zero. Reply: OK Z or ERR Z
//   K <grams>  -> calibrate with a known weight on the scale. Reply: OK K or ERR K
//   P          -> look for the OLED and the scale again, then answer like "?"
// Four times a second, once "?" was received: S w=<grams|raw|x> r=<raw|x> o=<address|x>
//   x = the module does not answer, raw = the scale is not calibrated yet

#include <Wire.h>
#include <EEPROM.h>
#include <U8x8lib.h>

const byte PIN_G = 2, PIN_R = 3, PIN_B = 4;
const unsigned long STEP_MS = 1000;

// ---- What the Raspberry Pi is told (same rules as PetLingo_Uno.ino) ----
const char BOARD_ID[] = "uno1";
const char BOWL_KIND[] = "food";                  // "food" (g) or "water" (ml)
const float STABLE_G = 2.0, MIN_CHANGE_G = 3.0;   // calm for 3 s, then a loss of 3 g is a meal
const float REFILL_G = 15.0, MOVE_BOWL_G = 200.0, BOWL_OFF_G = -30.0;

bool live = false;                                // the test page is listening
float win[6];                                     // one weight every 0.5 s
byte winN = 0, winI = 0;
float bowlRef = 0, bowlNow = 0, totalToday = 0;
bool haveRef = false, bowlOff = false;
float bowlSent = -1000;
unsigned long lastStatus = 0, lastWindow = 0, lastUnstable = 0, lastPi = 0;

U8X8_SSD1306_128X64_NONAME_HW_I2C oled(U8X8_PIN_NONE);
char cameraAddress[16] = "";       // from the Pi, empty = not known
unsigned long lastCamera = 0;

struct Step { const char *name; byte r, g, b; };
const Step STEPS[] = {
  {"RED", 1, 0, 0}, {"GREEN", 0, 1, 0}, {"BLUE", 0, 0, 1}, {"WHITE", 1, 1, 1}, {"OFF", 0, 0, 0},
};
const int STEP_COUNT = sizeof(STEPS) / sizeof(STEPS[0]);

struct Calibration { uint16_t magic; long zero; float perGram; bool anode; } cal;
const uint16_t MAGIC = 0x504C;

byte curR = 0, curG = 0, curB = 0;
int testStep = -1;
unsigned long stepStarted = 0, lastReport = 0, lastOled = 0, lastWeight = 0;
char line[24];
byte lineLen = 0;

byte oledAddr = 0;                 // 0 = not found
byte dt = 8, sck = 9;
bool scaleFound = false;
long rawWeight = 0;

// ---- RGB ----
void show(byte r, byte g, byte b) {
  curR = r; curG = g; curB = b;
  digitalWrite(PIN_R, (r != 0) != cal.anode ? HIGH : LOW);
  digitalWrite(PIN_G, (g != 0) != cal.anode ? HIGH : LOW);
  digitalWrite(PIN_B, (b != 0) != cal.anode ? HIGH : LOW);
}

void startStep(int i) {
  testStep = i;
  stepStarted = millis();
  show(STEPS[i].r, STEPS[i].g, STEPS[i].b);
  Serial.print(F("TEST "));
  Serial.println(STEPS[i].name);
}

// ---- HX711 ----
bool scaleReady(unsigned long ms) {
  unsigned long t = millis();
  while (digitalRead(dt) == HIGH) if (millis() - t > ms) return false;
  return true;
}

long readRaw() {
  long v = 0;
  noInterrupts();                                  // a long high on SCK would switch the HX711 off
  for (byte i = 0; i < 25; i++) {
    digitalWrite(sck, HIGH);
    delayMicroseconds(1);
    if (i < 24) v = (v << 1) | digitalRead(dt);
    digitalWrite(sck, LOW);
    delayMicroseconds(1);
  }
  interrupts();
  if (v & 0x800000L) v |= 0xFF000000L;
  return v;
}

bool tryScale(byte d, byte s) {
  dt = d; sck = s;
  pinMode(dt, INPUT_PULLUP);
  pinMode(sck, OUTPUT);
  digitalWrite(sck, LOW);
  if (!scaleReady(700)) { pinMode(sck, INPUT); return false; }
  rawWeight = readRaw();
  // A pin that is simply stuck low never goes high after a reading.
  if (digitalRead(dt) == LOW || !scaleReady(700)) { pinMode(sck, INPUT); return false; }
  return true;
}

bool averageRaw(long &out) {
  long sum = 0;
  for (byte i = 0; i < 10; i++) {
    if (!scaleReady(300)) return false;
    sum += readRaw() / 10;
  }
  out = sum;
  return true;
}

// ---- OLED ----
void findOled() {
  oledAddr = 0;
  for (byte a = 0x3C; a <= 0x3D; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) { oledAddr = a; break; }
  }
  if (!oledAddr) return;
  oled.setI2CAddress(oledAddr * 2);
  oled.begin();
  Wire.setWireTimeout(5000, true);
  oled.setFont(u8x8_font_chroma48medium8_r);
  oled.clear();
  oled.drawString(0, 0, "PetLingo");
}

void drawLine(byte y, const __FlashStringHelper *label, const char *value) {
  char buf[17];
  strncpy_P(buf, (const char *)label, 16);
  buf[16] = 0;
  byte n = strlen(buf);
  while (*value && n < 16) buf[n++] = *value++;
  while (n < 16) buf[n++] = ' ';
  buf[16] = 0;
  oled.drawString(0, y, buf);
}

void updateOled() {
  char v[14];
  const char *unit = BOWL_KIND[0] == 'w' ? PSTR(" ml") : PSTR(" g");
  if (!scaleFound) strcpy_P(v, PSTR("no scale"));
  else if (cal.perGram != 0) { ltoa(grams(), v, 10); strcat_P(v, unit); }
  else ltoa(rawWeight, v, 10);
  drawLine(2, F("Left  "), v);
  ltoa(lround(totalToday), v, 10);
  strcat_P(v, unit);
  drawLine(4, F("Today "), v);
  v[0] = curR ? 'R' : '-'; v[1] = curG ? 'G' : '-'; v[2] = curB ? 'B' : '-'; v[3] = 0;
  drawLine(6, F("LED  "), v);
  bool camera = cameraAddress[0] && millis() - lastCamera < 60000UL;    // the Pi repeats it
  drawLine(7, camera ? F("") : F("Cam  --"), camera ? cameraAddress : "");
}

// ---- Commands ----
long grams() { return lround((rawWeight - cal.zero) / cal.perGram); }

void identify() {
  Serial.print(F("PETLINGO-UNO common="));
  Serial.print(cal.anode ? F("anode") : F("cathode"));
  Serial.print(F(" oled="));
  if (oledAddr) Serial.print(oledAddr, HEX); else Serial.print('x');
  Serial.print(F(" scale="));
  Serial.print(!scaleFound ? F("x") : dt == 8 ? F("ok") : F("swapped"));
  Serial.print(F(" cal="));
  Serial.println(cal.perGram != 0 ? F("yes") : F("no"));
}

void probe() {
  findOled();
  scaleFound = tryScale(8, 9) || tryScale(9, 8);
  lastWeight = millis();
}

void reply(bool ok) {
  Serial.print(ok ? F("OK ") : F("ERR "));
  Serial.println(line);
}

// ---- JSON for the Raspberry Pi ----
void jsonKind(const char *kind) { Serial.print(F("{\"kind\":\"")); Serial.print(kind); Serial.print('"'); }
void jsonEnd() { Serial.print(F(",\"board\":\"")); Serial.print(BOARD_ID); Serial.println(F("\"}")); }
void jsonKey(const __FlashStringHelper *key) { Serial.print(F(",\"")); Serial.print(key); Serial.print(F("\":")); }
void jsonBool(const __FlashStringHelper *key, bool v) { jsonKey(key); Serial.print(v ? F("true") : F("false")); }

void sendEvent(const __FlashStringHelper *type, const __FlashStringHelper *key = NULL, long v = 0) {
  jsonKind("event");
  jsonKey(F("type")); Serial.print('"'); Serial.print(type); Serial.print('"');
  if (key) { jsonKey(key); Serial.print(v); }
  jsonEnd();
}

void sendIntake(long amount, const __FlashStringHelper *reason) {    // a reason marks it "to be confirmed"
  jsonKind(BOWL_KIND);
  jsonKey(F("value")); Serial.print(amount);
  jsonKey(F("quality")); Serial.print(reason ? F("\"pending\"") : F("\"ok\""));
  jsonKey(F("reasons")); Serial.print('[');
  if (reason) { Serial.print('"'); Serial.print(reason); Serial.print('"'); }
  Serial.print(']');
  jsonEnd();
}

void sendStatus() {
  bool calibrated = cal.perGram != 0;
  jsonKind("status");
  jsonKey(F("uptime")); Serial.print(millis() / 1000);
  jsonBool(F("scale"), scaleFound);
  jsonBool(F("calibrated"), calibrated);
  if (scaleFound && calibrated) { jsonKey(F("bowl")); Serial.print(bowlNow, 1); }
  jsonBool(F("bowlOff"), bowlOff);
  jsonKey(F("total")); Serial.print(lround(totalToday));
  jsonBool(F("oled"), oledAddr != 0);
  jsonEnd();
}

// ---- Bowl weight: what was eaten, refilled or moved ----
void forgetBowl() { haveRef = false; bowlOff = false; winN = 0; }

void judgeBowl(float g) {
  if (!haveRef) {
    if (g < BOWL_OFF_G) return;                    // started without the bowl: wait for it
    haveRef = true; bowlRef = g; return;
  }
  if (g < BOWL_OFF_G) {
    if (!bowlOff) { bowlOff = true; sendEvent(F("bowl_off")); }
    return;
  }
  float less = bowlRef - g;
  if (bowlOff) {
    bowlOff = false;
    sendEvent(F("bowl_on"), F("value"), lround(g));
    if (less >= MIN_CHANGE_G) sendIntake(lround(less), F("移碗"));
    bowlRef = g;
  } else if (less >= MOVE_BOWL_G) {
    sendIntake(lround(less), F("移碗或打翻"));
    bowlRef = g;
  } else if (less >= MIN_CHANGE_G) {
    sendIntake(lround(less), NULL);
    totalToday += less;
    bowlRef = g;
  } else if (less <= -REFILL_G) {
    sendEvent(F("refill"), F("value"), lround(-less));
    bowlRef = g;
  }
}

void updateBowl() {
  if (!scaleFound || cal.perGram == 0) { winN = 0; return; }
  win[winI] = (rawWeight - cal.zero) / cal.perGram;
  winI = (winI + 1) % 6;
  if (winN < 6) { winN++; return; }
  float low = win[0], high = win[0], sum = 0;
  for (byte i = 0; i < 6; i++) { low = min(low, win[i]); high = max(high, win[i]); sum += win[i]; }
  if (high - low >= STABLE_G) { lastUnstable = millis(); return; }
  bowlNow = sum / 6;
  judgeBowl(bowlNow);
  if (!bowlOff && fabs(bowlNow - bowlSent) >= 1.0) {
    bowlSent = bowlNow;
    jsonKind("bowl");
    jsonKey(F("value")); Serial.print(lround(bowlNow));
    jsonEnd();
  }
}

// ---- LED as a state light ----
void updateLight() {
  if (live || testStep >= 0) return;               // the test page decides
  unsigned long now = millis();
  bool eating = lastUnstable && now - lastUnstable < 5000 && !bowlOff;
  bool fault = !scaleFound || bowlOff || now - lastPi > 60000UL;
  byte r = fault, b = !fault && eating, g = !fault && !eating;
  if (r != curR || g != curG || b != curB) show(r, g, b);
}

bool setZero() {
  long v;
  if (!scaleFound || !averageRaw(v)) return false;
  cal.zero = v; EEPROM.put(0, cal); forgetBowl();
  return true;
}

bool calibrate(long known) {
  long v;
  if (!scaleFound || known <= 0 || !averageRaw(v) || labs(v - cal.zero) <= 100) return false;
  cal.perGram = (float)(v - cal.zero) / known; EEPROM.put(0, cal); forgetBowl();
  return true;
}

void handleLine() {
  int r, g, b;
  lastPi = millis();
  if (strcmp(line, "?") == 0) {
    live = true;
    identify();
  } else if (strcmp_P(line, PSTR("TARE")) == 0) {
    sendEvent(setZero() ? F("tared") : F("scale_error"));
  } else if (strncmp_P(line, PSTR("CAL "), 4) == 0) {
    if (!calibrate(atol(line + 4))) sendEvent(F("scale_error"));
    sendStatus();
  } else if (strncmp_P(line, PSTR("CAM "), 4) == 0) {
    bool known = isDigit(line[4]);
    strncpy(cameraAddress, known ? line + 4 : "", sizeof(cameraAddress) - 1);
    lastCamera = millis();
  } else if (strcmp_P(line, PSTR("RESET")) == 0) {
    totalToday = 0;
    sendEvent(F("reset"));
  } else if (strcmp_P(line, PSTR("STATUS")) == 0) {
    sendStatus();
  } else if (strcmp(line, "P") == 0) {
    probe();
    identify();
  } else if (strcmp(line, "T") == 0) {
    startStep(0);
  } else if (strcmp(line, "M A") == 0 || strcmp(line, "M C") == 0) {
    cal.anode = line[2] == 'A';
    EEPROM.put(0, cal);
    show(curR, curG, curB);
    reply(true);
  } else if (strcmp(line, "Z") == 0) {
    reply(setZero());
  } else if (line[0] == 'K' && line[1] == ' ') {
    reply(calibrate(atol(line + 2)));
  } else if (sscanf(line, "C %d %d %d", &r, &g, &b) == 3) {
    testStep = -1;
    show(r != 0, g != 0, b != 0);
    reply(true);
  } else {
    reply(false);
  }
}

void report() {
  Serial.print(F("S w="));
  if (!scaleFound) Serial.print('x');
  else if (cal.perGram != 0) Serial.print(grams());
  else Serial.print(F("raw"));
  Serial.print(F(" r="));
  if (scaleFound) Serial.print(rawWeight); else Serial.print('x');
  Serial.print(F(" o="));
  if (oledAddr) Serial.println(oledAddr, HEX); else Serial.println('x');
}

void setup() {
  EEPROM.get(0, cal);
  if (cal.magic != MAGIC) { cal.magic = MAGIC; cal.zero = 0; cal.perGram = 0; cal.anode = false; }
  pinMode(PIN_R, OUTPUT);
  pinMode(PIN_G, OUTPUT);
  pinMode(PIN_B, OUTPUT);
  show(0, 0, 0);
  Serial.begin(115200);
  Wire.begin();
  Wire.setWireTimeout(5000, true);                 // a loose OLED wire must not freeze the program
  probe();
  identify();
  sendStatus();
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      line[lineLen] = '\0';
      if (lineLen > 0) handleLine();
      lineLen = 0;
    } else if (lineLen < sizeof(line) - 1) {
      line[lineLen++] = c;
    }
  }
  unsigned long now = millis();
  if (testStep >= 0 && now - stepStarted >= STEP_MS) {
    if (testStep + 1 < STEP_COUNT) {
      startStep(testStep + 1);
    } else {
      testStep = -1;
      Serial.println(F("TEST DONE"));
    }
  }
  if (scaleFound && digitalRead(dt) == LOW) {
    rawWeight += (readRaw() - rawWeight) / 2;      // light smoothing
    lastWeight = now;
  } else if (scaleFound && now - lastWeight > 2000) {
    scaleFound = false;                            // unplugged; "P" looks for it again
    forgetBowl();
    sendEvent(F("scale_error"));
  }
  if (live && now - lastReport >= 250) { lastReport = now; report(); }
  if (now - lastWindow >= 500) { lastWindow = now; updateBowl(); updateLight(); }
  if (!scaleFound && !live && now - lastWeight >= 30000UL) probe();    // looks for a scale that came back
  if (now - lastStatus >= 60000UL) { lastStatus = now; sendStatus(); }
  if (oledAddr && now - lastOled >= 500) {
    lastOled = now;
    updateOled();
  }
}
