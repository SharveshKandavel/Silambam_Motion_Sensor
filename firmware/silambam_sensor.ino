// ============================================================
//  SILAMBAM MOTION SENSOR — Arduino Nano Firmware
//  Hardware : Arduino Nano + MPU-6050 (I2C) + HC-06 (UART)
//  Author   : Sharvesh
//  Sampling : 200 Hz  |  BT stream: JSON over SoftwareSerial
// ============================================================

#include <Wire.h>
#include <SoftwareSerial.h>
#include <math.h>

// ── HC-06 Bluetooth (SoftwareSerial) ─────────────────────
#define BT_RX_PIN  4
#define BT_TX_PIN  5
SoftwareSerial bluetooth(BT_RX_PIN, BT_TX_PIN);

// ── MPU-6050 Registers ────────────────────────────────────
#define MPU_ADDR         0x68
#define REG_PWR_MGMT_1   0x6B
#define REG_SMPLRT_DIV   0x19
#define REG_CONFIG       0x1A
#define REG_GYRO_CONFIG  0x1B
#define REG_ACCEL_CONFIG 0x1C
#define REG_ACCEL_XOUT_H 0x3B
#define REG_GYRO_XOUT_H  0x43
#define REG_TEMP_OUT_H   0x41

// ── Sensor Scales ─────────────────────────────────────────
// Gyro  : ±2000 °/s  → 16.4 LSB/(°/s)
// Accel : ±8 g        →  4096 LSB/g
#define GYRO_SCALE   16.4f
#define ACCEL_SCALE  4096.0f

// ── Swing Detection Thresholds ───────────────────────────
#define SWING_GYRO_THRESHOLD   300.0f   // °/s — minimum for a valid strike
#define SLOW_SWING_THRESHOLD   255.0f   // °/s — 15% below reference = "slow"
#define REFERENCE_SPEED        300.0f   // °/s — calibrated reference swing
#define SWING_COOLDOWN_MS      400      // ms  — debounce between swings
#define SAMPLE_INTERVAL_US     5000     // µs  — 200 Hz

// ── Session State ─────────────────────────────────────────
struct SwingEvent {
  float peakGyroMag;    // Peak angular velocity magnitude (°/s)
  float score;          // 0–100
  bool  isSlow;
  char  technique[12];  // "STRIKE","SPIN","BLOCK"
};

uint32_t swingCount     = 0;
uint32_t slowSwingCount = 0;
float    sessionAvgScore = 0.0f;
float    scoreAccum      = 0.0f;

// ── Raw sensor buffers ────────────────────────────────────
int16_t rawAx, rawAy, rawAz;
int16_t rawGx, rawGy, rawGz;
int16_t rawTemp;

// ── Swing tracking ────────────────────────────────────────
float    peakMag         = 0.0f;
bool     inSwing         = false;
uint32_t swingStartMs    = 0;
uint32_t lastSwingEndMs  = 0;

// ── Timing ────────────────────────────────────────────────
uint32_t lastSampleUs    = 0;
uint32_t lastBTSendMs    = 0;
#define  BT_SEND_INTERVAL_MS  50   // ~20 packets/s to BT

// ─────────────────────────────────────────────────────────
void mpuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(val);
  Wire.endTransmission();
}

void mpuInit() {
  Wire.begin();
  Wire.setClock(400000);  // Fast I2C

  mpuWrite(REG_PWR_MGMT_1,   0x01); // Use X gyro as clock ref
  delay(100);
  mpuWrite(REG_SMPLRT_DIV,   0x04); // SMPLRT = 1kHz / (1+4) = 200 Hz
  mpuWrite(REG_CONFIG,        0x03); // DLPF 44Hz — smooth noise
  mpuWrite(REG_GYRO_CONFIG,   0x18); // ±2000 °/s
  mpuWrite(REG_ACCEL_CONFIG,  0x10); // ±8 g
}

void readMPU() {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(REG_ACCEL_XOUT_H);
  Wire.endTransmission(false);
  Wire.requestFrom(MPU_ADDR, 14, true);

  rawAx   = (Wire.read() << 8) | Wire.read();
  rawAy   = (Wire.read() << 8) | Wire.read();
  rawAz   = (Wire.read() << 8) | Wire.read();
  rawTemp = (Wire.read() << 8) | Wire.read();
  rawGx   = (Wire.read() << 8) | Wire.read();
  rawGy   = (Wire.read() << 8) | Wire.read();
  rawGz   = (Wire.read() << 8) | Wire.read();
}

// ── Convert gyro magnitude → score (0–100) ───────────────
float calcScore(float peakMag) {
  // Score = (peakMag / REFERENCE_SPEED) * 100, capped at 100
  float s = (peakMag / REFERENCE_SPEED) * 100.0f;
  return constrain(s, 0.0f, 100.0f);
}

// ── Classify technique from accel+gyro signature ─────────
const char* classifyTechnique(float gx, float gy, float gz,
                               float ax, float ay, float az) {
  float gyroMag = sqrt(gx*gx + gy*gy + gz*gz);
  float accelMag = sqrt(ax*ax + ay*ay + az*az);

  // Spin: high Gz component relative to total
  if (fabs(gz) > 0.6f * gyroMag && gyroMag > 200.0f)
    return "SPIN";
  // Block: lower speed, higher vertical accel
  if (gyroMag < 250.0f && fabs(ay) > 0.6f * accelMag)
    return "BLOCK";
  // Default: strike
  return "STRIKE";
}

// ── Detect and process swing events ──────────────────────
void processSwing(float gx, float gy, float gz,
                  float ax, float ay, float az) {
  float gyroMag = sqrt(gx*gx + gy*gy + gz*gz);
  uint32_t now  = millis();

  if (!inSwing) {
    if (gyroMag > SWING_GYRO_THRESHOLD &&
        (now - lastSwingEndMs) > SWING_COOLDOWN_MS) {
      inSwing       = true;
      swingStartMs  = now;
      peakMag       = gyroMag;
    }
  } else {
    if (gyroMag > peakMag) peakMag = gyroMag;

    // Swing ends when angular velocity drops below threshold
    if (gyroMag < SWING_GYRO_THRESHOLD * 0.5f) {
      inSwing      = false;
      lastSwingEndMs = now;

      SwingEvent evt;
      evt.peakGyroMag = peakMag;
      evt.score       = calcScore(peakMag);
      evt.isSlow      = (peakMag < SLOW_SWING_THRESHOLD);
      strncpy(evt.technique,
              classifyTechnique(gx, gy, gz, ax, ay, az),
              sizeof(evt.technique) - 1);

      swingCount++;
      if (evt.isSlow) slowSwingCount++;
      scoreAccum      += evt.score;
      sessionAvgScore  = scoreAccum / swingCount;

      // Send swing event immediately
      sendSwingEvent(evt);
      peakMag = 0.0f;
    }
  }
}

// ── JSON packet: live stream ──────────────────────────────
void sendLivePacket(float gx, float gy, float gz,
                    float ax, float ay, float az) {
  // Format: {"t":"L","gx":0.0,"gy":0.0,"gz":0.0,"ax":0.0,"ay":0.0,"az":0.0,"sw":0}
  bluetooth.print(F("{\"t\":\"L\","));
  bluetooth.print(F("\"gx\":")); bluetooth.print(gx, 1);
  bluetooth.print(F(",\"gy\":")); bluetooth.print(gy, 1);
  bluetooth.print(F(",\"gz\":")); bluetooth.print(gz, 1);
  bluetooth.print(F(",\"ax\":")); bluetooth.print(ax, 2);
  bluetooth.print(F(",\"ay\":")); bluetooth.print(ay, 2);
  bluetooth.print(F(",\"az\":")); bluetooth.print(az, 2);
  bluetooth.print(F(",\"sw\":")); bluetooth.print(inSwing ? 1 : 0);
  bluetooth.println(F("}"));
}

// ── JSON packet: swing event ──────────────────────────────
void sendSwingEvent(const SwingEvent& evt) {
  // Format: {"t":"S","pk":0.0,"sc":0.0,"sl":0,"tech":"STRIKE","cnt":0,"avg":0.0,"slcnt":0}
  bluetooth.print(F("{\"t\":\"S\","));
  bluetooth.print(F("\"pk\":")); bluetooth.print(evt.peakGyroMag, 1);
  bluetooth.print(F(",\"sc\":")); bluetooth.print(evt.score, 1);
  bluetooth.print(F(",\"sl\":")); bluetooth.print(evt.isSlow ? 1 : 0);
  bluetooth.print(F(",\"tech\":\"")); bluetooth.print(evt.technique);
  bluetooth.print(F("\",\"cnt\":")); bluetooth.print(swingCount);
  bluetooth.print(F(",\"avg\":")); bluetooth.print(sessionAvgScore, 1);
  bluetooth.print(F(",\"slcnt\":")); bluetooth.print(slowSwingCount);
  bluetooth.println(F("}"));
}

// ─────────────────────────────────────────────────────────
void setup() {
  Serial.begin(9600);
  bluetooth.begin(9600);  // HC-06 default baud
  mpuInit();
  delay(200);

  // Startup handshake
  bluetooth.println(F("{\"t\":\"INIT\",\"msg\":\"Silambam Sensor Ready\",\"hz\":200}"));
  Serial.println("Silambam Sensor — Ready");
}

void loop() {
  uint32_t nowUs = micros();
  if (nowUs - lastSampleUs < SAMPLE_INTERVAL_US) return;
  lastSampleUs = nowUs;

  readMPU();

  // Convert to physical units
  float gx = rawGx / GYRO_SCALE;   // °/s
  float gy = rawGy / GYRO_SCALE;
  float gz = rawGz / GYRO_SCALE;
  float ax = rawAx / ACCEL_SCALE;  // g
  float ay = rawAy / ACCEL_SCALE;
  float az = rawAz / ACCEL_SCALE;

  processSwing(gx, gy, gz, ax, ay, az);

  // Throttled live stream to Bluetooth
  uint32_t nowMs = millis();
  if (nowMs - lastBTSendMs >= BT_SEND_INTERVAL_MS) {
    lastBTSendMs = nowMs;
    sendLivePacket(gx, gy, gz, ax, ay, az);
  }
}
