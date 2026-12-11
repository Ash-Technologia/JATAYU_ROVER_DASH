# JATAYU Telemetry & Control Protocol (`pv = 1`)

Transport: WebSocket `/ws` on `http://192.168.4.1` (WiFi SoftAP `JATAYU-Rover`, max 4 clients).

## Outbound Commands (Browser → ESP32)

All frames are UTF-8 text, max 40 bytes. Malformed, oversized, out-of-order, or expired (`> 500 ms` in `cmdQueue`) commands are rejected.

| Frame | Meaning | Auth / Validation |
|---|---|---|
| `E` | Emergency stop | Any client; `len == 1`; bypasses `cmdQueue`; disables `GPIO4` immediately; sends `ack` `E`. |
| `H,<seq>,<thr>,<str>` | Drive heartbeat (20 Hz) | Owner only; `seq > lastSeq`; `thr,str in [-100..100]`; rate-limited (`>= 15 ms`). |
| `A,<pin>` / `A` | Acquire control | `CONTROL_PIN` checked if set; 3 wrong PINs trigger `2000 ms` lockout. |
| `R` | Release control | Owner only; `len == 1`. |
| `M,<0\|1>` | Mode (`0` FlySky, `1` Dash) | Owner only; `0->1` blocked if `estopLatched`; always zeroes motors & disarms. |
| `L,<10..100>` | Dashboard speed limit (%) | Owner only; clamped to `10..100`. |
| `C` | Clear E-stop latch | Owner only; requires neutral FlySky throttle (or no iBUS) and no tilt fault; leaves rover disarmed. |
| `Y` | Arm dashboard drive | Owner + Dashboard mode + no E-stop + no tilt fault + `txAllowed` + fresh centred `H`. |
| `P,<ms>` | Ping | Any client; rate-limited (`>= 100 ms`); replies with `pong`. |

## Inbound Messages (ESP32 → Browser)

- `hello`: `{"t":"hello","pv":1,"fw":"...","boot":...,"reset":"...","cid":...,"maxpwm":150,"tilt":45,"obs":25,"hb":300,"gw":[4000,4000,4000],"warm":60000,"pin":0,"txreq":1,"echoblk":1,"armthr":1600,"nvs":1}`
- `tel` (~10 Hz): `pv, seq, boot, up, mode, sc, state, why, est, own, arm, lim, l, r, en, ibv, ibf, ibr, iba, ch[6], txok, hba, dist (or null), dage, obs, tilt, tf, mpu, mage, a[3], g[3], mt, mq[3], mw, gage, wr, heap, minh, lhz, lmax, cli`
- `ack`: `{"t":"ack","c":"<cmd>","ok":0|1,"m":"..."}`
- `ev`: `{"t":"ev","up":<ms>,"m":"..."}`
- `pong`: `{"t":"pong","c":<ms>}`

## Security Note
Origin checks are not relied upon because SoftAP clients can spoof headers; access is bounded by WiFi WPA2 passphrase (`WIFI_PASS`), optional `CONTROL_PIN`, and `MAX_WS_CLIENTS = 4`.
