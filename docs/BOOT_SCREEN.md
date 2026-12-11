# JATAYU Boot Screen (`JATAYU — SYSTEM INITIALIZATION`)

The boot overlay (`#boot` in `dashboard/index.html`) renders immediately before JavaScript finishes loading and crossfades into the dashboard (`180 ms`, disabled under `prefers-reduced-motion`).

## Seven Real Event-Driven Stages

| Stage | Trigger | SVG Schematic Reveal (`#roverSvg`) |
|---|---|---|
| 0. Local interface loaded | DOM script start | Chassis frame (`#svg-s0`) |
| 1. Communication established | `WebSocket.onopen` | WiFi / antenna (`#svg-s1`) |
| 2. Firmware identified | `hello` received | ESP32 MCU (`#svg-s2`) |
| 3. Protocol verified | `hello.pv === 1` | Protocol bus (`#svg-s3`) |
| 4. Configuration received | `hello` config parsed | Safety / Motor Enable (`#svg-s4`) |
| 5. First telemetry received | First `tel` frame | Ultrasonic / IMU / Gas (`#svg-s5`) |
| 6. System readiness evaluated | Readiness checks evaluated | Four-track locomotion pods (`#svg-s6`) |

## States & Accessibility
- States: `pending` (`○`), `active` (`●`), `done` (`✓`), `warning` (`▲`), `failed` (`✗`) — always indicated by both text/symbol and colour.
- No fake percentage bars or minimum timers; **"Open dashboard"** and **"Load replay file"** are always available.
- Failure screens display the failed stage, target `HOST`, attempt count, **"Retry now"**, and **"Load replay file"**.
- Protocol mismatch displays both firmware and dashboard protocol versions and disables control.
