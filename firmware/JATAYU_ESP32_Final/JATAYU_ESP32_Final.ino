/*
  JATAYU - ESP32 Rover Controller + Control Centre dashboard (v1.1.0-m2)

  Hardware (unchanged from the tested build):
    ESP32 DevKit V1, 4 x BTS7960, FlySky FS-iA6B (iBUS GPIO16), HC-SR04,
    MPU6050, MQ-2 / MQ-4 / MQ-7.

  Network: WiFi SoftAP "JATAYU-Rover" -> http://192.168.4.1  (WebSocket /ws)

  Libraries: ESP Async WebServer (ESP32Async 3.12.1), Async TCP (ESP32Async 3.6.1),
             Adafruit MPU6050 (2.2.9), Adafruit Unified Sensor (1.1.15),
             Adafruit BusIO (1.17.4). iBUS uses local timer-free ibus_rx.h.
  Target:    Arduino-ESP32 core 3.x (verified against 3.3.13).

  SAFETY NOTES
  - Prototype firmware, not a certified safety system. The browser E-STOP does
    NOT replace a physical power cut-off.
  - Mandatory hardware checks before powered motor tests:
      1. External 10 kOhm pull-down resistor on GPIO4 (MOTOR_ENABLE_PIN) to GND.
      2. 5V -> 3.3V voltage divider (e.g. 1 kOhm / 1.5 kOhm) on HC-SR04 ECHO (GPIO13).
      3. FlySky transmitter failsafe configured and verified with TX-off test.
  - Every motor command, from FlySky or dashboard, passes through driveUpdate().
  - Boot, reboot, mode change, controller change, MPU loss and E-stop always give
    zero output and require a fresh explicit re-arm / neutral sticks.
  - Power the rover on while it is LEVEL and STILL (MPU6050 upright reference).
*/

#include <Arduino.h>
#include <WiFi.h>
#include <Wire.h>
#include <Preferences.h>
#include <math.h>
#include <stdlib.h>
#include <AsyncTCP.h>
#include <ESPAsyncWebServer.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include <esp_task_wdt.h>
#include <esp_system.h>
#include <driver/gpio.h>
#include "ibus_rx.h"
#include "dashboard_html.h"

#define FW_VERSION "1.1.0-m2"
#define PROTOCOL_VERSION 1

// ==================== NETWORK / ACCESS SETTINGS ====================
const char* WIFI_SSID = "JATAYU-Rover";
const char* WIFI_PASS = "12345678";   // CHANGE THIS (min 8 characters)
const char* CONTROL_PIN = "";                 // e.g. "4821"; "" = no PIN needed to acquire control
const int MAX_WS_CLIENTS = 4;

// ==================== PIN MAP (unchanged) ====================
const int FL_RPWM = 32, FL_LPWM = 33;
const int FR_RPWM = 25, FR_LPWM = 26;
const int RL_RPWM = 27, RL_LPWM = 14;
const int RR_RPWM = 18, RR_LPWM = 19;
const int MOTOR_ENABLE_PIN = 4;
const int IBUS_RX_PIN = 16;
const int US_TRIG_PIN = 23, US_ECHO_PIN = 13;
const int MQ_PINS[3] = {34, 35, 36};
const int I2C_SDA_PIN = 21, I2C_SCL_PIN = 22;

// ==================== DRIVE SETTINGS ====================
const uint8_t THROTTLE_CHANNEL = 2;   // CH3
const uint8_t STEERING_CHANNEL = 3;   // CH4
const uint8_t ARM_CHANNEL = 4;        // CH5
const int ARM_THRESHOLD = 1600;
const int CHANNEL_CENTER = 1500;
const int CHANNEL_DEADBAND = 40;
const int MAX_PWM = 150;
const int MIN_PWM_TO_MOVE = 35;
const bool INVERT_FL = false, INVERT_FR = true, INVERT_RL = false, INVERT_RR = true;
const bool REVERSE_STEERING = false;

const bool REQUIRE_ARM_FLYSKY = false;           // true = CH5 must be high in FlySky mode
const bool DASHBOARD_REQUIRES_TX_ALLOW = false;  // false = allow laptop/phone Dashboard driving without FlySky TX
const unsigned long HB_TIMEOUT_MS = 600;         // motors stop immediately if no HB for >600 ms
const unsigned long HB_DISARM_MS = 3500;         // only disarm after >3.5 s sustained HB loss (or WS disconnect)
const unsigned long IBUS_TIMEOUT_MS = 500;
const unsigned long CMD_MAX_AGE_MS = 500;        // queued commands older than this are dropped

// ==================== SAFETY SETTINGS ====================
const bool ENABLE_OBSTACLE_STOP = true;
const float OBSTACLE_STOP_CM = 25.0f;
const bool NO_ECHO_BLOCKS_FORWARD = false;       // false = no-echo does not block forward (real <25cm obstacle still stops)
const unsigned long US_TIMEOUT_MS = 500;
const bool ENABLE_TILT_PROTECTION = true;
const float MAX_TILT_DEGREES = 45.0f;
const unsigned long TILT_HOLD_MS = 500;
const unsigned long MPU_TIMEOUT_MS = 500;

// MQ warnings: UNCALIBRATED placeholders in raw ADC counts.
const int MQ_WARN_RAW[3] = {4000, 4000, 4000};
const unsigned long MQ_WARMUP_MS = 60000;

// ==================== COMMAND TRANSPORT ====================
enum CmdType : uint8_t { C_ACQ = 1, C_REL, C_MODE, C_LIMIT, C_CLEAR, C_ARM };
struct Cmd { uint8_t type; uint32_t cid; int32_t a; uint32_t rxMs; char pin[10]; };

enum NetMsgType : uint8_t { N_HELLO = 1, N_PONG, N_ESTOP_ACK };
struct NetMsg { uint8_t type; uint32_t cid; int32_t val; };

struct Hb { bool valid; uint32_t cid; uint32_t seq; int8_t thr; int8_t str; uint32_t rxMs; };

QueueHandle_t cmdQueue = nullptr;
QueueHandle_t netQueue = nullptr;

portMUX_TYPE hbMux = portMUX_INITIALIZER_UNLOCKED;
Hb hbSlot = {false, 0, 0, 0, 0, 0};

portMUX_TYPE stateMux = portMUX_INITIALIZER_UNLOCKED;
volatile uint32_t sharedOwnerId = 0;
volatile bool ownerDisconnectFlag = false;
volatile bool estopLatched = false;

// ==================== STATE ====================
enum Mode : uint8_t { MODE_FLYSKY = 0, MODE_DASH = 1 };
Mode mode = MODE_FLYSKY;
uint32_t ownerId = 0;
bool dashArmed = false;
bool flyNeutral = false;
int speedLimitPct = 50;               // dashboard speed cap (% of MAX_PWM)

Preferences prefs;
bool nvsOk = false;
bool lastPersistedEstop = false;

AsyncWebServer server(80);
AsyncWebSocket ws("/ws");
IBusRx ibus;
Adafruit_MPU6050 mpu;

uint32_t bootId = 0;
uint32_t telSeq = 0;
char resetText[24] = "unknown";

// Rate limiting (AsyncTCP task only)
uint32_t lastHbRxMs = 0;
uint32_t lastPingRxMs = 0;
uint32_t lastCmdRxMs = 0;
// PIN brute-force protection (loop task only)
uint8_t pinFailCount = 0;
uint32_t pinLockUntilMs = 0;

// iBUS
int ch[6] = {0, 0, 0, 0, 0, 0};
uint32_t lastIbusCnt = 0, lastIbusFrameMs = 0, ibusRateBase = 0, ibusRateMs = 0;
int ibusRateHz = 0;
bool ibusOk = false, txAllowed = false;

// Ultrasonic (interrupt-timed, non-blocking)
volatile uint32_t echoStartUs = 0, echoDurUs = 0;
volatile bool echoRose = false, echoDone = false;
bool usWaiting = false;
uint32_t usStartMs = 0, usSampleMs = 0;
float distanceCm = -1.0f;
bool noEcho = true, usStale = true, obstacle = false;

// MPU
bool mpuOk = false;
bool mpuLostFault = false;
uint8_t mpuConsecFail = 0;
float refX = 0, refY = 0, refZ = 1;
float tiltDeg = 0;
bool tiltFault = false;
uint32_t tiltStartMs = 0, mpuSampleMs = 0;
float acc[3] = {0, 0, 0}, gyr[3] = {0, 0, 0}, mpuTemp = 0;

// Gas
int mqRaw[3] = {0, 0, 0};
int mqWarnMask = 0;
uint32_t gasSampleMs = 0;

// Drive outputs
int leftCmd = 0, rightCmd = 0;
bool motorEnabled = false;
const char* stateText = "STOPPED";
const char* whyText = "Boot";
int stateCode = 0;
const char* lastWhy = "";

// timing
uint32_t lastTelMs = 0, lastPrintMs = 0, loopCount = 0, loopWindowMs = 0, maxLoopUs = 0;
uint32_t loopHz = 0, reportedMaxLoopUs = 0;

// ==================== HELPERS ====================
void sendEvent(const char* text) {
  if (ws.count() == 0 || !ws.availableForWriteAll()) return;
  char b[140];
  snprintf(b, sizeof(b), "{\"t\":\"ev\",\"up\":%lu,\"m\":\"%s\"}", (unsigned long)millis(), text);
  ws.textAll(b);
}

void ack(uint32_t cid, char c, bool ok, const char* m) {
  if (!ws.availableForWrite(cid)) return;
  char b[140];
  snprintf(b, sizeof(b), "{\"t\":\"ack\",\"c\":\"%c\",\"ok\":%d,\"m\":\"%s\"}", c, ok ? 1 : 0, m);
  ws.text(cid, b);
}

const char* resetReasonText() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "power-on";
    case ESP_RST_SW: return "software reset";
    case ESP_RST_PANIC: return "panic / crash";
    case ESP_RST_INT_WDT: return "interrupt watchdog";
    case ESP_RST_TASK_WDT: return "task watchdog";
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "BROWNOUT";
    case ESP_RST_DEEPSLEEP: return "deep sleep";
    case ESP_RST_EXT: return "external reset";
    default: return "unknown";
  }
}

void syncSharedOwner(uint32_t id) {
  ownerId = id;
  portENTER_CRITICAL(&stateMux);
  sharedOwnerId = id;
  portEXIT_CRITICAL(&stateMux);
}

// ==================== MOTORS ====================
void writeMotor(int rpwm, int lpwm, int command, bool invert) {
  command = constrain(command, -255, 255);
  if (invert) command = -command;
  if (command > 0) { analogWrite(lpwm, 0); analogWrite(rpwm, command); }
  else if (command < 0) { analogWrite(rpwm, 0); analogWrite(lpwm, -command); }
  else { analogWrite(rpwm, 0); analogWrite(lpwm, 0); }
}

void applyMotors(int left, int right) {
  left = constrain(left, -MAX_PWM, MAX_PWM);
  right = constrain(right, -MAX_PWM, MAX_PWM);
  leftCmd = left; rightCmd = right;
  if (left == 0 && right == 0) {
    writeMotor(FL_RPWM, FL_LPWM, 0, INVERT_FL); writeMotor(RL_RPWM, RL_LPWM, 0, INVERT_RL);
    writeMotor(FR_RPWM, FR_LPWM, 0, INVERT_FR); writeMotor(RR_RPWM, RR_LPWM, 0, INVERT_RR);
    digitalWrite(MOTOR_ENABLE_PIN, LOW);
    motorEnabled = false;
    return;
  }
  digitalWrite(MOTOR_ENABLE_PIN, HIGH);
  motorEnabled = true;
  writeMotor(FL_RPWM, FL_LPWM, left, INVERT_FL);  writeMotor(RL_RPWM, RL_LPWM, left, INVERT_RL);
  writeMotor(FR_RPWM, FR_LPWM, right, INVERT_FR); writeMotor(RR_RPWM, RR_LPWM, right, INVERT_RR);
}

int channelToCommand(int value) {
  int offset = value - CHANNEL_CENTER;
  if (abs(offset) <= CHANNEL_DEADBAND) return 0;
  int c = (offset > 0) ? map(offset, CHANNEL_DEADBAND, 500, 0, MAX_PWM)
                       : map(offset, -500, -CHANNEL_DEADBAND, -MAX_PWM, 0);
  c = constrain(c, -MAX_PWM, MAX_PWM);
  return (abs(c) < MIN_PWM_TO_MOVE) ? 0 : c;
}

// dashboard value -100..100 (%) -> PWM, honouring the speed limit
int dashToCommand(int pct) {
  if (abs(pct) < 4) return 0;
  int maxEff = MAX_PWM * speedLimitPct / 100;
  if (maxEff < MIN_PWM_TO_MOVE) maxEff = MIN_PWM_TO_MOVE;
  int mag = map(abs(pct), 4, 100, MIN_PWM_TO_MOVE, maxEff);
  return pct > 0 ? mag : -mag;
}

// ==================== SENSORS ====================
void IRAM_ATTR echoISR() {
  if (gpio_get_level((gpio_num_t)US_ECHO_PIN)) { echoStartUs = micros(); echoRose = true; }
  else if (echoRose) { echoDurUs = micros() - echoStartUs; echoRose = false; echoDone = true; }
}

void updateUltrasonic(uint32_t now) {
  if (!usWaiting) {
    if (now - usStartMs >= 100) {
      usStartMs = now; echoDone = false; echoRose = false; usWaiting = true;
      digitalWrite(US_TRIG_PIN, HIGH); delayMicroseconds(10); digitalWrite(US_TRIG_PIN, LOW);
    }
  } else {
    if (echoDone) {
      uint32_t d = echoDurUs;
      if (d > 100 && d < 25000) { distanceCm = d * 0.0343f / 2.0f; noEcho = false; }
      else { distanceCm = -1.0f; noEcho = true; }
      usWaiting = false; usSampleMs = now;
    } else if (now - usStartMs >= 30) {
      distanceCm = -1.0f; noEcho = true; usWaiting = false; usSampleMs = now;
    }
  }
  usStale = (usSampleMs == 0) || (now - usSampleMs > US_TIMEOUT_MS);
  obstacle = (!noEcho && !usStale && distanceCm < OBSTACLE_STOP_CM);
}

bool readAccelNorm(float& x, float& y, float& z) {
  sensors_event_t a, g, t;
  mpu.getEvent(&a, &g, &t);
  acc[0] = a.acceleration.x; acc[1] = a.acceleration.y; acc[2] = a.acceleration.z;
  gyr[0] = g.gyro.x; gyr[1] = g.gyro.y; gyr[2] = g.gyro.z;
  mpuTemp = t.temperature;
  if (isnan(acc[0]) || isnan(acc[1]) || isnan(acc[2])) return false;
  float m = sqrtf(acc[0] * acc[0] + acc[1] * acc[1] + acc[2] * acc[2]);
  if (m < 1.0f) return false;
  x = acc[0] / m; y = acc[1] / m; z = acc[2] / m;
  return true;
}

void calibrateUpright() {
  float sx = 0, sy = 0, sz = 0; int n = 0;
  for (int i = 0; i < 30; i++) {
    float x, y, z;
    if (readAccelNorm(x, y, z)) { sx += x; sy += y; sz += z; n++; }
    delay(20);
  }
  float m = sqrtf(sx * sx + sy * sy + sz * sz);
  if (n > 0 && m > 0.01f) { refX = sx / m; refY = sy / m; refZ = sz / m; }
}

void updateMPU(uint32_t now) {
  static uint32_t last = 0;
  if (!mpuOk || now - last < 50) return;
  last = now;
  float x, y, z;
  if (!readAccelNorm(x, y, z)) {
    mpuConsecFail++;
    if (mpuConsecFail >= 5 || (mpuSampleMs != 0 && now - mpuSampleMs > MPU_TIMEOUT_MS)) {
      mpuOk = false;
      mpuLostFault = true;
      tiltFault = false;
      dashArmed = false;
      flyNeutral = false;
      applyMotors(0, 0);
      sendEvent("MPU6050 lost - rover stopped and disarmed");
    }
    return;
  }
  mpuConsecFail = 0;
  mpuSampleMs = now;
  float dot = constrain(x * refX + y * refY + z * refZ, -1.0f, 1.0f);
  tiltDeg = acosf(dot) * 180.0f / PI;
  if (tiltDeg > MAX_TILT_DEGREES) {
    if (tiltStartMs == 0) tiltStartMs = now;
    if (now - tiltStartMs >= TILT_HOLD_MS) tiltFault = true;
  } else {
    tiltStartMs = 0;
    if (tiltDeg < MAX_TILT_DEGREES - 5.0f) tiltFault = false;
  }
}

void updateGas(uint32_t now) {
  static uint32_t last = 0;
  if (now - last < 200) return;
  last = now; gasSampleMs = now;
  mqWarnMask = 0;
  for (int i = 0; i < 3; i++) {
    long sum = 0;
    for (int k = 0; k < 8; k++) sum += analogRead(MQ_PINS[i]);
    mqRaw[i] = sum / 8;
    if (now > MQ_WARMUP_MS && mqRaw[i] >= MQ_WARN_RAW[i]) mqWarnMask |= (1 << i);
  }
}

void updateRadio(uint32_t now) {
  ibus.loop();
  for (int i = 0; i < 6; i++) ch[i] = ibus.readChannel(i);
  if (ibus.cnt_rec != lastIbusCnt) { lastIbusCnt = ibus.cnt_rec; lastIbusFrameMs = now; }
  if (now - ibusRateMs >= 1000) {
    ibusRateHz = (int)((lastIbusCnt - ibusRateBase) * 1000UL / (now - ibusRateMs));
    ibusRateBase = lastIbusCnt; ibusRateMs = now;
  }
  ibusOk = lastIbusFrameMs != 0 && (now - lastIbusFrameMs < IBUS_TIMEOUT_MS) &&
           ch[THROTTLE_CHANNEL] >= 900 && ch[THROTTLE_CHANNEL] <= 2100 &&
           ch[STEERING_CHANNEL] >= 900 && ch[STEERING_CHANNEL] <= 2100;
  txAllowed = !DASHBOARD_REQUIRES_TX_ALLOW || (ibusOk && ch[ARM_CHANNEL] >= ARM_THRESHOLD);
}

// ==================== NVS PERSISTENCE (loop context) ====================
void syncEstopNvs() {
  bool cur = estopLatched;
  if (cur == lastPersistedEstop) return;
  if (!nvsOk) {
    lastPersistedEstop = cur;
    return;
  }
  if (prefs.putBool("estop", cur) > 0) {
    lastPersistedEstop = cur;
  } else {
    nvsOk = false;
    sendEvent("NVS write failed - E-stop persistence degraded");
  }
}

// ==================== NETWORK OUTBOUND (loop context only) ====================
void sendHelloTo(uint32_t cid) {
  AsyncWebSocketClient* c = ws.client(cid);
  if (!c) return;
  char b[520];
  snprintf(b, sizeof(b),
    "{\"t\":\"hello\",\"pv\":%d,\"fw\":\"%s\",\"boot\":%lu,\"reset\":\"%s\",\"cid\":%lu,\"maxpwm\":%d,"
    "\"tilt\":%.0f,\"obs\":%.0f,\"hb\":%lu,\"gw\":[%d,%d,%d],\"warm\":%lu,\"pin\":%d,\"txreq\":%d,\"echoblk\":%d,\"armthr\":%d,\"nvs\":%d}",
    PROTOCOL_VERSION, FW_VERSION, (unsigned long)bootId, resetText, (unsigned long)c->id(), MAX_PWM,
    MAX_TILT_DEGREES, OBSTACLE_STOP_CM, HB_TIMEOUT_MS, MQ_WARN_RAW[0], MQ_WARN_RAW[1], MQ_WARN_RAW[2],
    MQ_WARMUP_MS, CONTROL_PIN[0] ? 1 : 0, DASHBOARD_REQUIRES_TX_ALLOW ? 1 : 0, NO_ECHO_BLOCKS_FORWARD ? 1 : 0, ARM_THRESHOLD, nvsOk ? 1 : 0);
  c->text(b);
}

void processNetOutbound() {
  NetMsg nm;
  while (xQueueReceive(netQueue, &nm, 0) == pdTRUE) {
    switch (nm.type) {
      case N_HELLO:
        sendHelloTo(nm.cid);
        break;
      case N_PONG: {
        if (!ws.availableForWrite(nm.cid)) break;
        char b[48];
        snprintf(b, sizeof(b), "{\"t\":\"pong\",\"c\":%ld}", (long)nm.val);
        ws.text(nm.cid, b);
        break;
      }
      case N_ESTOP_ACK:
        ack(nm.cid, 'E', true, "E-STOP latched");
        break;
    }
  }
}

// ==================== COMMAND HANDLING (loop context) ====================
Hb copyHb() { Hb h; portENTER_CRITICAL(&hbMux); h = hbSlot; portEXIT_CRITICAL(&hbMux); return h; }
void resetHb() { portENTER_CRITICAL(&hbMux); hbSlot = {false, 0, 0, 0, 0, 0}; portEXIT_CRITICAL(&hbMux); }

void processCommands(uint32_t now) {
  Cmd c;
  while (xQueueReceive(cmdQueue, &c, 0) == pdTRUE) {
    if (now - c.rxMs > CMD_MAX_AGE_MS) {
      ack(c.cid, '?', false, "Command expired");
      continue;
    }
    bool isOwner = (c.cid == ownerId && ownerId != 0);
    switch (c.type) {
      case C_ACQ:
        if (ownerId != 0 && ws.client(ownerId) && ownerId != c.cid) { ack(c.cid, 'A', false, "Control held by another client"); break; }
        if (CONTROL_PIN[0]) {
          if (now < pinLockUntilMs) { ack(c.cid, 'A', false, "PIN locked - wait"); break; }
          if (strcmp(c.pin, CONTROL_PIN) != 0) {
            pinFailCount++;
            if (pinFailCount >= 3) { pinLockUntilMs = now + 2000; pinFailCount = 0; }
            ack(c.cid, 'A', false, "Wrong PIN");
            break;
          }
          pinFailCount = 0;
        }
        syncSharedOwner(c.cid);
        dashArmed = false; mode = MODE_FLYSKY; flyNeutral = false; resetHb();
        ack(c.cid, 'A', true, "Control acquired (FlySky mode, disarmed)");
        sendEvent("Controller changed");
        break;
      case C_REL:
        if (!isOwner) { ack(c.cid, 'R', false, "Not the controller"); break; }
        syncSharedOwner(0);
        dashArmed = false; mode = MODE_FLYSKY; flyNeutral = false; resetHb();
        ack(c.cid, 'R', true, "Control released");
        sendEvent("Control released");
        break;
      case C_MODE:
        if (!isOwner) { ack(c.cid, 'M', false, "Acquire control first"); break; }
        if (c.a == 1 && estopLatched) { ack(c.cid, 'M', false, "E-stop latched"); break; }
        mode = c.a ? MODE_DASH : MODE_FLYSKY; dashArmed = false; flyNeutral = false; resetHb();
        applyMotors(0, 0);
        ack(c.cid, 'M', true, c.a ? "Dashboard mode (disarmed, motors zero)" : "FlySky mode (centre throttle to start)");
        sendEvent(c.a ? "Mode: DASHBOARD" : "Mode: FLYSKY");
        break;
      case C_LIMIT:
        if (!isOwner) { ack(c.cid, 'L', false, "Not the controller"); break; }
        speedLimitPct = constrain((int)c.a, 10, 100);
        ack(c.cid, 'L', true, "Speed limit set");
        break;
      case C_CLEAR: {
        if (!isOwner) { ack(c.cid, 'C', false, "Acquire control first"); break; }
        bool neutral = !ibusOk || abs(ch[THROTTLE_CHANNEL] - CHANNEL_CENTER) <= CHANNEL_DEADBAND;
        if (!neutral) { ack(c.cid, 'C', false, "Centre the FlySky throttle first"); break; }
        if (tiltFault && ENABLE_TILT_PROTECTION) { ack(c.cid, 'C', false, "Tilt fault active"); break; }
        estopLatched = false; dashArmed = false; flyNeutral = false; mode = MODE_FLYSKY; resetHb();
        ack(c.cid, 'C', true, "E-stop cleared. Rover disarmed.");
        sendEvent("E-stop cleared");
        break;
      }
      case C_ARM: {
        Hb h = copyHb();
        bool fresh = h.valid && h.cid == c.cid && (now - h.rxMs <= HB_TIMEOUT_MS);
        if (!isOwner || mode != MODE_DASH) { ack(c.cid, 'Y', false, "Need control + Dashboard mode"); break; }
        if (estopLatched) { ack(c.cid, 'Y', false, "E-stop latched"); break; }
        if (tiltFault && ENABLE_TILT_PROTECTION) { ack(c.cid, 'Y', false, "Tilt fault active"); break; }
        if (!txAllowed) { ack(c.cid, 'Y', false, "Transmitter permission (CH5) missing"); break; }
        if (!fresh || h.thr != 0 || h.str != 0) { ack(c.cid, 'Y', false, "Hold the pad centred, then arm"); break; }
        mpuLostFault = false;
        dashArmed = true;
        ack(c.cid, 'Y', true, "Armed");
        sendEvent("Dashboard ARMED");
        break;
      }
    }
  }
}

// ==================== DRIVE / SAFETY STATE MACHINE ====================
void driveUpdate(uint32_t now) {
  const char* why = nullptr;
  int thrCmd = 0, strCmd = 0;

  // Immediate disconnect handling from WS_EVT_DISCONNECT or vanished client
  bool disconnected = false;
  portENTER_CRITICAL(&stateMux);
  if (ownerDisconnectFlag) {
    ownerDisconnectFlag = false;
    disconnected = true;
  }
  portEXIT_CRITICAL(&stateMux);

  if (disconnected || (ownerId != 0 && !ws.client(ownerId))) {
    syncSharedOwner(0);
    dashArmed = false;
    if (mode == MODE_DASH) {
      mode = MODE_FLYSKY;
      flyNeutral = false;
    }
    resetHb();
    sendEvent("Controller disconnected - motors stopped");
  }

  // 1 E-stop, 2 tilt / MPU loss
  if (estopLatched) { why = "E-STOP latched"; }
  else if (ENABLE_TILT_PROTECTION && mpuLostFault) { why = "MPU6050 lost"; }
  else if (ENABLE_TILT_PROTECTION && mpuOk && tiltFault) { why = "Tilt fault"; }

  if (why) {
    dashArmed = false; flyNeutral = false;
  } else if (mode == MODE_FLYSKY) {
    if (!ibusOk) { why = "No iBUS data"; flyNeutral = false; }
    else {
      if (abs(ch[THROTTLE_CHANNEL] - CHANNEL_CENTER) <= CHANNEL_DEADBAND) flyNeutral = true;
      if (!flyNeutral) why = "Centre throttle first";
      else if (REQUIRE_ARM_FLYSKY && ch[ARM_CHANNEL] < ARM_THRESHOLD) why = "Not armed (CH5)";
      else {
        thrCmd = channelToCommand(ch[THROTTLE_CHANNEL]);
        strCmd = channelToCommand(ch[STEERING_CHANNEL]);
        if (REVERSE_STEERING) strCmd = -strCmd;
      }
    }
  } else {  // dashboard
    Hb h = copyHb();
    uint32_t hbAge = h.valid ? (now - h.rxMs) : 999999UL;
    bool fresh = h.valid && h.cid == ownerId && (hbAge <= HB_TIMEOUT_MS);
    bool keepArmed = h.valid && h.cid == ownerId && (hbAge <= HB_DISARM_MS);
    if (ownerId == 0) why = "No controller";
    else if (!txAllowed) { why = "Transmitter permission lost"; dashArmed = false; }
    else if (!keepArmed) { why = "Heartbeat timeout"; dashArmed = false; }
    else if (!dashArmed) why = "Disarmed - press Arm";
    else if (!fresh) { why = "Heartbeat stale - motors paused"; }
    else { thrCmd = dashToCommand(h.thr); strCmd = dashToCommand(h.str); }
  }

  int l = 0, r = 0;
  if (!why) {
    l = constrain(thrCmd + strCmd, -MAX_PWM, MAX_PWM);
    r = constrain(thrCmd - strCmd, -MAX_PWM, MAX_PWM);
    // 3 obstacle: blocks forward motion AND any skid-steer mix that drives either track forward
    bool usUnavailable = noEcho || usStale;
    bool obsBlocked = ENABLE_OBSTACLE_STOP && (obstacle || (NO_ECHO_BLOCKS_FORWARD && usUnavailable));
    if (obsBlocked && (thrCmd > 0 || l > 0 || r > 0)) {
      why = obstacle ? "Obstacle ahead" : "Obstacle sensing unavailable";
      l = 0; r = 0;
    }
  }
  applyMotors(l, r);

  if (why) { stateText = "STOPPED"; whyText = why; stateCode = 0; }
  else if (l == 0 && r == 0) { stateText = "READY"; whyText = "Sticks centred"; stateCode = 1; }
  else { stateText = mode == MODE_DASH ? "DRIVING (dashboard)" : "DRIVING (FlySky)"; whyText = "Command permitted"; stateCode = 2; }

  if (strcmp(why ? why : "", lastWhy) != 0 && (why || lastWhy[0])) {   // report transitions only
    char b[72]; snprintf(b, sizeof(b), "%s: %s", stateText, whyText);
    sendEvent(b);
  }
  lastWhy = why ? why : "";
}

// ==================== WEBSOCKET (AsyncTCP task context) ====================
void enqueueNet(uint8_t type, uint32_t cid, int32_t val) {
  NetMsg nm = {type, cid, val};
  xQueueSend(netQueue, &nm, 0);
}

void enqueueCmd(uint8_t type, uint32_t cid, int32_t a, const char* pin, uint32_t now) {
  Cmd c; memset(&c, 0, sizeof(c));
  c.type = type; c.cid = cid; c.a = a; c.rxMs = now;
  if (pin) strlcpy(c.pin, pin, sizeof(c.pin));
  xQueueSend(cmdQueue, &c, 0);
}

bool parseLongStrict(const char* s, long& out) {
  if (!s || !*s) return false;
  char* endp = nullptr;
  long v = strtol(s, &endp, 10);
  if (endp == s || *endp != '\0') return false;
  out = v;
  return true;
}

void handleMessage(AsyncWebSocketClient* cl, char* m, size_t len) {
  uint32_t cid = cl->id();
  uint32_t now = millis();

  switch (m[0]) {
    case 'E':
      if (len != 1) return;
      estopLatched = true;
      gpio_set_level((gpio_num_t)MOTOR_ENABLE_PIN, 0);   // immediate hardware disable
      enqueueNet(N_ESTOP_ACK, cid, 0);
      break;

    case 'H': {
      if (now - lastHbRxMs < 15) return;   // max ~66 Hz
      lastHbRxMs = now;
      long seq = 0; int t = 0, s = 0, consumed = 0;
      if (sscanf(m, "H,%ld,%d,%d%n", &seq, &t, &s, &consumed) != 3) return;
      if ((size_t)consumed != len) return;
      if (t < -100 || t > 100 || s < -100 || s > 100 || seq <= 0) return;

      portENTER_CRITICAL(&stateMux);
      bool okOwner = (cid == sharedOwnerId && sharedOwnerId != 0);
      portEXIT_CRITICAL(&stateMux);
      if (!okOwner) return;

      portENTER_CRITICAL(&hbMux);
      if (!(hbSlot.valid && hbSlot.cid == cid && (uint32_t)seq <= hbSlot.seq)) {
        hbSlot.valid = true; hbSlot.cid = cid; hbSlot.seq = (uint32_t)seq;
        hbSlot.thr = (int8_t)t; hbSlot.str = (int8_t)s; hbSlot.rxMs = now;
      }
      portEXIT_CRITICAL(&hbMux);
      break;
    }

    case 'P': {
      if (len < 3 || m[1] != ',') return;
      if (now - lastPingRxMs < 100) return;   // max 10 Hz
      lastPingRxMs = now;
      long v = 0;
      if (!parseLongStrict(m + 2, v)) return;
      enqueueNet(N_PONG, cid, (int32_t)v);
      break;
    }

    case 'A':
      if (len > 1 && m[1] != ',') return;
      if (now - lastCmdRxMs < 50) return;
      lastCmdRxMs = now;
      enqueueCmd(C_ACQ, cid, 0, len > 1 ? m + 2 : "", now);
      break;

    case 'R':
      if (len != 1) return;
      if (now - lastCmdRxMs < 50) return;
      lastCmdRxMs = now;
      enqueueCmd(C_REL, cid, 0, nullptr, now);
      break;

    case 'M':
      if (len != 3 || m[1] != ',' || (m[2] != '0' && m[2] != '1')) return;
      if (now - lastCmdRxMs < 50) return;
      lastCmdRxMs = now;
      enqueueCmd(C_MODE, cid, (m[2] == '1') ? 1 : 0, nullptr, now);
      break;

    case 'L': {
      if (len < 3 || m[1] != ',') return;
      if (now - lastCmdRxMs < 50) return;
      lastCmdRxMs = now;
      long v = 0;
      if (!parseLongStrict(m + 2, v)) return;
      enqueueCmd(C_LIMIT, cid, (int32_t)v, nullptr, now);
      break;
    }

    case 'C':
      if (len != 1) return;
      if (now - lastCmdRxMs < 50) return;
      lastCmdRxMs = now;
      enqueueCmd(C_CLEAR, cid, 0, nullptr, now);
      break;

    case 'Y':
      if (len != 1) return;
      if (now - lastCmdRxMs < 50) return;
      lastCmdRxMs = now;
      enqueueCmd(C_ARM, cid, 0, nullptr, now);
      break;

    default:
      break;
  }
}

void onWsEvent(AsyncWebSocket*, AsyncWebSocketClient* client, AwsEventType type, void* arg, uint8_t* data, size_t len) {
  if (type == WS_EVT_CONNECT) {
    enqueueNet(N_HELLO, client->id(), 0);
  } else if (type == WS_EVT_DISCONNECT) {
    uint32_t cid = client->id();
    portENTER_CRITICAL(&stateMux);
    if (cid == sharedOwnerId && sharedOwnerId != 0) {
      sharedOwnerId = 0;
      ownerDisconnectFlag = true;
    }
    portEXIT_CRITICAL(&stateMux);
    portENTER_CRITICAL(&hbMux);
    if (hbSlot.cid == cid) hbSlot = {false, 0, 0, 0, 0, 0};
    portEXIT_CRITICAL(&hbMux);
  } else if (type == WS_EVT_DATA) {
    AwsFrameInfo* info = (AwsFrameInfo*)arg;
    if (!(info->final && info->index == 0 && info->len == len && info->opcode == WS_TEXT)) return;
    if (len == 0 || len > 40) return;
    char buf[44];
    memcpy(buf, data, len); buf[len] = 0;
    handleMessage(client, buf, len);
  }
}

// ==================== TELEMETRY ====================
void sendTelemetry(uint32_t now) {
  if (ws.count() == 0) return;
  static char b[1024];
  char dist[12];
  if (noEcho || usStale) strcpy(dist, "null"); else snprintf(dist, sizeof(dist), "%.1f", distanceCm);
  uint32_t ibAge = lastIbusFrameMs ? now - lastIbusFrameMs : 99999;
  uint32_t usAge = usSampleMs ? now - usSampleMs : 99999;
  uint32_t mpAge = mpuSampleMs ? now - mpuSampleMs : 99999;
  uint32_t gAge = gasSampleMs ? now - gasSampleMs : 99999;
  Hb h = copyHb();
  long hba = h.valid ? (long)(now - h.rxMs) : -1;
  uint32_t warm = now < MQ_WARMUP_MS ? MQ_WARMUP_MS - now : 0;
  int n = snprintf(b, sizeof(b),
    "{\"t\":\"tel\",\"pv\":%d,\"seq\":%lu,\"boot\":%lu,\"up\":%lu,\"mode\":%d,\"sc\":%d,\"state\":\"%s\",\"why\":\"%s\","
    "\"est\":%d,\"own\":%lu,\"arm\":%d,\"lim\":%d,\"l\":%d,\"r\":%d,\"en\":%d,"
    "\"ibv\":%d,\"ibf\":%lu,\"ibr\":%d,\"iba\":%lu,\"ch\":[%d,%d,%d,%d,%d,%d],\"txok\":%d,\"hba\":%ld,"
    "\"dist\":%s,\"dage\":%lu,\"obs\":%d,"
    "\"tilt\":%.1f,\"tf\":%d,\"mpu\":%d,\"mage\":%lu,\"a\":[%.2f,%.2f,%.2f],\"g\":[%.2f,%.2f,%.2f],\"mt\":%.1f,"
    "\"mq\":[%d,%d,%d],\"mw\":%d,\"gage\":%lu,\"wr\":%lu,"
    "\"heap\":%lu,\"minh\":%lu,\"lhz\":%lu,\"lmax\":%lu,\"cli\":%u}",
    PROTOCOL_VERSION, (unsigned long)telSeq++, (unsigned long)bootId, (unsigned long)now, (int)mode, stateCode, stateText, whyText,
    estopLatched ? 1 : 0, (unsigned long)ownerId, dashArmed ? 1 : 0, speedLimitPct, leftCmd, rightCmd, motorEnabled ? 1 : 0,
    ibusOk ? 1 : 0, (unsigned long)lastIbusCnt, ibusRateHz, (unsigned long)ibAge, ch[0], ch[1], ch[2], ch[3], ch[4], ch[5], txAllowed ? 1 : 0, hba,
    dist, (unsigned long)usAge, obstacle ? 1 : 0,
    tiltDeg, tiltFault ? 1 : 0, mpuOk ? 1 : 0, (unsigned long)mpAge, acc[0], acc[1], acc[2], gyr[0], gyr[1], gyr[2], mpuTemp,
    mqRaw[0], mqRaw[1], mqRaw[2], mqWarnMask, (unsigned long)gAge, (unsigned long)warm,
    (unsigned long)ESP.getFreeHeap(), (unsigned long)ESP.getMinFreeHeap(), (unsigned long)loopHz, (unsigned long)reportedMaxLoopUs, (unsigned)ws.count());
  if (n > 0 && n < (int)sizeof(b)) ws.textAll(b, n);
}

// ==================== EVENTS ====================
void detectEvents() {
  static bool pEst = false, pTilt = false, pObs = false, pIb = false, pGas = false;
  bool gas = mqWarnMask != 0;
  if (estopLatched != pEst) { sendEvent(estopLatched ? "E-STOP LATCHED" : "E-stop released"); pEst = estopLatched; }
  if (tiltFault != pTilt) { sendEvent(tiltFault ? "Tilt fault" : "Tilt fault cleared"); pTilt = tiltFault; }
  if (obstacle != pObs) { sendEvent(obstacle ? "Obstacle detected" : "Obstacle cleared"); pObs = obstacle; }
  if (ibusOk != pIb) { sendEvent(ibusOk ? "iBUS link restored" : "iBUS link lost"); pIb = ibusOk; }
  if (gas != pGas) { sendEvent(gas ? "Gas warning (raw threshold exceeded)" : "Gas warning cleared"); pGas = gas; }
}

// ==================== SETUP / LOOP ====================
void setup() {
  pinMode(MOTOR_ENABLE_PIN, OUTPUT);
  digitalWrite(MOTOR_ENABLE_PIN, LOW);          // motors disabled before anything else

  Serial.begin(115200);
  delay(500);
  const int mp[] = {FL_RPWM, FL_LPWM, FR_RPWM, FR_LPWM, RL_RPWM, RL_LPWM, RR_RPWM, RR_LPWM};
  for (int i = 0; i < 8; i++) { pinMode(mp[i], OUTPUT); analogWrite(mp[i], 0); }

  bootId = esp_random();
  strlcpy(resetText, resetReasonText(), sizeof(resetText));
  Serial.printf("\nJATAYU v%s boot %lu, reset: %s\n", FW_VERSION, (unsigned long)bootId, resetText);

  // NVS persistent E-stop latch (conservative fail-safe on NVS error)
  if (prefs.begin("jatayu", false)) {
    nvsOk = true;
    estopLatched = prefs.getBool("estop", false);
    lastPersistedEstop = estopLatched;
    Serial.printf("NVS OK, persisted estop=%d\n", estopLatched ? 1 : 0);
  } else {
    nvsOk = false;
    estopLatched = true;
    lastPersistedEstop = true;
    Serial.println("WARNING: NVS init failed - latching E-STOP conservatively.");
  }

  pinMode(US_TRIG_PIN, OUTPUT); digitalWrite(US_TRIG_PIN, LOW);
  pinMode(US_ECHO_PIN, INPUT);
  attachInterrupt(digitalPinToInterrupt(US_ECHO_PIN), echoISR, CHANGE);

  analogReadResolution(12);
  for (int i = 0; i < 3; i++) analogSetPinAttenuation(MQ_PINS[i], ADC_11db);

  Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);
  Wire.setTimeOut(100);
  if (mpu.begin()) {
    mpuOk = true;
    mpu.setAccelerometerRange(MPU6050_RANGE_8_G);
    mpu.setGyroRange(MPU6050_RANGE_500_DEG);
    mpu.setFilterBandwidth(MPU6050_BAND_21_HZ);
    Serial.println("MPU6050 found - keep rover level and still...");
    calibrateUpright();
    mpuSampleMs = millis();
  } else {
    Serial.println("WARNING: MPU6050 not found. Tilt protection unavailable.");
  }

  Serial2.begin(115200, SERIAL_8N1, IBUS_RX_PIN, 17);
  ibus.begin(Serial2);

  cmdQueue = xQueueCreate(8, sizeof(Cmd));
  netQueue = xQueueCreate(16, sizeof(NetMsg));

  WiFi.mode(WIFI_AP);
  WiFi.softAP(WIFI_SSID, WIFI_PASS, 6, 0, MAX_WS_CLIENTS);
  WiFi.setSleep(false);
  Serial.print("Dashboard: http://"); Serial.println(WiFi.softAPIP());

  ws.onEvent(onWsEvent);
  server.addHandler(&ws);
  server.on("/", HTTP_GET, [](AsyncWebServerRequest* r) {
    AsyncWebServerResponse* res = r->beginResponse(200, "text/html", DASHBOARD_HTML_GZ, sizeof(DASHBOARD_HTML_GZ));
    res->addHeader("Content-Encoding", "gzip");
    res->addHeader("Cache-Control", "no-store");
    r->send(res);
  });
  server.onNotFound([](AsyncWebServerRequest* r) { r->send(404, "text/plain", "Not found"); });
  server.begin();

#if ESP_ARDUINO_VERSION_MAJOR >= 3
  esp_task_wdt_config_t wcfg = {.timeout_ms = 3000, .idle_core_mask = 0, .trigger_panic = true};
  esp_task_wdt_reconfigure(&wcfg);
#else
  esp_task_wdt_init(3, true);
#endif
  esp_task_wdt_add(NULL);

  applyMotors(0, 0);
  Serial.println("Setup complete. Rover is DISARMED.");
}

void loop() {
  uint32_t t0 = micros();
  uint32_t now = millis();
  esp_task_wdt_reset();

  updateRadio(now);
  updateUltrasonic(now);
  updateMPU(now);
  updateGas(now);
  processNetOutbound();
  processCommands(now);
  driveUpdate(now);
  syncEstopNvs();
  detectEvents();

  if (now - lastTelMs >= 100) { lastTelMs = now; sendTelemetry(now); }
  if (now - loopWindowMs >= 1000) {
    loopHz = loopCount; loopCount = 0; loopWindowMs = now;
    reportedMaxLoopUs = maxLoopUs; maxLoopUs = 0;
    ws.cleanupClients(MAX_WS_CLIENTS);
  }
  if (now - lastPrintMs >= 1000) {
    lastPrintMs = now;
    char dbuf[12];
    if (noEcho || usStale) strcpy(dbuf, "none"); else snprintf(dbuf, sizeof(dbuf), "%.1f", distanceCm);
    Serial.printf("%s | %s | L%d R%d | iBUS %s | dist %s | tilt %.1f | MQ %d/%d/%d | heap %lu | loop %luHz max %luus\n",
      stateText, whyText, leftCmd, rightCmd, ibusOk ? "ok" : "--", dbuf,
      tiltDeg, mqRaw[0], mqRaw[1], mqRaw[2], (unsigned long)ESP.getFreeHeap(), (unsigned long)loopHz, (unsigned long)reportedMaxLoopUs);
  }

  loopCount++;
  uint32_t dt = micros() - t0;
  if (dt > maxLoopUs) maxLoopUs = dt;
  delay(1);
}
