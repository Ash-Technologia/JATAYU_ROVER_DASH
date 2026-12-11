# JATAYU Verification & Test Checklist

## A. Software-Verified (Completed on Host)
- [x] `npm run build` (`tsc --noEmit` + Vite + single-file inline) succeeded (`39.6 KB` < `300 KB`).
- [x] `python build_dashboard.py` regenerated `firmware/JATAYU_ESP32_Final/dashboard_html.h`.
- [x] `arduino-cli compile --fqbn esp32:esp32:esp32` against `esp32:esp32@3.3.13` exited with code `0` (0 errors, 0 warnings).

## B. Mandatory Pre-Power Hardware Checks (Rover Team)
- [ ] Verify physical **10 kΩ pull-down resistor** from `GPIO4` (`MOTOR_ENABLE_PIN`) to `GND`.
- [ ] Verify **1 kΩ / 1.5 kΩ voltage divider** on `HC-SR04 ECHO` → `GPIO13` (~3.0 V max).
- [ ] Configure **FlySky Failsafe** on transmitter (`CH3 = 1500`, `CH5 < 1600`).

## C. Physical Rover Tests (Tracks Lifted / Motors Disconnected First)
- [ ] **Boot & Reset:** Rover boots disarmed in FlySky mode with `GPIO4` LOW; reset reason shown.
- [ ] **FlySky TX-Off Test:** Power off FlySky transmitter while linked; confirm `ibusOk` / `txAllowed` drops and motors stop/stay disarmed.
- [ ] **E-Stop & NVS Persistence:** Press `E-STOP` -> confirm `ack` `'E'`, `GPIO4` LOW, `E-STOP latched`. Reboot ESP32 -> confirm `E-STOP latched` persists across reboot. Clear E-stop -> confirm rover remains disarmed.
- [ ] **Heartbeat Timeout & Disconnect:** Arm in Dashboard mode, drive, then close browser tab / disable WiFi -> confirm motors stop within `300 ms` (or immediately on WS disconnect).
- [ ] **Two Clients:** Connect two browsers; verify second client is read-only (`Acquire control` disabled) and cannot drive.
- [ ] **Tilt Fault & MPU Disconnect:** Tilt rover > `45°` for `500 ms` -> confirm `Tilt fault` stops & disarms. Unplug MPU6050 while running -> confirm `MPU6050 lost` stops & disarms within `500 ms`.
- [ ] **Obstacle & No-Echo:** Cover or unplug HC-SR04 -> confirm forward (`thrCmd > 0` or `l > 0 || r > 0`) is blocked while controlled reverse (`l <= 0 && r <= 0`) works.
- [ ] **Independent FlySky Mode:** Disconnect dashboard client while in FlySky mode -> confirm FlySky driving continues normally.
- [ ] **WiFi Load & Loop Health:** Record `loopHz`, `maxLoopUs`, and `minFreeHeap` from System panel under active WiFi telemetry.
- [ ] **Failure & Replay Screens:** Load page then power rover off -> confirm reconnect banner; load exported `.json` in Replay mode -> confirm `REPLAY` banner and blocked outbound commands.
