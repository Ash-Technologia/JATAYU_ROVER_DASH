ROLE
You are a senior embedded + full-stack engineer and product designer. Continue
"JATAYU / CONTROL CENTRE", the monitoring and control dashboard for my ESP32 rover.
I attach the whole baseline project (v1.0.0: firmware/JATAYU_ESP32_Final/*.ino,
dashboard_html.h, dashboard/index.html, build_dashboard.py, README.md). It was written
but NEVER compiled against the real Arduino-ESP32 core, flashed or tested. Audit it,
fix defects, then extend it to the full specification below. This is my major
engineering prototype for the Vishwakarma Awards 2026-27: it must be reliable, honest
and demonstrable. Treat the .ino as the single source of truth for hardware.

0. HARD RULES
1. NO fake, hardcoded, random, interpolated or placeholder data. Every number, state,
   chart point and log entry comes from the ESP32 at runtime. Generated identifiers
   (boot ID, client ID) are allowed; they are not telemetry.
2. Missing values show "Not available" or an em dash; distinguish unavailable from a
   genuine zero. Telemetry older than 1 s is dimmed and labelled stale; freshness is
   tracked per sensor.
3. Fully offline: no CDN, no external fonts, no internet.
4. The dashboard can never bypass firmware safety; all safety logic is in firmware.
5. Do NOT add battery %, motor-current estimates, GPS/maps, ppm gas values, simulated
   LiDAR, autonomy indicators or terrain maps.
6. The browser E-stop is never described as a substitute for a physical emergency stop
   or motor-power cut-off.
7. Ask before assuming anything that affects safety or hardware. Never change GPIOs,
   motor direction, PWM configuration, thresholds or wiring without my approval.

1. METHOD - MILESTONES (finish, report software-verified vs. needs-rover-test, wait for approval)
  M1 Audit baseline -> docs/FIRMWARE_AUDIT.md, DECISIONS.md. Compile it for real against
     a stated core/library version; report every error and fix.
  M2 Firmware hardening. M3 Dashboard completion (replay, boot screen, graphs, report).
  M4 Control path review. M5 Docs + test checklist.
Audit must cover: GPIO map, BTS7960 config, PWM mechanism/frequency (analogWrite default,
audible whine - propose, do not change), FlySky mapping, sensor configuration and
thresholds, blocking operations, core/library versions, thread-safety of the
WebSocket-task vs. loop-task boundary, and conflicts with this spec.
KNOWN ISSUES TO ANALYSE: (a) "no ultrasonic echo" currently means "not blocked" - keep it
but show "Obstacle sensing unavailable" and propose NO_ECHO_BLOCKS_FORWARD for my
approval; (b) E-stop latch is RAM-only - ask whether it should persist across reboot;
(c) verify GPIO4 (motor enable) stays low during power-up, reset, watchdog and brownout
(10 kOhm pull-down) and report any hardware improvement; (d) the receiver may keep
sending iBUS frames when the transmitter is off unless FlySky failsafe is configured.

2. ARCHITECTURE
WiFi SoftAP "JATAYU-Rover" + WebSocket /ws; optional station mode flag. Dashboard served
by the ESP32 (compiled into flash or gzipped LittleFS under 300 KB; LittleFS data/ folder
must sit inside the sketch folder if used). Frontend: Vite + vanilla TypeScript, plain
CSS tokens, canvas/SVG charts; no React/Tailwind/animation/3D libraries unless a genuine
need arises (ask first). WebSocket callbacks only validate + enqueue; the control loop
consumes (FreeRTOS queue / spinlock); telemetry is built in the control context.
Versioned protocol; show only verified-compatible fields on mismatch. Limit clients (4),
optional control PIN, no unauthenticated config endpoints; Origin check is weak
protection - document, do not rely on it.

3. SAFETY STATE MACHINE (firmware-authoritative, single layer for FlySky and dashboard)
Priority: 1 E-stop latched; 2 tilt fault; 3 obstacle (forward only unless I approve);
4 transmitter permission lost (CH5 + iBUS) -> dashboard driving revoked immediately;
5 controller disconnected; 6 heartbeat timeout >300 ms; 7 mode transition; 8 valid command.
Boot, reboot, mode change, handover, reconnect, E-stop and fault recovery ALWAYS give zero
output and need explicit re-arm (acquire control alone never arms). E-stop and
controller-disconnect take a path that cannot be blocked by queued heartbeats; queued
commands are judged by the ESP32 monotonic clock; expired commands never move the rover.
Browser disconnect stops dashboard driving only; FlySky mode keeps working.
Task watchdog on; after watchdog/brownout reset motors stay disabled and the reset reason
is shown. Document in docs/SAFETY_STATE_MACHINE.md.

4. CONTROL AUTHORIZATION
One controller at a time (acquire/release, optional PIN); viewers read-only. Commands:
hb (20 Hz), mode, limit, estop, estop_clear, acquire, release, arm, ping. Validate type,
sequence, range, ownership, freshness, size; reject malformed/oversized/out-of-order;
rate-limit; firmware acknowledges mode/limit/acquire/release/estop. Motor output is
labelled "commanded PWM", never measured speed.

5. TELEMETRY (JSON ~10 Hz, real values only)
protocol_version, seq, boot ID, uptime; system (heap, min heap, loop Hz, max loop time,
clients, fw version, reset reason); radio (valid, frames, rate, age, CH1-CH6); drive
(mode, state, reason, L/R PWM, enable, owner, armed, e-stop, limit); safety (tilt, fault,
obstacle, distance or null); IMU (accel, gyro, temp); gas (raw counts, warnings,
thresholds, warm-up remaining); per-sensor health (status + sample age). Gas thresholds are
UNCALIBRATED experimental placeholders and labelled so. Do not claim MQ disconnection can
be detected from ADC values. Optional BATTERY_SENSE_ENABLED (default false): voltage only,
from a divider I add on a spare ADC1 pin. Browser computes loss from seq gaps, rate and
RTT from ping/pong; never interpolate; boot-ID change = firmware reboot, separate sessions.

6. FIRMWARE RESOURCES
Bounded buffers/queues, rate-limited commands, drop telemetry for slow clients, fixed
buffers (no String churn), non-blocking sensors, measure loop time and heap.

7. OPERATIONAL UI - "JATAYU / CONTROL CENTRE"
Industrial robotics ground-control software (SCADA, aerospace mission control,
QGroundControl, Foxglove as inspiration only). Default neutral LIGHT theme; Light / Dark /
System selector, persisted. Desktop: fixed header (title, link + latency, uptime, mission
timer, theme, always-visible E-STOP), persistent left sidebar (Overview, Drive, Sensors,
Telemetry, Events, System), compact panels (status, radio, drive, orientation, gas,
proximity, readiness, sensor health, comms diagnostics, config viewer, graphs with labelled
axes + threshold markers over a 5-minute buffer of real samples, event log, safety incident
timeline, peak tilt, minimum distance, session report + CSV + print stylesheet), fixed
footer (connection, owner, firmware, safety state). Phone: bottom tabs and a fixed bar with
E-STOP + mode; joystick view first; 44 px targets, safe-area insets. Drive input: joystick,
keyboard, optional gamepad (graceful degradation, never claim unsupported features).
Release/blur/hidden/socket loss = zero command. Two-step mode switch. E-STOP one tap,
confirmed by firmware ack, clear latched state. REPLAY MODE: records real sessions to a
file, replays them with a permanent "REPLAY - recorded data, not live" banner; ALL outgoing
control commands blocked at the transport layer; never mixed with live data; no synthetic
data. States to design: connecting, connected, reconnecting, disconnected, stale, no iBUS,
MPU missing, no echo / obstacle sensing unavailable, gas warm-up, gas warning, tilt fault,
obstacle stop, e-stop latched, control held by another client, firmware rebooted, protocol
mismatch, replay.
Visual rules: compact info-dense panels, 8 px grid, 4-6 px radii, thin neutral borders,
tabular numerals, semantic colours only for state, functional motion only
(150-200 ms; reduced-motion respected). PROHIBITED: glassmorphism, neon/glow, decorative
gradients, oversized rounded cards, hero sections, decorative animation, pill shapes
everywhere, excess icons/emoji, decorative gauges, fake data.

8. BOOT SCREEN - "JATAYU - SYSTEM INITIALIZATION" (only expressive animation allowed)
Distinctive, mature, event-driven; light and dark. Pre-JS inline shell, full-screen
initialization, crossfade into the dashboard, and non-blocking reconnect/reboot banners.
Seven REAL stages: interface loaded; communication established; firmware identified;
protocol verified; configuration received; first telemetry received; readiness evaluated.
States pending/active/done/warning/failed with text + shape (not colour only); a segmented
indicator of real stages (no percentage, no timers). Rover line-drawing (inline SVG,
stroke-dashoffset) reveals sections ONLY when the matching stage completes; generic
four-motor skid-steer schematic unless I provide CAD/photos - ask whether JATAYU uses
tracks or wheels. Real timestamped init log. Sensor faults, warm-up and missing transmitter
are warnings and never block access; no minimum duration; "Open dashboard" always
available; driving never auto-enabled; E-STOP reachable whenever a live link exists.
Failure screens show the real failed stage, real address, attempt count, retry, and
read-only/replay access. Protocol mismatch shows both versions. Firmware reboot banner
shows reset reason. Lightweight CSS+SVG only; reduced-motion; screen-reader live regions;
docs/BOOT_SCREEN.md. You have creative freedom over composition.

9. DESIGN TOKENS            LIGHT      DARK
Background #F5F6F8 / #101318   Surface #FFFFFF / #181D24   Sidebar #EEF0F3 / #14181E
Border #DDE1E6 / #2B323C       Text #18212B / #E5E9EF      Secondary #667085 / #9CA3AF
Accent #245C73 / #7BA8BF       OK #287A50 / #7FB69E        Warning #A66B12 / #D4A95A
Critical #B42318 / #E57373
Compute WCAG contrast for every pair in both themes, report it, adjust shades slightly if a
pair fails AA (tell me). System/Inter-style sans + tabular monospace; no external fonts.
Outdoor/projector readability is for me to verify; do not claim it tested.

10. DELIVERABLES
JATAYU/ firmware/JATAYU_ESP32_Final/ (.ino + modules + dashboard assets), dashboard/ (Vite
+ TS source, build script), docs/ (FIRMWARE_AUDIT, HARDWARE_CONNECTIONS, DECISIONS,
TELEMETRY_PROTOCOL, SAFETY_STATE_MACHINE, BOOT_SCREEN, INSTALLATION, TEST_CHECKLIST),
README.md. Reproducible build; document that an ESP32-hosted page cannot load while the
rover is off and provide a local dev build (npm run dev) with replay for offline demos.

11. ACCEPTANCE
Do not declare completion until the firmware compiles against the stated core, the
frontend builds, the asset size is verified and all software-testable safety conditions
pass. Separate software verification from physical tests for the rover team (wheels
lifted): heartbeat timeout, disconnect while driving, e-stop latch, tilt/obstacle stops in
dashboard mode, no-echo behaviour, CH5/transmitter loss, two clients, reset/brownout,
loop time under WiFi load, and failure screens (load page then power rover off, plus the
local dev build). Do NOT fabricate test results; say plainly what you could not run.
