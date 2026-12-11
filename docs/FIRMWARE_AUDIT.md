# JATAYU Firmware & Baseline Audit (Milestone M1)

**Baseline reviewed:** `v1.0.0`
- `firmware/JATAYU_ESP32_Final/JATAYU_ESP32_Final.ino` (633 lines)
- `firmware/JATAYU_ESP32_Final/dashboard_html.h` (286 lines, 23,862 bytes — verified exact match with `dashboard/index.html` via `build_dashboard.py`)
- `dashboard/index.html` (282 lines, 23,682 bytes)
- `build_dashboard.py` (11 lines)

> **Testing & Compilation Status:**
> **NOT COMPILED / NOT FLASHED / NOT TESTED ON HARDWARE.**
> Local toolchain check using `arduino-cli.exe` (bundled with Arduino IDE) found:
> - `esp32:esp32` core **2.0.17** installed (target is **3.x**, latest `3.3.12`).
> - **No third-party libraries installed** (`ESPAsyncWebServer`, `AsyncTCP`, `IBusBM`, `Adafruit MPU6050`, `Adafruit Unified Sensor`, `Adafruit BusIO` are all missing from the `arduino-cli` library path).
> - `arduino-cli compile` did not complete/succeed in this environment. No runtime or hardware behaviour is verified.

---

## 1. Critical Bugs & Thread-Safety Issues

### 1.1 Out-of-Bounds Stack Read in `handleMessage()` (`JATAYU_ESP32_Final.ino:473-482`)
- **Location:** `P`, `M`, and `L` handlers: `atol(m + 2)` / `atoi(m + 2)`.
- **Bug:** `onWsEvent` checks `len == 0 || len > 40`, copies `len` bytes into `char buf[44]`, and sets `buf[len] = 0`. If a client sends a 1-byte or 2-byte message such as `"P"` or `"M"` (without `,<val>`), `m + 2` points **past the null terminator into uninitialized stack memory** (`buf[2..43]`).
- **Fix (for M2):** Validate `len >= 3 && m[1] == ','` before reading `m + 2`, and parse with `strtol` + range checks.

### 1.2 Missing `WS_EVT_DISCONNECT` Handler (`JATAYU_ESP32_Final.ino:489-500`)
- **Location:** `onWsEvent()`.
- **Bug:** Only `WS_EVT_CONNECT` and `WS_EVT_DATA` are handled. `WS_EVT_DISCONNECT` is ignored.
- **Impact:** Spec Section 3 requires: *"E-stop and controller-disconnect take a path that cannot be blocked by queued heartbeats."* Currently, `driveUpdate()` waits for `ws.client(ownerId)` to return `nullptr` or for `HB_TIMEOUT_MS` (300 ms) to expire.
- **Fix (for M2):** Handle `WS_EVT_DISCONNECT` in `onWsEvent()`: if `client->id() == ownerId`, set an atomic `volatile bool ownerDisconnected` flag (or clear a spinlock-guarded session state) so `driveUpdate()` stops motors immediately on the next loop tick without waiting for `ws.cleanupClients()` or TCP timeout.

### 1.3 Cross-Task Thread-Safety (`AsyncTCP` task vs `loop()` task)
- **`ownerId` race (`handleMessage` vs `loop`):** `ownerId` is written in `loop()` (`C_ACQ`, `C_REL`, `driveUpdate`) and read in `handleMessage()` (AsyncTCP task). A release/disconnect in `loop()` can race with an incoming `H` heartbeat in `handleMessage()`.
- **`AsyncWebSocket` calls from two tasks:** `sendHello()` (`c->text(b)`) and `P` pong (`cl->text(b)`) run in the `AsyncTCP` task, while `ws.textAll()`, `ws.text()`, `ws.client()`, and `ws.cleanupClients()` run in `loop()`. While `ESP32Async/ESPAsyncWebServer` has improved internal locking over `me-no-dev`, queuing `pong` or limiting `ws` writes to `loop()` (or verifying `ESP32Async` thread-safety) is safer.
- **5th WebSocket client window:** `ws.cleanupClients(MAX_WS_CLIENTS)` runs only once per second (line 620). A 5th client can connect, receive `hello`, and send commands for up to 1 s before cleanup.

### 1.4 Missing E-stop Acknowledgement & Command Rate-Limiting
- **No E-stop ACK (`JATAYU_ESP32_Final.ino:459`):** `case 'E': estopLatched = true; break;` does not send `{"t":"ack","c":"E",...}` (required by Spec Section 4 and Section 7).
- **No rate-limiting:** Flooded `A`/`R`/`M`/`L`/`C`/`Y` commands can saturate `cmdQueue` (depth 8) and silently drop legitimate commands; flooded `P` commands can saturate `cl->text()` buffers; flooded `A` commands allow unthrottled `CONTROL_PIN` brute-forcing.

### 1.5 `String` Heap Allocation in `loop()` (`JATAYU_ESP32_Final.ino:625`)
- `String(distanceCm, 1).c_str()` allocates a `String` on the heap every second in `Serial.printf()`, conflicting with Spec Section 6 (*"fixed buffers (no String churn)"*).

### 1.6 Telemetry Buffer & `lastWhy` Fragility
- `sendTelemetry()` uses `static char b[960]`. If formatted output ever reaches ≥960 bytes, `ws.textAll` is skipped silently.
- `if (why != lastWhy ...)` compares `const char*` pointers, which only works as long as `why` is always a string literal or `nullptr`.

---

## 2. Safety Gaps & Known Issues Analysis

### 2.1 GPIO4 (`MOTOR_ENABLE_PIN`) Power-Up / Reset / Watchdog / Brownout
- `MOTOR_ENABLE_PIN = 4` is set `OUTPUT` and `LOW` on the first two lines of `setup()`.
- **Hardware Gap:** Before `setup()` executes (during power-on, hardware reset, brownout, or watchdog panic), ESP32 GPIOs are high-impedance/floating. If the 4x BTS7960 `R_EN`/`L_EN` pins float high or couple noise, motors can briefly twitch or drive.
- **Required Hardware Mitigation:** Verify an external **10 kΩ pull-down resistor** from GPIO4 to GND is fitted on the hardware.

### 2.2 "No Ultrasonic Echo" Does Not Block Forward Motion (`NO_ECHO_BLOCKS_FORWARD = false`)
- **Current behaviour:** `obstacle = (!noEcho && distanceCm < OBSTACLE_STOP_CM);` (`25.0f` cm). When `noEcho == true` (sensor unplugged, >~4.2 m, or angled away), `obstacle` is `false` and forward driving is allowed.
- **Spec requirement:** Keep `NO_ECHO_BLOCKS_FORWARD = false` unless approved, and clearly surface `"Obstacle sensing unavailable"` in UI (already shown in `osn` tag). Decision requested in `DECISIONS.md`.

### 2.3 E-Stop Latch is RAM-Only (`estopLatched`)
- A reset, brownout, or power cycle clears `estopLatched = false` (though the rover always boots disarmed in `MODE_FLYSKY` with `flyNeutral = false` and `dashArmed = false`).
- Decision requested in `DECISIONS.md` on whether `estopLatched` should persist in NVS (`Preferences`) across reboots.

### 2.4 FlySky Receiver May Keep Sending iBUS Frames When Transmitter Is Off
- `updateRadio()` checks `lastIbusFrameMs` (< 500 ms) and CH3/CH4 bounds (900–2100). If the FlySky transmitter is turned off without transmitter failsafe configured, the FS-iA6B receiver may continue outputting valid-looking iBUS frames (holding last stick values), so `ibusOk` remains `true`.
- Mitigation requires configuring **Failsafe** on the FlySky transmitter (e.g., CH3 = 1500, CH5 < 1600).

### 2.5 MPU6050 Runtime Disconnect Handling
- If the MPU6050 disconnects *after* boot, `readAccelNorm()` sees `m < 1.0f` and returns `false`. `mpuSampleMs` stops updating (showing stale age), **but `mpuOk` stays `true`** and `tiltFault` remains frozen at its last value. If `tiltFault` was `false`, tilt protection is silently lost without flagging `mpuOk = false`.

### 2.6 `dashToCommand()` Speed Limit Floor (`JATAYU_ESP32_Final.ino:219-220`)
- `maxEff = MAX_PWM * speedLimitPct / 100`. When `speedLimitPct` is 10% (`15`) or 20% (`30`), `maxEff` is clamped up to `MIN_PWM_TO_MOVE` (`35`, i.e., 23.3% of `MAX_PWM`).

---

## 3. Hardware, GPIO, PWM & Sensor Configuration Audit

| Subsystem | Pin(s) / Config | Notes & Risks |
|---|---|---|
| **FL Motor (BTS7960)** | `FL_RPWM = 32`, `FL_LPWM = 33`, `INVERT_FL = false` | Safe RTC/ADC1-capable GPIOs. |
| **FR Motor (BTS7960)** | `FR_RPWM = 25`, `FR_LPWM = 26`, `INVERT_FR = true` | DAC-capable GPIOs, safe for PWM. |
| **RL Motor (BTS7960)** | `RL_RPWM = 27`, `RL_LPWM = 14`, `INVERT_RL = false` | GPIO14 is JTAG MTMS (minor boot-glitch note). |
| **RR Motor (BTS7960)** | `RR_RPWM = 18`, `RR_LPWM = 19`, `INVERT_RR = true` | Standard SPI pins, safe for PWM. |
| **Motor Enable** | `MOTOR_ENABLE_PIN = 4` | Needs external **10 kΩ pull-down** to GND. |
| **PWM Config** | `analogWrite(pin, val)`, `MAX_PWM = 150`, `MIN_PWM_TO_MOVE = 35` | Default `analogWrite` is **1 kHz** (audible motor whine). Propose **20 kHz** LEDC (needs approval). |
| **FlySky iBUS** | `Serial2` @ 115200, `IBUS_RX_PIN = 16`, TX=17, `IBUSBM_NOTIMER` | CH3=thr, CH4=str, CH5=arm (`>=1600`), deadband `40`, center `1500`. TX17 claimed unnecessarily. |
| **Ultrasonic HC-SR04** | `US_TRIG_PIN = 23`, `US_ECHO_PIN = 13` (ISR `CHANGE`), `OBSTACLE_STOP_CM = 25.0` | Non-blocking (100 ms interval, 30 ms timeout). **Verify 5 V→3.3 V divider on Echo (GPIO13).** |
| **MPU6050** | I2C `SDA = 21`, `SCL = 22`, `Wire.setTimeOut(100)`, ±8g, ±500°/s, 21 Hz LPF | Upright ref calibrated at boot (30 samples × 20 ms = 600 ms blocking). `MAX_TILT_DEGREES = 45.0`, `TILT_HOLD_MS = 500`, 5° hysteresis. |
| **Gas (MQ-2/4/7)** | `MQ_PINS = {34, 35, 36}` (ADC1, 12-bit, `ADC_11db`) | Input-only ADC1 (safe with WiFi). `MQ_WARN_RAW = {4000,4000,4000}`, `MQ_WARMUP_MS = 60000` (uncalibrated raw ADC). |

---

## 4. Compile Risks (Core & Libraries)

1. **Arduino-ESP32 Core Version:** Target is **3.x**; local machine has **2.0.17**.
   - Lines 591-596 already guard `esp_task_wdt_reconfigure()` (`>= 3`) vs `esp_task_wdt_init(3, true)` (`< 3`).
   - On 3.x, `analogWrite()` works via LEDC, though explicit `ledcAttach()` is recommended if changing frequency to 20 kHz.
2. **ESPAsyncWebServer + AsyncTCP:** Must use **ESP32Async** forks (`ESP32Async/ESPAsyncWebServer`, `ESP32Async/AsyncTCP`). Legacy `me-no-dev` forks fail to compile on Arduino-ESP32 3.x and may lack `ws.textAll(const char*, size_t)`.
3. **IBusBM:** Already uses `IBUSBM_NOTIMER`, avoiding ESP32 3.x hardware timer API breaks.
4. **Adafruit MPU6050:** Requires `Adafruit Unified Sensor` and `Adafruit BusIO`.

---

## 5. Conflicts Between Current Baseline & Full Specification

| Area | Current Baseline (`v1.0.0`) | Full Spec (`CODING_AGENT_PROMPT.md`) |
|---|---|---|
| **Frontend Stack** | Single static `dashboard/index.html` | Vite + vanilla TypeScript + local `npm run dev` |
| **Layout & Mobile** | Flat 12-col grid, no sidebar/tabs | Persistent left sidebar (6 views), phone bottom tabs + fixed E-STOP/mode bar |
| **Boot Screen** | 7-stage text/segment list only | Inline SVG rover schematic (`stroke-dashoffset`) per stage + `warning` stage state |
| **Replay & Export** | None | Session file recording, Replay mode (transport-blocked), CSV + session report + print CSS |
| **Panels & Inputs** | Missing config viewer, incident timeline, gamepad, wake-lock | All required in Sec 7 |
| **Protocol / ACKs** | `'E'` has no ACK; `'P'/'M'/'L'` unsafe on short frames | Full validation, rate-limiting, ACK for `E` |
| **WCAG AA Contrast** | Dark `#estop` (`#FFF` on `#E57373`) = **2.99:1** (FAIL); Light `--wn` (`#A66B12`) on `--sf`/`--bg`/`--sb` = **4.44 / 4.10 / 3.89:1** (FAIL); Light `--t2` on `--sb` = **4.36:1** (FAIL) | All pairs must pass WCAG AA (≥ 4.5:1 normal text), shades adjusted slightly if needed |
