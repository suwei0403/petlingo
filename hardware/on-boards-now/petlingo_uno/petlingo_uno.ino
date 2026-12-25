// PetLingo: RGB LED, ultrasonic sensor, OLED and HX711 scale together on one Arduino Uno.
// Library needed: U8g2. A missing module never stops the others.
//
// Wiring (sensor shield):
//   RGB LED     green D2, red D3, blue D4, common leg to G (cathode) or V (anode)
//   Ultrasonic  URF header: Trig A2, Echo A3
//   OLED        IIO header: SDA A4, SCL A5 (SSD1306 128x64)
//   Camera      D10 signal <- AMB82-MINI pin 21 (3.3 V messages), G <-> camera GND. Never 5 V to the camera.
//   HX711       DT D8, SCK D9 (if the two are swapped, the program finds out by itself)
//
// Serial, 115200 baud, one command per line:
//   ?          -> PETLINGO-UNO common=cathode oled=3C scale=ok cal=no
//   C r g b    -> LED colours, each 0 or 1. Reply: OK C r g b
//   T          -> LED test: red, green, blue, white, off
//   M C | M A  -> common cathode or common anode
//   Z          -> set the scale to zero. Reply: OK Z or ERR Z
//   K <grams>  -> calibrate with a known weight on the scale. Reply: OK K or ERR K
//   P          -> look for the OLED and the scale again, then answer like "?"
// Four times a second: S d=<mm|far|x> w=<grams|raw|x> r=<raw|x> o=<address|x>
// Camera messages are passed on as they arrive: CAM ip=<address|none> fps=<n>
//   x = the module does not answer, raw = the scale is not calibrated yet

#include <Wire.h>
#include <EEPROM.h>
#include <U8x8lib.h>
#include <SoftwareSerial.h>

const byte PIN_G = 2, PIN_R = 3, PIN_B = 4;
const byte PIN_TRIG = A2, PIN_ECHO = A3;
const byte PIN_CAM = 10, PIN_UNUSED = 11;         // messages come in only, D11 stays free of wires
const unsigned long STEP_MS = 1000;

U8X8_SSD1306_128X64_NONAME_HW_I2C oled(U8X8_PIN_NONE);
SoftwareSerial camera(PIN_CAM, PIN_UNUSED);
char camLine[48];
byte camLen = 0;
unsigned long lastCamera = 0;      // when the last good message arrived, 0 = never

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
long distanceMm = -2;              // -1 = nothing in range, -2 = no answer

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

// ---- Ultrasonic ----
long readDistance() {
  if (digitalRead(PIN_ECHO) == HIGH) return -2;    // the pull-up wins when nothing is connected
  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  unsigned long t = micros();
  while (digitalRead(PIN_ECHO) == LOW) if (micros() - t > 5000) return -2;
  t = micros();
  while (digitalRead(PIN_ECHO) == HIGH) if (micros() - t > 25000) return -1;
  return (micros() - t) * 10 / 58;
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
  if (distanceMm >= 0) { ltoa(distanceMm / 10, v, 10); strcat_P(v, PSTR(" cm")); }
  else strcpy_P(v, distanceMm == -1 ? PSTR("far") : PSTR("no sensor"));
  drawLine(2, F("Dist "), v);
  if (!scaleFound) strcpy_P(v, PSTR("no scale"));
  else if (cal.perGram != 0) { ltoa(grams(), v, 10); strcat_P(v, PSTR(" g")); }
  else ltoa(rawWeight, v, 10);
  drawLine(4, F("Wt   "), v);
  v[0] = curR ? 'R' : '-'; v[1] = curG ? 'G' : '-'; v[2] = curB ? 'B' : '-'; v[3] = 0;
  drawLine(6, F("LED  "), v);
  strcpy_P(v, lastCamera && millis() - lastCamera < 10000 ? PSTR("ok") : PSTR("--"));
  drawLine(7, F("Cam  "), v);
}

// ---- Camera messages, "text*checksum" ----
void readCamera() {
  while (camera.available()) {
    char c = camera.read();
    if (c != '\n') {
      if (camLen < sizeof(camLine) - 1) camLine[camLen++] = c;
      continue;
    }
    camLine[camLen] = 0;
    camLen = 0;
    char *star = strrchr(camLine, '*');
    if (!star) continue;
    *star = 0;
    byte sum = 0;
    for (char *p = camLine; *p; p++) sum ^= (byte)*p;
    if (sum != strtoul(star + 1, NULL, 16) || strncmp_P(camLine, PSTR("CAM "), 4) != 0) continue;
    lastCamera = millis();
    Serial.println(camLine);
  }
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

void handleLine() {
  int r, g, b;
  long v;
  if (strcmp(line, "?") == 0) {
    identify();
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
    bool ok = scaleFound && averageRaw(v);
    if (ok) { cal.zero = v; EEPROM.put(0, cal); }
    reply(ok);
  } else if (line[0] == 'K' && line[1] == ' ') {
    long known = atol(line + 2);
    bool ok = scaleFound && known > 0 && averageRaw(v) && labs(v - cal.zero) > 100;
    if (ok) { cal.perGram = (float)(v - cal.zero) / known; EEPROM.put(0, cal); }
    reply(ok);
  } else if (sscanf(line, "C %d %d %d", &r, &g, &b) == 3) {
    testStep = -1;
    show(r != 0, g != 0, b != 0);
    reply(true);
  } else {
    reply(false);
  }
}

void report() {
  Serial.print(F("S d="));
  if (distanceMm >= 0) Serial.print(distanceMm);
  else Serial.print(distanceMm == -1 ? F("far") : F("x"));
  Serial.print(F(" w="));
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
  pinMode(PIN_TRIG, OUTPUT);
  pinMode(PIN_ECHO, INPUT_PULLUP);
  Serial.begin(115200);
  camera.begin(9600);
  Wire.begin();
  Wire.setWireTimeout(5000, true);                 // a loose OLED wire must not freeze the program
  probe();
  identify();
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
  readCamera();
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
  }
  if (now - lastReport >= 250 && camLen == 0) {      // measuring would garble a message that is arriving
    lastReport = now;
    distanceMm = readDistance();
    report();
  }
  if (oledAddr && now - lastOled >= 500) {
    lastOled = now;
    updateOled();
  }
}
