// PlastiCraft - Stage 2: the scale (load cell + HX711)
// Library needed: "HX711" by Bogdan Necula (Library Manager).
//
// How to use:
// 1. Keep the scale EMPTY, upload, open Serial Monitor (115200, "Newline").
// 2. Put something with a known weight on the scale (example: 1 kg sugar pack).
// 3. Type its weight in grams (example: 1000) and press Enter.
//    The ESP32 SAVES the number by itself. S5_Kiosk reads it. Nothing to copy.
// 4. Take the pack off. Type t + Enter to set the empty scale to 0 g.
// 5. Small check: five 50 sen coins (new gold ones) = 28.3 g (5 x 5.66 g).
// 6. Put an empty 500 ml bottle on: it says OK (5-50 g) or TOO HEAVY (over 50 g).

#include "HX711.h"
#include <Preferences.h>

const float MAX_EMPTY_G = 50;   // same limit as S5 (our big empty 100PLUS bottle is about 29-31 g)

const int HX_DT  = 16;   // HX711 DT  -> ESP32 GPIO16
const int HX_SCK = 4;    // HX711 SCK -> ESP32 GPIO4

float CAL = 0;           // 0 = not calibrated yet. Loaded from the ESP32 memory.

HX711 scale;
Preferences mem;

void setup() {
  Serial.begin(115200);
  delay(500);
  mem.begin("kiosk", false);
  CAL = mem.getFloat("cal", 0);
  scale.begin(HX_DT, HX_SCK);
  while (!scale.wait_ready_timeout(2000)) {
    Serial.println("HX711 not found. Check the 4 wires: VCC, GND, DT, SCK.");
  }
  scale.set_scale(CAL == 0 ? 1.0 : CAL);
  scale.tare(20);                      // empty scale = 0
  Serial.println("Scale ready. Empty scale is now 0.");
  if (CAL == 0) Serial.println("Not calibrated yet: put a known weight on, then type its grams.");
  else { Serial.print("Saved CAL = "); Serial.println(CAL, 2); }
}

void loop() {
  if (!scale.wait_ready_timeout(1000)) {
    Serial.println("HX711 not ready. Check wiring.");
    return;
  }
  if (Serial.available()) {
    String s = Serial.readStringUntil('\n');
    s.trim();
    if (s == "t") {
      scale.tare(20);
      Serial.println("Tare done: scale is 0 g again.");
    } else if (s.toFloat() > 0) {
      float known = s.toFloat();
      scale.set_scale(1.0);
      float c = scale.get_units(20) / known;   // raw counts for 1 gram
      if (fabs(c) < 20) {                      // a 5 kg cell gives a few hundred
        Serial.println("Almost no change seen. Is the weight on the tray? Are the 4 cell wires OK?");
        scale.set_scale(CAL == 0 ? 1.0 : CAL);
      } else {
        CAL = c;
        scale.set_scale(CAL);
        mem.putFloat("cal", CAL);
        Serial.print("CAL = "); Serial.print(CAL, 2);
        Serial.println("  SAVED. Write it in your test log too.");
        if (CAL < 0) Serial.println("(Minus is OK: white and green are swapped, the code fixes it.)");
      }
    }
  }

  float g = scale.get_units(5);
  if (CAL == 0) { Serial.println("Not calibrated yet: put a known weight on, then type its grams."); delay(1000); return; }
  Serial.print("Weight: ");
  Serial.print(g, 1);
  Serial.print(" g");
  if (g > MAX_EMPTY_G) Serial.println("   TOO HEAVY: drink inside? (kiosk will hand it back)");
  else if (g > 5) Serial.println("   OK bottle: points = grams");
  else Serial.println();
  delay(300);
}
