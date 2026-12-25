// PetLingo RGB LED controller for Arduino Uno
//
// Wiring: green = pin 2, red = pin 3, blue = pin 4
// (each colour leg through a 220-330 ohm resistor).
// Pins 2 and 4 have no PWM on an Uno, so each colour is only on or off.
//
// Serial, 115200 baud, one command per line:
//   ?          -> PETLINGO-RGB pins=G2,R3,B4 common=cathode
//   C r g b    -> set colours, each 0 or 1. Reply: OK C r g b
//   T          -> test: red, green, blue, white, off. One "TEST <name>" line per step, then "TEST DONE"
//   M C | M A  -> common cathode (common leg to GND) or common anode (common leg to 5V)

const byte PIN_G = 2;
const byte PIN_R = 3;
const byte PIN_B = 4;
const unsigned long STEP_MS = 1000;

struct Step { const char *name; byte r, g, b; };
const Step STEPS[] = {
  {"RED", 1, 0, 0}, {"GREEN", 0, 1, 0}, {"BLUE", 0, 0, 1}, {"WHITE", 1, 1, 1}, {"OFF", 0, 0, 0},
};
const int STEP_COUNT = sizeof(STEPS) / sizeof(STEPS[0]);

bool commonAnode = false;
byte curR = 0, curG = 0, curB = 0;
int testStep = -1;            // -1 = no test running
unsigned long stepStarted = 0;
char line[24];
byte lineLen = 0;

void show(byte r, byte g, byte b) {
  curR = r; curG = g; curB = b;
  digitalWrite(PIN_R, (r != 0) != commonAnode ? HIGH : LOW);
  digitalWrite(PIN_G, (g != 0) != commonAnode ? HIGH : LOW);
  digitalWrite(PIN_B, (b != 0) != commonAnode ? HIGH : LOW);
}

void startStep(int i) {
  testStep = i;
  stepStarted = millis();
  show(STEPS[i].r, STEPS[i].g, STEPS[i].b);
  Serial.print(F("TEST "));
  Serial.println(STEPS[i].name);
}

void identify() {
  Serial.print(F("PETLINGO-RGB pins=G2,R3,B4 common="));
  Serial.println(commonAnode ? F("anode") : F("cathode"));
}

void handleLine() {
  int r, g, b;
  if (strcmp(line, "?") == 0) {
    identify();
  } else if (strcmp(line, "T") == 0) {
    startStep(0);
  } else if (strcmp(line, "M A") == 0 || strcmp(line, "M C") == 0) {
    commonAnode = line[2] == 'A';
    show(curR, curG, curB);
    Serial.print(F("OK "));
    Serial.println(line);
  } else if (sscanf(line, "C %d %d %d", &r, &g, &b) == 3) {
    testStep = -1;
    show(r != 0, g != 0, b != 0);
    Serial.print(F("OK C "));
    Serial.print(curR); Serial.print(' ');
    Serial.print(curG); Serial.print(' ');
    Serial.println(curB);
  } else {
    Serial.print(F("ERR "));
    Serial.println(line);
  }
}

void setup() {
  pinMode(PIN_R, OUTPUT);
  pinMode(PIN_G, OUTPUT);
  pinMode(PIN_B, OUTPUT);
  show(0, 0, 0);
  Serial.begin(115200);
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
  if (testStep >= 0 && millis() - stepStarted >= STEP_MS) {
    if (testStep + 1 < STEP_COUNT) {
      startStep(testStep + 1);
    } else {
      testStep = -1;
      Serial.println(F("TEST DONE"));
    }
  }
}
