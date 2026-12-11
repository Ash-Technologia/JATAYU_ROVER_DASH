# JATAYU Hardware Connections & M2 Pre-Power Verification

All GPIO assignments are unchanged from the baseline `JATAYU_ESP32_Final.ino`.

## Pin Map (ESP32 DevKit V1)

| Function | GPIO | Notes |
|---|---|---|
| FL Motor RPWM / LPWM | 32 / 33 | BTS7960 #1 (`INVERT_FL = false`) |
| FR Motor RPWM / LPWM | 25 / 26 | BTS7960 #2 (`INVERT_FR = true`) |
| RL Motor RPWM / LPWM | 27 / 14 | BTS7960 #3 (`INVERT_RL = false`) |
| RR Motor RPWM / LPWM | 18 / 19 | BTS7960 #4 (`INVERT_RR = true`) |
| Motor Enable (`R_EN`/`L_EN`) | **4** | Shared enable; **requires 10 kΩ pull-down to GND** |
| FlySky iBUS RX (`Serial2`) | 16 | TX=17 reserved by `Serial2.begin` (unused) |
| HC-SR04 TRIG / ECHO | 23 / **13** | ECHO **requires 5 V → 3.3 V divider** |
| MQ-2 / MQ-4 / MQ-7 | 34 / 35 / 36 | ADC1 input-only (safe with WiFi), raw counts |
| MPU6050 I2C SDA / SCL | 21 / 22 | 3.3 V I2C, `Wire.setTimeOut(100)` |

---

## Mandatory Hardware Checks (Before Powering Motors)

1. **GPIO4 (`MOTOR_ENABLE_PIN`) 10 kΩ Pull-Down:**
   ```text
   ESP32 GPIO4 ───── R_EN and L_EN of all 4 BTS7960 drivers
         │
        10kΩ
         │
        GND
   ```
   Verify with a multimeter that GPIO4 measures ~0 V during power-up, reset, brownout, and before `setup()` completes.

2. **HC-SR04 Echo Voltage Divider (5 V → ~3.0 V):**
   ```text
   HC-SR04 ECHO
         │
        1kΩ
         │
         ├──────── ESP32 GPIO13
         │
       1.5kΩ
         │
        GND
   ```
   All grounds remain common.

3. **FlySky Failsafe & Physical TX-Off Test (Tracks Lifted / Motors Disconnected):**
   - Configure Failsafe on the FlySky transmitter (CH3 = 1500 neutral, CH5 < 1600 disarmed).
   - Boot rover with tracks lifted, verify `iBUS` in Serial/dashboard, then **power off the FlySky transmitter** and confirm the rover stops / stays disarmed (confirming the receiver does not hold an armed/non-neutral frame).

---

## M2 Bench Test Sequence (Motors Disconnected or Tracks Lifted)

1. Flash `firmware/JATAYU_ESP32_Final/JATAYU_ESP32_Final.ino` and open Serial Monitor at `115200` baud.
2. Verify boot log shows `NVS OK`, `MPU6050 found`, `Dashboard: http://192.168.4.1`, and `Rover is DISARMED.`
3. Connect to WiFi `JATAYU-Rover` and open `http://192.168.4.1` (read-only telemetry).
4. **E-stop + NVS persistence test:** Trigger E-stop from dashboard -> verify `ack` `'E'`, `GPIO4` LOW, and `E-STOP latched`. Power-cycle/reset ESP32 -> verify rover boots with `E-STOP latched` still active. Clear E-stop -> verify rover remains disarmed.
5. **MPU6050 runtime disconnect test:** Unplug MPU6050 SDA/SCL while running -> verify within ~500 ms the rover stops, disarms, and reports `MPU6050 lost - rover stopped and disarmed`.
6. **Ultrasonic no-echo test:** Cover or unplug HC-SR04 -> verify `Obstacle sensing unavailable` blocks forward (`thrCmd > 0` or `l > 0 || r > 0`) while reverse (`l <= 0 && r <= 0`) remains permitted.
7. **FlySky independent operation:** Connect a dashboard client (viewer or idle owner) while driving in FlySky mode, then disconnect WiFi -> verify FlySky driving continues uninterrupted when in `MODE_FLYSKY`.
