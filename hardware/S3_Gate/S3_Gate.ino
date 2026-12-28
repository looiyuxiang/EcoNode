// PlastiCraft - Stage 3: bottle sensor (FC-51) + push arm servo (MG995)
// Library needed: "ESP32Servo" by Kevin Harrington (Library Manager).
//
// Upload this FIRST, with NO arm on the servo. The servo turns to its rest angle.
// Then unplug the 5 V, put the arm on pointing LEFT along the front, plug in again.
//
// Serial Monitor (115200, "Newline"):
//   a number (0-180) -> the arm moves there slowly
//   rest             -> save this angle as "arm resting along the front"
//   push             -> save this angle as "bottle pushed off the tray"
//   go               -> do one push
//   auto             -> push each time the IR eye sees something (auto again = stop)
// The two angles stay saved in the ESP32. S5_Kiosk uses them.
// Rest to push is only about 45 degrees. A 90 degree swing hits the bottle
// that already lies at the back.

#include <ESP32Servo.h>
#include <Preferences.h>

const int IR_PIN    = 27;  // FC-51 OUT -> GPIO27 (LOW = something in front)
const int SERVO_PIN = 13;  // MG995 orange/yellow wire -> GPIO13

int restA = 90, pushA = 45, angle = 90;
bool autoPush = false, lastSeen = false;

Servo gate;
Preferences mem;

void moveTo(int to) {                  // slow and smooth
  to = constrain(to, 0, 180);
  while (angle != to) {
    angle += to > angle ? 1 : -1;
    gate.write(angle);
    delay(12);
  }
}

void pushOnce() {
  Serial.println("Arm: push");
  moveTo(pushA); delay(300);
  moveTo(restA);
  Serial.println("Arm: back");
}

void setup() {
  Serial.begin(115200);
  Serial.setTimeout(50);
  mem.begin("kiosk", false);
  restA = mem.getInt("rest", 90);
  pushA = mem.getInt("push", 45);
  angle = restA;
  pinMode(IR_PIN, INPUT);
  gate.attach(SERVO_PIN, 500, 2500);   // MG995 180-degree pulse range
  gate.write(angle);
  Serial.printf("Arm test ready. rest = %d, push = %d\n", restA, pushA);
  Serial.println("Type: a number 0-180, rest, push, go, or auto");
}

void loop() {
  bool seen = digitalRead(IR_PIN) == LOW;
  if (seen != lastSeen) {
    lastSeen = seen;
    Serial.println(seen ? "IR eye: bottle seen!" : "IR eye: nothing");
    if (seen && autoPush) { delay(1000); pushOnce(); }
  }
  if (Serial.available()) {
    String s = Serial.readStringUntil('\n');
    s.trim();
    if (s == "rest") { restA = angle; mem.putInt("rest", restA); Serial.printf("Saved rest = %d\n", restA); }
    else if (s == "push") { pushA = angle; mem.putInt("push", pushA); Serial.printf("Saved push = %d\n", pushA); }
    else if (s == "go") pushOnce();
    else if (s == "auto") { autoPush = !autoPush; Serial.println(autoPush ? "Auto push ON" : "Auto push OFF"); }
    else if (s.length() && isDigit(s[0])) { moveTo(s.toInt()); Serial.printf("Arm at %d\n", angle); }
  }
  delay(30);
}
