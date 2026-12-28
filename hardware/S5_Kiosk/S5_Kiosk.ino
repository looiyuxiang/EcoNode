// PlastiCraft - Stage 5: the full demo kiosk
// Scale + IR eye + push arm + nozzle heater + (optional) filament counter.
// Talks to the PlastiCraft kiosk web page over the USB cable (Web Serial).
// Libraries: "HX711" by Bogdan Necula, "ESP32Servo" by Kevin Harrington.
//
// Do S2 (scale number) and S3 (arm angles) first. They are SAVED in the ESP32,
// so there is nothing to copy into this file.
//
// Messages to the web page (one JSON per line):
//   {"t":"live","g":0.4,"temp":89.6,"target":90,"power":9,"m":0,"slot":1,"ir":0,"scale":1,"cal":1,"fault":""}
//   {"t":"bottle","g":18,"ok":true}                  bottle accepted, points = grams
//   {"t":"bottle","g":96,"ok":false,"why":"heavy"}   over 50 g: drink still inside
//   {"t":"stuck"}                                    3 pushes and the bottle is still on the tray
// Commands from the web page or Serial Monitor (end with Enter):
//   open | close | tare | push | heat 90 | heat 0 | reset | real | ping
//   heat 90 = DEMO heat (safe inside the box). Above 100 C needs "real" first
//   (rig OUT of the box, on the tile, you watching). "real" lasts 10 minutes.
//
// If one part fails, the rest keeps working:
//   IR eye broken  -> the scale alone finds the bottle (3 s slower)
//   scale unplugged -> page shows it, heater and page still work

#include "HX711.h"
#include <ESP32Servo.h>
#include <Preferences.h>

// ---------- pins (same as Stages 2-4) ----------
const int HX_DT = 16, HX_SCK = 4;
const int IR_PIN = 27;
const int SERVO_PIN = 13;
const int THERM_PIN = 34;
const int HEAT_PIN = 25;
const int ENC_PIN = 26;          // optional IR speed encoder on the spool

// ---------- your numbers ----------
const float MIN_BOTTLE_G = 5;    // lighter than this = nothing there
const float MAX_EMPTY_G  = 50;   // heavier than this = drink inside (our big empty 100PLUS bottle is about 29-31 g)
const float STEADY_G = 2;        // scale is calm when it moves less than this
const float DRUM_MM = 50;        // spool drum diameter, for the filament counter
const int SLOTS = 20;            // holes in the encoder disc
const unsigned long PAGE_MS = 30000;   // web page must say "ping" at least this often

// ---------- heater numbers ----------
const float R_FIXED = 4700.0, R25 = 100000.0, BETA = 3950.0;
const float BOX_MAX = 100.0;      // demo limit inside the PVC box
const float REAL_MAX = 250.0;     // real filament, OUTSIDE the box only
const float HARD_STOP = 260.0, OVERSHOOT = 25.0;
const float BOX_POWER = 0.35;     // demo heat uses only 35% power, so it can not run away fast
const unsigned long AUTO_OFF_MS = 30UL * 60UL * 1000UL;
const unsigned long REAL_MS = 10UL * 60UL * 1000UL;
const unsigned long RISE_MS = 20000;   // must get 3 C hotter in every 20 s while warming up
const float COLD_MAX_S = 40;      // cold start: longest heating while the thermistor number is still stuck low

float target = 0, tempC = 25, integ = 0;
String fault = "";
bool realMode = false, reached = false;
unsigned long realT = 0, heatCmdT = 0, riseT = 0, offT = 0, ctrlT = 0;
float riseFrom = 0, offFrom = 0;
bool atFloor = false;             // reading is stuck at its lowest number: cold block OR unplugged thermistor
bool coldOK = true;               // true = block was cold, so the long first window is allowed
float coldS = 0, floorOffS = 0, warmS = 0;   // seconds: heated while stuck low / off and stuck low / reading OK

// The heater pin is switched by a small timer (1 s window), not by loop().
// If loop() ever gets stuck for 2 s, the timer turns the heater OFF.
volatile float duty = 0;          // 0..1 heater power
volatile unsigned long beatT = 0;
void heaterTick(void *) {
  static int k = 0;
  k = (k + 1) % 50;
  bool alive = millis() - beatT < 2000;
  digitalWrite(HEAT_PIN, alive && k < (int)(duty * 50 + 0.5) ? HIGH : LOW);
}
void startHeaterTimer() {
  pinMode(HEAT_PIN, OUTPUT); digitalWrite(HEAT_PIN, LOW);
  analogSetPinAttenuation(THERM_PIN, ADC_11db);
  esp_timer_create_args_t a = {};
  a.callback = heaterTick; a.name = "heater";
  esp_timer_handle_t h;
  esp_timer_create(&a, &h);
  esp_timer_start_periodic(h, 20000);   // every 20 ms
}

// The ESP32 can not read above about 3.1 V, so while the block is cool the number
// is stuck at its lowest value (about -15 C on a chip with no factory ADC number).
// An UNPLUGGED thermistor looks the same. So a cold start gets one window of
// COLD_MAX_S at low power. If the number still has not moved, the heater stops.
float readTempC() {
  long sum = 0;
  static int calOK = -1;               // some ESP32 chips have no factory ADC number: then use a formula
  if (calOK < 0) calOK = analogReadMilliVolts(THERM_PIN) > 0 ? 1 : 0;
  for (int i = 0; i < 16; i++) sum += calOK ? analogReadMilliVolts(THERM_PIN) : analogRead(THERM_PIN) * 0.8056 + 142;
  float mv = sum / 16.0;
  atFloor = calOK ? analogRead(THERM_PIN) >= 4090 : mv >= 3280;
  if (mv > 3280) mv = 3280;
  if (mv < 20) return 999;             // thermistor wires touching
  float r = R_FIXED * mv / (3300.0 - mv);
  return 1.0 / (1.0 / 298.15 + log(r / R25) / BETA) - 273.15;
}

void stopHeater(const char *why) {
  target = 0; duty = 0; integ = 0;
  digitalWrite(HEAT_PIN, LOW);
  if (fault.length() == 0) { fault = why; Serial.print("SAFETY STOP: "); Serial.println(why); }
}

void setTarget(float v) {
  target = max(v, 0.0f); integ = 0; reached = false;
  heatCmdT = riseT = millis(); riseFrom = tempC;
}

void runHeater() {
  unsigned long now = millis();
  beatT = now;
  if (now - ctrlT < 100) return;
  float dt = min((now - ctrlT) / 1000.0, 1.0);
  ctrlT = now;
  tempC += (readTempC() - tempC) * 0.4;      // light smoothing
  if (realMode && now - realT > REAL_MS) { realMode = false; if (target > BOX_MAX) setTarget(0); }

  // ---- safety cut-offs ----
  if (tempC >= HARD_STOP) stopHeater("too hot, or thermistor wires touching");
  if (target > 0) {
    if (tempC <= target + 5) reached = true;   // cooling down to a lower target is not a fault
    if (reached && tempC > target + OVERSHOOT) stopHeater("more than 25 C above the target");
    if (now - heatCmdT > AUTO_OFF_MS) stopHeater("auto-off after 30 min");
  }
  // Cold start. Typing the target again does NOT give more time: coldS only goes
  // back to 0 after 2 s of good readings, or slowly (4x slower) while the heater is off.
  warmS = atFloor ? 0 : warmS + dt;
  floorOffS = (atFloor && duty <= 0) ? floorOffS + dt : 0;
  if (!atFloor) coldOK = false;
  else if (floorOffS > 20) coldOK = true;
  if (warmS > 2) coldS = 0;
  else if (duty <= 0) coldS = max(coldS - dt / 4, 0.0f);
  else if (atFloor) coldS += dt;
  if (target > 0 && atFloor && coldS > COLD_MAX_S) stopHeater("temperature not rising: check thermistor and 12 V, then wait 3 min");
  if (target > 0 && tempC < target - 20 && !(atFloor && coldOK)) {
    if (now - riseT > RISE_MS) {
      if (tempC - riseFrom < 3) stopHeater("temperature not rising: check thermistor and 12 V");
      riseT = now; riseFrom = tempC;
    }
  } else { riseT = now; riseFrom = tempC; }
  if (target == 0 && tempC > 50) {             // should be off but still getting hotter
    if (now - offT > 30000) {
      if (tempC - offFrom > 10) { fault = ""; stopHeater("heater ON by itself: UNPLUG 12 V NOW"); }
      offT = now; offFrom = tempC;
    }
  } else { offT = now; offFrom = tempC; }

  // ---- power ----
  if (target <= 0) { duty = 0; return; }
  float cap = (target > BOX_MAX && !atFloor) ? 1.0 : BOX_POWER;   // low power until the thermistor number moves
  float e = target - tempC;
  if (fabs(e) < 12) integ = constrain(integ + e * 0.0008 * dt, -0.15, 0.30);
  duty = e > 40 ? cap : constrain((target - 30) * 0.0014 + e * 0.02 + integ, 0.0, (double)cap);
}

HX711 scale;
Servo gate;
Preferences mem;

// ---------- scale: reads one sample at a time, never waits ----------
float CAL = 0, grams = 0;
double zeroRaw = 0;
const int N = 8;
long buf[N]; int nBuf = 0, iBuf = 0;
bool scaleOK = false, wantTare = true;
unsigned long sampleT = 0, steadyT = 0;

void readScale() {
  unsigned long now = millis();
  if (!scale.is_ready()) {
    if (now - sampleT > 1000) { scaleOK = false; grams = 0; nBuf = 0; steadyT = now; }
    return;
  }
  sampleT = now;
  buf[iBuf] = scale.read(); iBuf = (iBuf + 1) % N; if (nBuf < N) nBuf++;
  if (nBuf < N) { steadyT = now; return; }
  scaleOK = true;
  double sum = 0; long lo = buf[0], hi = buf[0];
  for (int i = 0; i < N; i++) { sum += buf[i]; lo = min(lo, buf[i]); hi = max(hi, buf[i]); }
  double avg = sum / N;
  if (CAL == 0) { steadyT = now; grams = 0; return; }        // not calibrated: do S2 first
  if ((hi - lo) / fabs(CAL) > STEADY_G) steadyT = now;
  if (wantTare && now - steadyT > 300) { zeroRaw = avg; wantTare = false; }
  grams = wantTare ? 0 : (avg - zeroRaw) / CAL;
  // slow zero: a warm box makes the empty scale creep by a few grams
  if (now - steadyT > 1000) {
    if (fabs(grams) < 3) zeroRaw += (avg - zeroRaw) * 0.02;
    else if (grams < -3 && now - steadyT > 3000) zeroRaw = avg;
  }
}
bool steady() { return scaleOK && millis() - steadyT > 800; }

// ---------- arm: moves 1 degree at a time, never waits ----------
int restA = 90, pushA = 45, armA = 90, armTo = 90;
unsigned long armT = 0;
void runArm() {
  if (armA != armTo && millis() - armT >= 12) {
    armT = millis();
    armA += armTo > armA ? 1 : -1;
    gate.write(armA);
  }
}

// ---------- bottle steps ----------
enum { IDLE, SETTLE, PUSH_OUT, PUSH_BACK, CHECK, WAIT_REMOVE, COOLDOWN } st = IDLE;
unsigned long stT = 0, liveT = 0;
int pushes = 0;
bool wasHeavy = false;
bool slotOpen = true;            // works alone; the web page sends open/close
void to(int s) { st = (decltype(st))s; stT = millis(); }

void sendBottle(float g, bool ok, const char *why) {
  Serial.print("{\"t\":\"bottle\",\"g\":"); Serial.print((int)round(g));
  Serial.print(",\"ok\":"); Serial.print(ok ? "true" : "false");
  if (!ok) { Serial.print(",\"why\":\""); Serial.print(why); Serial.print("\""); }
  Serial.println("}");
}

void runBottle(bool seen) {
  unsigned long in = millis() - stT;
  switch (st) {
    case IDLE:
      if (slotOpen && scaleOK && grams > MIN_BOTTLE_G) to(SETTLE);
      break;
    case SETTLE:                       // hand gone, bottle fully in, scale calm
      if (grams < MIN_BOTTLE_G) { to(IDLE); break; }
      if (!steady() || in < 1200) break;
      if (!seen && in < 3000) break;   // IR eye should see the cap; if not, go on after 3 s
      if (grams > MAX_EMPTY_G && in < 4000) break;   // maybe a hand still pushing: wait
      if (grams > MAX_EMPTY_G) { sendBottle(grams, false, "heavy"); wasHeavy = true; to(WAIT_REMOVE); }
      else { sendBottle(grams, true, ""); wasHeavy = false; pushes = 1; armTo = pushA; to(PUSH_OUT); }
      break;
    case PUSH_OUT:
      if (armA != armTo) stT = millis();
      else if (in > 300) { armTo = restA; to(PUSH_BACK); }
      break;
    case PUSH_BACK:
      if (armA == armTo) to(CHECK);
      break;
    case CHECK:                        // is the tray really empty?
      if (in < 1200) break;
      if (grams < MIN_BOTTLE_G) to(COOLDOWN);
      else if (!steady() && in < 5000) break;
      else if (pushes < 3) { pushes++; armTo = pushA; to(PUSH_OUT); }
      else { Serial.println("{\"t\":\"stuck\"}"); to(WAIT_REMOVE); }
      break;
    case WAIT_REMOVE:                  // someone takes the bottle off the tray
      if (scaleOK && grams < MIN_BOTTLE_G) to(COOLDOWN);
      else if (wasHeavy && steady() && grams < MAX_EMPTY_G) to(SETTLE);   // it was a hand, not a drink
      break;
    case COOLDOWN:
      if (in > 1000) to(IDLE);
      break;
  }
}

// ---------- optional filament counter ----------
volatile unsigned long pulses = 0;
void IRAM_ATTR onPulse() { pulses = pulses + 1; }

bool pageSeen = false;
unsigned long pageT = 0;

void sendLive(bool seen) {
  float m = (pulses / (float)SLOTS) * 3.14159 * DRUM_MM / 1000.0;
  Serial.print("{\"t\":\"live\",\"g\":"); Serial.print(grams, 1);
  Serial.print(",\"temp\":"); Serial.print(tempC, 1);
  Serial.print(",\"target\":"); Serial.print(target, 0);
  Serial.print(",\"power\":"); Serial.print(duty * 100, 0);
  Serial.print(",\"m\":"); Serial.print(m, 2);
  Serial.print(",\"slot\":"); Serial.print(slotOpen ? 1 : 0);
  Serial.print(",\"ir\":"); Serial.print(seen ? 1 : 0);
  Serial.print(",\"scale\":"); Serial.print(scaleOK ? 1 : 0);
  Serial.print(",\"cal\":"); Serial.print(CAL != 0 ? 1 : 0);
  Serial.print(",\"real\":"); Serial.print(realMode ? 1 : 0);
  Serial.print(",\"fault\":\""); Serial.print(fault); Serial.println("\"}");
}

void handleCommand(String s) {
  s.trim();
  if (s == "ping") { pageSeen = true; pageT = millis(); return; }
  if (s == "real") { realMode = true; realT = millis(); return; }
  if (s == "open") slotOpen = true;
  else if (s == "close") slotOpen = false;
  else if (s == "tare") { wantTare = true; if (st == WAIT_REMOVE) to(COOLDOWN); }
  else if (s == "push") { if (st == IDLE || st == WAIT_REMOVE) { pushes = 3; armTo = pushA; to(PUSH_OUT); } }
  else if (s == "reset") fault = "";
  else if (s.startsWith("heat")) {
    float v = s.substring(4).toFloat();
    float lim = realMode ? REAL_MAX : BOX_MAX;
    if (v <= 0) setTarget(0);
    else if (fault.length() == 0 && v <= lim) setTarget(v);
  }
}

void setup() {
  startHeaterTimer();                 // first line: heater pin LOW
  Serial.begin(115200);
  Serial.setTimeout(50);
  mem.begin("kiosk", true);
  CAL = mem.getFloat("cal", 0);
  restA = mem.getInt("rest", 90);
  pushA = mem.getInt("push", 45);
  mem.end();
  pinMode(IR_PIN, INPUT);
  pinMode(ENC_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(ENC_PIN), onPulse, FALLING);
  armA = armTo = restA;
  gate.attach(SERVO_PIN, 500, 2500);
  gate.write(armA);
  scale.begin(HX_DT, HX_SCK);
  tempC = readTempC();
  offFrom = tempC; offT = millis();   // start the "heater ON by itself" check from the real first reading
}

void loop() {
  runHeater();
  if (target > 0 && pageSeen && millis() - pageT > PAGE_MS) stopHeater("web page stopped talking");
  if (Serial.available()) handleCommand(Serial.readStringUntil('\n'));
  bool seen = digitalRead(IR_PIN) == LOW;
  readScale();
  runArm();
  runBottle(seen);
  if (millis() - liveT >= 500) { liveT = millis(); sendLive(seen); }
  delay(2);
}
