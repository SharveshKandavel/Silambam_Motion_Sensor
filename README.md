# Silambam Motion Sensor
### Arduino Nano · MPU-6050 · HC-06 Bluetooth · Mobile Web Dashboard

> An ancient Tamil Nadu martial art meets precision embedded engineering.

---

## Project Structure

```
silambam-motion-sensor/
├── firmware/
│   └── silambam_sensor.ino    ← Arduino Nano firmware (C++)
└── dashboard/
    ├── index.html             ← Mobile web app
    ├── style.css              ← Cyberpunk dark theme
    └── app.js                 ← Web Bluetooth + demo logic
```

---

## Hardware

| Component     | Spec / Notes                             |
|---------------|------------------------------------------|
| Arduino Nano  | ATmega328P, 16 MHz, sub-100g system      |
| MPU-6050      | 6-axis IMU — Gyro ±2000°/s, Accel ±8g   |
| HC-06         | Bluetooth 2.0 SPP module, 9600 baud      |
| LiPo Battery  | 3.7V 500mAh (step-up to 5V via TP4056)  |

### Wiring Diagram

```
Arduino Nano                MPU-6050
    A4 (SDA) ──────────────── SDA
    A5 (SCL) ──────────────── SCL
    3.3V     ──────────────── VCC
    GND      ──────────────── GND
    D2       ──────────────── INT (optional)

Arduino Nano                HC-06
    D4 (RX)  ──────────────── TX
    D5 (TX)  ──────────────── RX (via 1kΩ voltage divider)
    5V       ──────────────── VCC
    GND      ──────────────── GND
```

> ⚠️ HC-06 RX is 3.3V logic — use a voltage divider (1kΩ + 2kΩ) on the TX→RX line.

---

## Firmware Features

| Feature | Detail |
|---------|--------|
| Sampling rate | 200 Hz (SMPLRT_DIV = 4) |
| Gyroscope range | ±2000 °/s — captures fastest silambam strikes |
| DLPF | 44 Hz — smooth noise without lag |
| Swing detection | Peak-based, 300 °/s threshold, 400ms debounce |
| Technique classifier | STRIKE / SPIN / BLOCK (from axis dominance) |
| Scoring | `score = (peak / reference) × 100`, capped at 100 |
| Slow swing flag | Peak < 255 °/s (15% below 300 °/s reference) |
| BT stream | JSON packets, ~50ms interval (~20 Hz over Bluetooth) |

### JSON Packet Format

**Live stream (type "L"):**
```json
{"t":"L","gx":120.3,"gy":-45.1,"gz":88.0,"ax":0.12,"ay":0.98,"az":-0.05,"sw":0}
```

**Swing event (type "S"):**
```json
{"t":"S","pk":382.1,"sc":87.4,"sl":0,"tech":"STRIKE","cnt":5,"avg":81.2,"slcnt":1}
```

---

## Dashboard Features

| Feature | Description |
|---------|-------------|
| 🔵 Live Radar | Gyro direction needle, real-time angular velocity |
| 📊 Score Ring | Animated circular progress, color-coded by performance |
| 〰️ Waveform | 3-axis gyroscope + accelerometer live canvas graph |
| 🥋 Technique Badge | STRIKE / SPIN / BLOCK auto-classification |
| ⚠️ Slow Alert | Toast notification for swings 15%+ below reference |
| 📋 History | Last 20 swings with technique, speed, score |
| 📤 CSV Export | Export full raw IMU session data |
| ⊕ Calibrate | Set reference speed from last swing |
| ▶ Demo Mode | Simulate live data without hardware |

---

## Running the Dashboard

### Option A — Open Directly (no server needed)
```
Open dashboard/index.html in Chrome (Android or Desktop)
```
> For Web Bluetooth: Chrome on Android (real device) or Chrome Desktop with BT adapter

### Option B — Local dev server
```bash
cd dashboard
npx -y serve .
# Open: http://localhost:3000
```

---

## Uploading Firmware

1. Install [Arduino IDE](https://www.arduino.cc/en/software)
2. Install libraries: `Wire` (built-in), `SoftwareSerial` (built-in)
3. Open `firmware/silambam_sensor.ino`
4. Select board: **Arduino Nano** → ATmega328P
5. Upload → Open Serial Monitor @ 9600 baud
6. Pair HC-06 (PIN: 1234) and connect from dashboard

---

## Algorithm Details

### Swing Detection (State Machine)
```
IDLE ──(gyroMag > 300°/s AND cooldown passed)──► SWINGING
SWINGING ──(track peak)──────────────────────────────────►
SWINGING ──(gyroMag < 150°/s)────────────────────────►  END
END ──(emit SwingEvent, start 400ms cooldown)──► IDLE
```

### Score Formula
```
score = min(100, (peak_angular_velocity / reference_speed) × 100)
```
- Reference: 300 °/s (calibrated to practitioner's best swing)
- Error margin: ±10% (validated against video ground truth)

### Slow Swing Flag
```
slow = (peak < reference × 0.85)   → 15% threshold
```

---

## Competition Results

This sensor contributed data-driven analysis to wins at:
- **Zonal-level** Silambam competitions
- **State-level** Tamil Nadu competitions

Flagging 15–20% slow swings enabled practitioners to identify fatigue patterns and timing inconsistencies during training sessions.

---

## Tech Stack

```
Hardware     : Arduino Nano + MPU-6050 + HC-06
Firmware     : C++ (Arduino framework)
Dashboard    : HTML5 · Vanilla CSS · Vanilla JS
Connectivity : Web Bluetooth API (BLE Serial)
Fonts        : Outfit + Share Tech Mono (Google Fonts)
```
