# JATAYU Installation & Build Guide

> **Note:** An ESP32-hosted page cannot load in the browser while the rover is powered off. For offline demos or UI development, use `npm run dev` in `dashboard/` and load a recorded session file in **Replay mode**.

## 1. Firmware Toolchain (Pinned)
- **Board:** `ESP32 Dev Module` (`esp32:esp32:esp32`)
- **Core:** Arduino-ESP32 `3.3.13`
- **Libraries (Arduino Library Manager):**
  - `ESP Async WebServer` `3.12.1` (by ESP32Async)
  - `Async TCP` `3.6.1` (by ESP32Async)
  - `Adafruit MPU6050` `2.2.9` (+ `Adafruit Unified Sensor` `1.1.15`, `Adafruit BusIO` `1.17.4`)
  - *Note:* `IBusBM` is **not** required; `firmware/JATAYU_ESP32_Final/ibus_rx.h` provides a timer-free iBUS parser compatible with Arduino-ESP32 3.x.

## 2. Build Frontend & Embed into Firmware
```powershell
cd dashboard
npm install
npm run build
cd ..
python build_dashboard.py
```
This outputs `dashboard/dist/single.html` (~39.6 KB, < 300 KB limit) and updates `firmware/JATAYU_ESP32_Final/dashboard_html.h`.

## 3. Configure & Flash Firmware
1. Open `firmware/JATAYU_ESP32_Final/JATAYU_ESP32_Final.ino`.
2. Change `WIFI_PASS` (min 8 chars) and optionally set `CONTROL_PIN`.
3. Compile and upload to **ESP32 Dev Module** (115200 baud Serial Monitor).
4. Place the rover **level and still** before powering on (MPU6050 upright reference).
5. Join WiFi `JATAYU-Rover` and open `http://192.168.4.1`.

## 4. Local Dev / Offline Replay
```powershell
cd dashboard
npm run dev
```
Open the Vite URL in your browser and click **Load replay file** to inspect recorded `.json` sessions offline.
