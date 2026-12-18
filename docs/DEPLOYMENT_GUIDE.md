# JATAYU // Deployment Guide

## 1. Prerequisites
- **Arduino IDE 2.x** (or `arduino-cli`) with **Arduino-ESP32 Core `3.3.13`** (`ESP32 Dev Module`).
- **Libraries** (install via Arduino Library Manager):
  - `ESP Async WebServer` `3.12.1` (by **ESP32Async**)
  - `Async TCP` `3.6.1` (by **ESP32Async**)
  - `Adafruit MPU6050` `2.2.9` (+ `Adafruit Unified Sensor` `1.1.15`, `Adafruit BusIO` `1.17.4`)
  - *Note:* `IBusBM` is **not** needed — `ibus_rx.h` is bundled in `firmware/JATAYU_ESP32_Final/`.
- **Frontend build tools** (only needed if you edit `dashboard/`): Node.js 18+ and Python 3.

---

## 2. Rebuild Dashboard (Optional — Already Pre-Built in `dashboard_html.h`)
```powershell
cd dashboard
npm install
npm run build
cd ..
python build_dashboard.py
```
This outputs a `151 KB` gzipped bundle into `firmware/JATAYU_ESP32_Final/dashboard_html.h`.

---

## 3. Configure & Flash ESP32 Firmware
1. Open `firmware/JATAYU_ESP32_Final/JATAYU_ESP32_Final.ino` in Arduino IDE.
2. Set your WiFi SoftAP password on line 50 (`WIFI_PASS`, minimum 8 characters) and optional `CONTROL_PIN` on line 51.
3. Select **Board:** `ESP32 Dev Module` and your rover's **COM Port**.
4. Click **Upload**.
5. Open **Serial Monitor** at `115200` baud to verify:
   - `NVS OK, persisted estop=0`
   - `MPU6050 found`
   - `Dashboard: http://192.168.4.1`
   - `Setup complete. Rover is DISARMED.`

---

## 4. Mandatory Pre-Power Hardware Checks (Tracks Lifted)
1. **GPIO4 (`MOTOR_ENABLE_PIN`)**: Confirm external **10 kΩ pull-down resistor** to `GND`.
2. **HC-SR04 ECHO (`GPIO13`)**: Confirm **1 kΩ / 1.5 kΩ voltage divider** (5 V → ~3.0 V).
3. **FlySky Failsafe** (when using RC): Set `CH3 = 1500` and `CH5 < 1600` on transmitter failsafe; verify with a TX-off test.

---

## 5. Operating from Laptop or Phone (Without FlySky)
1. Power on the rover on a **level, still surface** (MPU6050 upright calibration).
2. Connect your laptop or phone WiFi to **`JATAYU-Rover`** using `WIFI_PASS`.
3. Open **`http://192.168.4.1`** in Chrome/Edge/Safari.
4. Go to the **Drive** tab:
   - Click **`Acquire control`**
   - Click **`Switch to Dashboard`** twice (within 3 s) to confirm
   - If E-stop is latched, click **`Clear E-stop`**
   - Click **`Arm`** (keep the joystick centred)
5. Drive using the **virtual gimbal**, **WASD / Arrow keys**, or a **USB/Bluetooth gamepad** (`Space` triggers **E-STOP**).
6. For offline UI demos without the ESP32 powered on, run `npm run dev` inside `dashboard/` and use **Load replay file**.

---

## 6. Hosting the Dashboard on Vercel (Demo & Replay Mode)
1. Go to **vercel.com** → **Add New Project** → import **`Ash-Technologia/JATAYU_ROVER_DASH`**.
2. Set the project configuration:
   - **Root Directory:** `dashboard`
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Click **Deploy**.
4. **Important Live-Connection Note:**
   - Vercel serves over **HTTPS**, and browsers block insecure `ws://192.168.4.1/ws` WebSockets from HTTPS pages (Mixed Content). Also, while connected to `JATAYU-Rover` WiFi, there is no internet access to reach Vercel.
   - Use the **Vercel URL** for **public demos, UI showcase, and Replay Mode** (load any exported `.json` session file).
   - Use **`http://192.168.4.1`** (served directly from ESP32 flash) for **live rover driving**.
