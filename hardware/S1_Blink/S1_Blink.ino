// PlastiCraft - Stage 1: is my ESP32 alive?
// The small blue light on the board blinks once per second,
// and the Serial Monitor prints "Hello from PlastiCraft".

const int LED = 2;   // built-in blue LED on most ESP32 boards

void setup() {
  Serial.begin(115200);
  pinMode(LED, OUTPUT);
}

void loop() {
  digitalWrite(LED, HIGH);
  Serial.println("Hello from PlastiCraft");
  delay(500);
  digitalWrite(LED, LOW);
  delay(500);
}
