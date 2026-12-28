// PlastiCraft - Stage 4: nozzle heater (thermistor + MOSFET module)
// No extra library needed.
// Serial Monitor (115200, "Newline"):
//   90   + Enter -> heat to 90 C (DEMO mode, 35% power, safe inside the PVC box)
//   0    + Enter -> heater OFF
//   r    + Enter -> clear a safety stop
//   real + Enter -> allow up to 250 C for 10 minutes.
//                   ONLY with the hot rig OUT of the box, on the tile, and you watching.
//
// The heater turns OFF by itself when: over 100 C without "real" (asked), over 260 C,
// more than 25 C above the target, thermistor wires touch, temperature does not rise
// for 20 s (40 s from a cold start; thermistor out or unplugged), 30 minutes passed,
// or the program gets stuck.
// PVC gets soft at about 70-80 C, so the heater block must never touch PVC.

const int THERM_PIN = 34;   // thermistor divider middle point -> GPIO34
const int HEAT_PIN  = 25;   // MOSFET module TRIG/PWM -> GPIO25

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

unsigned long lastPrint = 0;

void setup() {
  startHeaterTimer();                 // first line: heater pin LOW
  Serial.begin(115200);
  Serial.setTimeout(50);
  tempC = readTempC();
  offFrom = tempC; offT = millis();   // start the "heater ON by itself" check from the real first reading
  Serial.println("Heater test ready. Heater is OFF.");
  Serial.println("Type 90 for the demo heat, 0 to stop.");
}

void loop() {
  runHeater();
  if (Serial.available()) {
    String s = Serial.readStringUntil('\n');
    s.trim();
    if (s == "r") { fault = ""; Serial.println("Safety stop cleared."); }
    else if (s == "real") {
      realMode = true; realT = millis();
      Serial.println("REAL mode for 10 min: up to 250 C. Rig must be OUT of the box, on the tile.");
    }
    else if (s.length() && isDigit(s[0])) {
      float v = s.toFloat();
      float lim = realMode ? REAL_MAX : BOX_MAX;
      if (v > 0 && fault.length()) Serial.println("Clear the safety stop first: type r");
      else if (v > lim) {
        Serial.print("Too high. Max now is "); Serial.print(lim, 0);
        Serial.println(realMode ? " C." : " C (box limit). Type real first, only outside the box.");
      } else { setTarget(v); Serial.print("Target = "); Serial.println(target); }
    }
  }
  if (millis() - lastPrint >= 1000) {
    lastPrint = millis();
    Serial.print("Temp: "); Serial.print(tempC, 1);
    Serial.print(" C  Target: "); Serial.print(target, 0);
    Serial.print("  Power: "); Serial.print(duty * 100, 0); Serial.print("%");
    if (realMode) Serial.print("  REAL");
    if (fault.length()) { Serial.print("  STOPPED: "); Serial.print(fault); }
    Serial.println();
  }
  delay(5);
}
