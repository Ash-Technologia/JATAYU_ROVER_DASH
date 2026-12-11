# JATAYU / CONTROL CENTRE — v1.1.0

ESP32 rover controller + offline-first Vite/TypeScript SCADA-style dashboard embedded directly into ESP32 flash.

> **Status:** Software-compiled (`esp32:esp32@3.3.13`, Vite `6.4.6` / TypeScript `5.7.0`). **Not yet flashed or tested on physical rover hardware** — complete [TEST_CHECKLIST.md](docs/TEST_CHECKLIST.md) with tracks lifted before powered driving.
> An ESP32-hosted page cannot load while the rover is powered off; use `npm run dev` inside `dashboard/` with Replay mode for offline demos.

## Project Structure
- `firmware/JATAYU_ESP32_Final/JATAYU_ESP32_Final.ino` — hardened rover firmware
- `firmware/JATAYU_ESP32_Final/ibus_rx.h` — timer-free FlySky iBUS parser (Arduino-ESP32 3.x compatible)
- `firmware/JATAYU_ESP32_Final/dashboard_html.h` — generated flash asset (`build_dashboard.py`)
- `dashboard/` — Vite + vanilla TypeScript source (`npm run dev`, `npm run build`)
- `docs/` — [FIRMWARE_AUDIT.md](docs/FIRMWARE_AUDIT.md), [DECISIONS.md](docs/DECISIONS.md), [SAFETY_STATE_MACHINE.md](docs/SAFETY_STATE_MACHINE.md), [HARDWARE_CONNECTIONS.md](docs/HARDWARE_CONNECTIONS.md), [TELEMETRY_PROTOCOL.md](docs/TELEMETRY_PROTOCOL.md), [BOOT_SCREEN.md](docs/BOOT_SCREEN.md), [INSTALLATION.md](docs/INSTALLATION.md), [TEST_CHECKLIST.md](docs/TEST_CHECKLIST.md)

## Quick Start
1. See [INSTALLATION.md](docs/INSTALLATION.md) to build `dashboard/` (`npm run build`), run `python build_dashboard.py`, and flash `JATAYU_ESP32_Final.ino`.
2. Complete the mandatory hardware checks in [HARDWARE_CONNECTIONS.md](docs/HARDWARE_CONNECTIONS.md) (`GPIO4` 10 kΩ pull-down, `GPIO13` Echo voltage divider, FlySky failsafe).
3. Join WiFi `JATAYU-Rover` and open `http://192.168.4.1`.
