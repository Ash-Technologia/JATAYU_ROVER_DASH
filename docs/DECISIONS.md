# JATAYU Decisions Log

This document records all approved engineering decisions, pinned toolchain/library versions, and open hardware verification items.

---

## Pinned Toolchain & Libraries (Verified in M2)

| Component | Exact Version | Source / Notes |
|---|---|---|
| **Core** | `esp32:esp32@3.3.13` | Espressif Arduino-ESP32 3.x |
| **ESP Async WebServer** | `3.12.1` | ESP32Async fork (`ESP Async WebServer`) |
| **Async TCP** | `3.6.1` | ESP32Async fork (`Async TCP`) |
| **Adafruit MPU6050** | `2.2.9` | Adafruit |
| **Adafruit Unified Sensor** | `1.1.15` | Adafruit (transitive dependency) |
| **Adafruit BusIO** | `1.17.4` | Adafruit (transitive dependency) |
| **FlySky iBUS** | Local `ibus_rx.h` (timer-free) | `IBusBM@1.1.4` fails to compile on Arduino-ESP32 3.x due to legacy `timerBegin(timerid, divider, countUp)` / `timerAlarmWrite()` / `timerAlarmEnable()` APIs. Replaced with self-contained `IBusRx` parser (`ibus_rx.h`). |

---

## M2 Approved Decisions

1. **PWM Frequency:** **Retain existing `analogWrite` frequency (~1 kHz), 8-bit resolution, motor direction, and mixing logic.**
   - *Future improvement:* 20 kHz LEDC PWM (`ledcAttach`), subject to thermal and BTS7960 motor-driver testing.
2. **Ultrasonic No-Echo (`NO_ECHO_BLOCKS_FORWARD = true`):** **Enabled.**
   - Forward motion is blocked when ultrasonic sensing is unavailable (`noEcho` or `usStale > 500 ms`). Controlled reverse remains permitted subject to all other safety checks.
   - *Limitation:* In wide open environments (>~4.2 m with no echo return), `noEcho` will block forward travel. Documented for field evaluation.
3. **E-Stop Persistence:** **NVS (`Preferences`, namespace `"jatayu"`, key `"estop"`).**
   - E-stop immediately disables `GPIO4` (`gpio_set_level`) and sets `estopLatched = true` in RAM without waiting for NVS.
   - `loop()` writes to NVS **only when `estopLatched` changes** (never continuously).
   - If NVS fails to initialize, firmware defaults conservatively to `estopLatched = true`.
   - After any reboot, rover boots disarmed in `MODE_FLYSKY` and motors remain disabled until safety conditions are met and explicit re-arming / stick neutralization occurs.
4. **Hardware Verification (Mandatory Before Powered Motor Tests):**
   - **GPIO4 (`MOTOR_ENABLE_PIN`) 10 kΩ external pull-down to GND:** Not yet physically verified.
   - **HC-SR04 ECHO (`GPIO13`) 5V→3.3V divider (1 kΩ / 1.5 kΩ):** Not yet physically verified.
   - **FlySky TX-off failsafe:** Must be configured on transmitter and verified via physical TX-off test (iBUS frames alone do not prove TX is powered on).
   - No GPIO pin numbers were changed.
5. **Obstacle Direction & Skid-Steer Mixing:** **Forward-only protection (`thrCmd > 0 || l > 0 || r > 0`).**
   - Skid-steer mixing (`l = thrCmd + strCmd`, `r = thrCmd - strCmd`) is audited so steering cannot drive either track forward (`l > 0` or `r > 0`) when an obstacle is ahead or ultrasonic is unavailable.
   - Reverse (`l <= 0 && r <= 0`) is permitted to back away from an obstacle, but is **not** inherently safe because rear and side obstacle sensors are absent.
6. **Boot Screen Schematic (M3):** **Four-track generic rescue rover schematic** (inline SVG, `stroke-dashoffset`), light default theme, graphite dark alternative.
7. **WCAG AA Accessibility (M3):** **Approved** minor color-token adjustments in M3 to achieve ≥ 4.5:1 contrast across all pairs in both themes.
