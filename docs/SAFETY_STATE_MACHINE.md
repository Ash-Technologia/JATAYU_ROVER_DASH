# JATAYU Safety State Machine (Firmware-Authoritative)

All motor outputs (both FlySky and Dashboard) pass through a single firmware safety layer in `driveUpdate()` (`firmware/JATAYU_ESP32_Final/JATAYU_ESP32_Final.ino`). The browser can never bypass firmware safety.

## Priority Order (Highest to Lowest)

1. **E-stop latched (`estopLatched`)**
   - Triggered by WebSocket `'E'` (bypasses `cmdQueue`, calls `gpio_set_level(GPIO4, 0)` immediately, enqueues `'E'` ACK).
   - Persisted to NVS (`Preferences`) only on state change; conservative fail-safe (`estopLatched = true`) if NVS init fails.
   - Clearing requires: controller ownership, neutral FlySky throttle (or no iBUS), and no active tilt fault. Clearing always leaves rover disarmed in `MODE_FLYSKY`.
2. **Tilt fault / Runtime MPU6050 loss (`ENABLE_TILT_PROTECTION`)**
   - `tiltFault`: tilt > `45.0°` held for `500 ms` (with 5° hysteresis to clear).
   - `mpuLostFault`: if MPU6050 was detected at boot and fails 5 consecutive reads or goes >`500 ms` stale, `mpuOk` becomes `false`, motors stop immediately, rover disarms (`dashArmed = false`, `flyNeutral = false`), and `why = "MPU6050 lost"`.
3. **Controller disconnected / vanished**
   - Handled immediately in `WS_EVT_DISCONNECT` via spinlock-protected `sharedOwnerId` + `ownerDisconnectFlag`, plus `ws.client(ownerId)` check.
   - Clears ownership and `dashArmed`, switches to `MODE_FLYSKY` (with `flyNeutral = false`), stops motors.
   - Independent FlySky operation continues if the rover was already safely operating in `MODE_FLYSKY` (e.g., a read-only viewer or idle owner disconnecting does not stop FlySky driving).
4. **Mode-specific permission & freshness**
   - **`MODE_FLYSKY`**: requires `ibusOk` (< `500 ms` frame age, CH3/CH4 in `900..2100`), `flyNeutral` (CH3 centred within `±40` at least once after boot/mode-change/fault), and `CH5 >= 1600` if `REQUIRE_ARM_FLYSKY`.
   - **`MODE_DASH`**: requires `ownerId != 0`, `txAllowed` (`ibusOk && CH5 >= 1600` when `DASHBOARD_REQUIRES_TX_ALLOW`), fresh heartbeat (`now - h.rxMs <= 300 ms`), and explicit `dashArmed == true` (Arm requires centred pad).
5. **Obstacle protection (`ENABLE_OBSTACLE_STOP`)**
   - Evaluates `usStale` (`> 500 ms`), `noEcho`, and `distanceCm < 25.0 cm`.
   - When `obstacle` or (`NO_ECHO_BLOCKS_FORWARD && (noEcho || usStale)`), any command with `thrCmd > 0 || l > 0 || r > 0` is blocked (`l = 0, r = 0`).
   - Controlled reverse (`l <= 0 && r <= 0`) remains permitted; rear/side coverage does not exist.

## Watchdog & Reset Behaviour
- Hardware task watchdog (`esp_task_wdt`) configured with `3000 ms` timeout and panic enabled.
- On any boot/reset (power-on, watchdog, brownout, external), `GPIO4` is driven `LOW` first in `setup()`, `dashArmed = false`, `flyNeutral = false`, `mode = MODE_FLYSKY`, and `esp_reset_reason()` is reported in `hello` and Serial.
