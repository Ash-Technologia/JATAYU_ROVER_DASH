import { createGraphBuffer, drawGraph, GRAPH_KEYS, GRAPH_LABELS, pushGraphSample, resetGraphBuffer } from "./graph";
import { parseReplayFile, SessionStore } from "./replay";
import { Rover3DViewer } from "./rover3d";
import type { GraphKey, HelloMsg, InboundMsg, ReplaySession, SafetyIncident, StageState, TelMsg } from "./types";

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

const HOST = new URLSearchParams(location.search).get("host") || location.host || "192.168.4.1";
const EXPECTED_PV = 1;
const STAGES = [
  "Local interface loaded",
  "Communication established",
  "Firmware identified",
  "Protocol verified",
  "Configuration received",
  "First telemetry received",
  "System readiness evaluated"
];

let ws: WebSocket | null = null;
let H: HelloMsg | null = null;
let S: TelMsg | null = null;
let failed = false;
let booted = false;
let cid = 0;
let seq = 0;
let thr = 0;
let str = 0;
let att = 0;
let lastRx = 0;
let lastSeq: number | null = null;
let lost = 0;
let rxc = 0;
let rtt: number | null = null;
let bootId: number | null = null;
let reconT: number | null = null;
let confirmT: number | null = null;
let ptilt: number | null = null;
let mind: number | null = null;
const sessionStartMs = Date.now();

let replayActive = false;
let replayData: ReplaySession | null = null;
let replayIdx = 0;
let replayPlaying = false;
let replayTimer: number | null = null;
let replaySpeed = 1;
let demoActive = false;
let demoPaused = false;
let demoTimer: number | null = null;
let demoTick = 0;
let demoLimit = 65;
let demoArmed = true;
let demoEstop = false;
let demoMode = 1;
let wakeLock: WakeLockSentinel | null = null;

const graphBuf = createGraphBuffer();
const store = new SessionStore();
const incidents: SafetyIncident[] = [];
let prevFlags = { est: false, tf: false, obs: false, mpuLost: false, ibLost: false };

// ---- 3D Viewers
$("bootHost").textContent = `TARGET: ws://${HOST}/ws`;
const rover3dBoot = new Rover3DViewer($<HTMLCanvasElement>("c3d-boot"));
const rover3dMain = new Rover3DViewer($<HTMLCanvasElement>("c3d"));
$("bResetCam").onclick = () => rover3dMain.resetCamera();

// ---- Scroll reveal
const revObs = new IntersectionObserver(
  (entries) => entries.forEach((e) => e.isIntersecting && e.target.classList.add("in")),
  { threshold: 0.08 }
);
document.querySelectorAll(".reveal").forEach((el) => revObs.observe(el));

// ---- Navigation
let activeView = window.innerWidth <= 760 ? "drive" : "overview";
function setView(view: string): void {
  activeView = view;
  document.querySelectorAll<HTMLElement>(".view-pane").forEach((pane) => {
    const list = (pane.dataset.views || "").split(" ");
    pane.classList.toggle("active", list.includes(view));
  });
  document.querySelectorAll<HTMLButtonElement>("#topNav button, #mobTabs button").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });
  if (view === "overview") {
    rover3dMain.setPaused(false);
    rover3dMain.resize();
  } else {
    rover3dMain.setPaused(true);
  }
  if (view === "telemetry") drawGraph($<HTMLCanvasElement>("cv"), graphBuf, H);
}
document.querySelectorAll<HTMLButtonElement>("#topNav button, #mobTabs button").forEach((btn) => {
  btn.onclick = () => btn.dataset.view && setView(btn.dataset.view);
});
setView(activeView);

// ---- Boot Screen
$("stages").innerHTML = STAGES.map((s, i) => `<li id="s${i}">${s}</li>`).join("");
$("seg").innerHTML = STAGES.map(() => "<i></i>").join("");

function setStage(i: number, st: StageState, text?: string): void {
  const li = $("s" + i);
  li.className = st;
  li.textContent = text ? `${STAGES[i]} — ${text}` : STAGES[i];
  const seg = $("seg").children[i] as HTMLElement | undefined;
  if (seg) seg.className = st;
  $("bootStageTag").textContent = `STAGE ${Math.min(7, i + 1)} / 7`;
}

function blog(m: string): void {
  const d = document.createElement("div");
  d.textContent = `${Math.round(performance.now())} ms  ${m}`;
  $("blog").prepend(d);
}

function stageReset(): void {
  STAGES.forEach((_s, i) => setStage(i, ""));
  setStage(0, "d");
}

function failBoot(i: number, msg: string): void {
  failed = true;
  setStage(i, "f");
  $("bmsg").textContent = msg;
  blog(msg);
  $("retry").style.display = "";
  if (replayActive) return;
  if (reconT !== null) clearTimeout(reconT);
  const d = Math.min(1000 * att, 5000);
  $("bmsg").textContent += ` Retrying in ${d / 1000} s (attempt ${att}).`;
  reconT = window.setTimeout(connect, d);
}

$("retry").onclick = () => {
  if (reconT !== null) clearTimeout(reconT);
  connect();
};
$("skip").onclick = () => finishBoot();
$("bootReplay").onclick = () => $<HTMLInputElement>("repFile").click();
$("bootDemo").onclick = () => enterDemo();

function finishBoot(): void {
  booted = true;
  const b = $("boot");
  b.classList.add("done");
  window.setTimeout(() => {
    b.style.display = "none";
    rover3dBoot.dispose();
    rover3dMain.setPaused(activeView !== "overview");
    if (activeView === "overview") rover3dMain.resize();
  }, 220);
}

// ---- Transport Layer (blocks ALL outbound commands in Replay/Demo Mode)
function send(cmd: string): void {
  if (replayActive || demoActive) return;
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(cmd);
}

function setBadge(id: string, text: string, cls: string, liveDot = false): void {
  const e = $(id);
  e.className = `badge ${cls}`;
  e.innerHTML = liveDot ? `<span class="live-dot"></span>${text}` : text;
}

function connect(): void {
  if (replayActive || demoActive) return;
  att++;
  failed = false;
  $("retry").style.display = "none";
  $("bmsg").textContent = "";
  H = null;
  stageReset();
  setStage(1, "a");

  const url = `ws://${HOST}/ws`;
  blog(`Connecting ${url} (attempt ${att})`);
  let socket: WebSocket;
  try {
    socket = new WebSocket(url);
  } catch (e) {
    failBoot(1, `Invalid address: ${(e as Error).message}`);
    return;
  }
  ws = socket;

  const connTimer = window.setTimeout(() => {
    if (socket.readyState !== WebSocket.OPEN) {
      socket.onclose = null;
      socket.close();
      failBoot(1, `Cannot reach rover at ${HOST}. Join JATAYU-Rover WiFi or load a replay file.`);
    }
  }, 5000);

  socket.onopen = () => {
    clearTimeout(connTimer);
    att = 0;
    setStage(1, "d");
    setStage(2, "a");
    blog("WebSocket open");
    window.setTimeout(() => {
      if (ws === socket && !H && socket.readyState === WebSocket.OPEN) {
        failBoot(2, "Connected but no hello received from firmware.");
      }
    }, 4000);
  };

  socket.onmessage = (e) => handleInbound(String(e.data));

  socket.onclose = () => {
    if (ws !== socket || replayActive || demoActive) return;
    clearTimeout(connTimer);
    setBadge("link", "DISCONNECTED", "cr");
    rover3dMain.updateState({ connected: false });
    if (booted) {
      $("ban").style.display = "block";
      $("ban").textContent = "Link lost. Reconnecting… motors are stopped by firmware.";
      att++;
      if (reconT !== null) clearTimeout(reconT);
      reconT = window.setTimeout(() => {
        H = null;
        connect();
      }, Math.min(1000 * att, 5000));
    } else if (!failed) {
      failBoot(H ? 2 : 1, "Connection closed.");
    }
  };
}

function handleInbound(raw: string): void {
  if (replayActive) return;
  let m: InboundMsg;
  try {
    m = JSON.parse(raw) as InboundMsg;
  } catch {
    return;
  }

  if (m.t === "hello") {
    H = m;
    cid = m.cid;
    store.recordHello(m);
    setStage(2, "d", `v${m.fw} boot ${m.boot}`);
    if (m.pv !== EXPECTED_PV) {
      setStage(3, "f", `firmware v${m.pv}, dashboard v${EXPECTED_PV}`);
      $("bmsg").textContent = `Protocol mismatch (firmware v${m.pv}, dashboard v${EXPECTED_PV}). Control disabled.`;
      blog("Protocol mismatch");
      H.bad = true;
      return;
    }
    setStage(3, "d", `v${m.pv}`);
    setStage(4, "d");
    setStage(5, "a");
    blog(`Hello: fw ${m.fw}, reset ${m.reset}`);
    renderHello(m);
    $("ban").style.display = "none";
    $("ackm").textContent = "";
    addEventLog(0, `Connected (client ${cid})`);
  } else if (m.t === "tel") {
    if (!H || H.bad) return;
    store.recordFrame(m);
    $("recCnt").textContent = String(store.frames.length);
    processTelemetry(m, false);
  } else if (m.t === "ack") {
    $("ackm").textContent = `${m.c}: ${m.m}`;
    addEventLog(S ? S.up : 0, `ACK ${m.c} ${m.ok ? "ok" : "REJECTED"} — ${m.m}`);
    if (m.c === "A" && m.ok) seq = 0;
  } else if (m.t === "ev") {
    store.recordEvent(m.up, m.m);
    addEventLog(m.up, m.m);
  } else if (m.t === "pong") {
    rtt = Math.round(performance.now() - m.c);
    $("lat").textContent = `${rtt} ms`;
    $("rtt").textContent = `${rtt} ms`;
  }
}

function renderHello(h: HelloMsg): void {
  $("fw").textContent = `${h.fw} / ${h.boot}`;
  $("ff").textContent = `Firmware: ${h.fw}`;
  $("rst").textContent = h.reset;
  $("tiltm").style.left = `${Math.min(100, (h.tilt / 90) * 100)}%`;
  $("distm").style.left = `${Math.min(100, (h.obs / 200) * 100)}%`;

  const rows: Array<[string, string]> = [
    ["Protocol version", `v${h.pv}`],
    ["Max PWM", `${h.maxpwm} / 255`],
    ["Tilt limit", `${h.tilt}°`],
    ["Obstacle stop", `${h.obs} cm`],
    ["No-echo blocks fwd", h.echoblk ? "Yes" : "No"],
    ["Heartbeat timeout", `${h.hb} ms`],
    ["TX CH5 required", h.txreq ? `Yes (>= ${h.armthr})` : "No"],
    ["Control PIN set", h.pin ? "Yes" : "No"],
    ["NVS persistence", h.nvs === undefined ? "—" : h.nvs ? "OK" : "Degraded"],
    ["MQ warn raw", h.gw.join(" / ")],
    ["MQ warm-up", `${Math.round(h.warm / 1000)} s`]
  ];
  $("cfg").innerHTML = rows.map(([k, v]) => `<div class="kv"><span>${k}</span><span class="n">${v}</span></div>`).join("");
}

function addEventLog(upMs: number, msg: string): void {
  const d = document.createElement("div");
  d.textContent = `[${(upMs / 1000).toFixed(1)} s] ${msg}`;
  $("log").prepend(d);
}

function recordIncident(up: number, kind: string, detail: string): void {
  incidents.unshift({ up, kind, detail });
  if (incidents.length > 200) incidents.pop();
  $("incidents").innerHTML = incidents
    .map((x) => `<div>[${(x.up / 1000).toFixed(1)} s] <b>${x.kind}</b>: ${x.detail}</div>`)
    .join("");
}

function ageText(a: number): string {
  return a >= 99999 ? "never" : `${a} ms`;
}

function readiness(m: TelMsg): Array<[string, "ok" | "wn" | "cr", string]> {
  const w = H!;
  return [
    ["iBUS link", m.ibv ? "ok" : "wn", m.ibv ? "receiving" : "no valid data"],
    ["MPU6050", m.mpu ? "ok" : "wn", m.mpu ? "detected" : "not detected — tilt protection off"],
    ["Ultrasonic", m.dist !== null ? "ok" : "wn", m.dist !== null ? "echo OK" : "obstacle sensing unavailable"],
    ["Gas warm-up", m.wr > 0 ? "wn" : "ok", m.wr > 0 ? `${Math.ceil(m.wr / 1000)} s remaining` : "complete"],
    ["Tilt", m.tf ? "cr" : m.mpu ? "ok" : "wn", m.tf ? "FAULT" : m.mpu ? "within limit" : "unknown"],
    ["Transmitter permission", m.txok ? "ok" : "wn", w.txreq ? (m.txok ? "CH5 high" : "CH5 low / no link") : "not required"],
    ["E-stop", m.est ? "cr" : "ok", m.est ? "LATCHED" : "clear"]
  ];
}

function processTelemetry(m: TelMsg, isReplay: boolean): void {
  const first = !S;
  if (!isReplay && bootId !== null && m.boot !== bootId) {
    addEventLog(m.up, "Firmware restarted (new boot ID) — session reset");
    resetGraphBuffer(graphBuf);
    ptilt = null;
    mind = null;
    lost = 0;
    lastSeq = null;
    seq = 0;
    $("ban").style.display = "block";
    $("ban").textContent = "Firmware restarted. Rover is disarmed.";
    window.setTimeout(() => {
      if (!replayActive) $("ban").style.display = "none";
    }, 6000);
  }
  bootId = m.boot;

  if (!isReplay) {
    if (lastSeq !== null && m.seq > lastSeq + 1) lost += m.seq - lastSeq - 1;
    lastSeq = m.seq;
    rxc++;
    lastRx = performance.now();
  }
  S = m;

  if (m.mpu && (ptilt === null || m.tilt > ptilt)) ptilt = m.tilt;
  if (m.dist !== null && (mind === null || m.dist < mind)) mind = m.dist;

  const curEst = !!m.est;
  const curTf = !!m.tf;
  const curObs = !!m.obs;
  const curMpuLost = m.why === "MPU6050 lost";
  const curIbLost = !m.ibv;
  if (curEst && !prevFlags.est) recordIncident(m.up, "E-STOP", "Emergency stop latched");
  if (curTf && !prevFlags.tf) recordIncident(m.up, "TILT FAULT", `Tilt ${m.tilt.toFixed(1)}°`);
  if (curObs && !prevFlags.obs) recordIncident(m.up, "OBSTACLE", m.dist !== null ? `${m.dist.toFixed(1)} cm` : "blocked");
  if (curMpuLost && !prevFlags.mpuLost) recordIncident(m.up, "MPU LOST", "Tilt sensor disconnected");
  if (curIbLost && !prevFlags.ibLost && !first) recordIncident(m.up, "iBUS LOST", "Radio frames timed out");
  prevFlags = { est: curEst, tf: curTf, obs: curObs, mpuLost: curMpuLost, ibLost: curIbLost };

  const pushed = pushGraphSample(
    graphBuf,
    { tilt: m.mpu ? m.tilt : null, dist: m.dist, mq2: m.mq[0], mq4: m.mq[1], mq7: m.mq[2] },
    isReplay ? m.up : performance.now()
  );
  if (pushed && activeView === "telemetry") drawGraph($<HTMLCanvasElement>("cv"), graphBuf, H);

  // Update 3D Digital Twin
  const sim3d = {
    leftCmd: m.l,
    rightCmd: m.r,
    tiltDeg: m.mpu ? m.tilt : 0,
    distCm: m.dist,
    obsStopCm: H?.obs ?? 25,
    obstacle: !!m.obs,
    estop: !!m.est,
    mqWarnMask: m.mw,
    warmingUp: m.wr > 0,
    connected: true
  };
  rover3dMain.updateState(sim3d);
  rover3dBoot.updateState(sim3d);

  if (!isReplay && first) {
    setStage(5, "d", `latency ${rtt === null ? "pending" : `${rtt} ms`}`);
    setStage(6, "a");
  }

  renderTelemetry(m, isReplay);

  if (!isReplay && first) {
    const warns = readiness(m).filter((x) => x[1] !== "ok").length;
    setStage(6, warns ? "w" : "d", warns ? `${warns} item(s) need attention` : "all checks pass");
    blog("Readiness evaluated");
    finishBoot();
  }
}

function renderTelemetry(m: TelMsg, isReplay: boolean): void {
  if (isReplay) {
    setBadge("link", "REPLAY", "in");
    $("fc").textContent = "Connection: REPLAY (not live)";
  } else {
    setBadge("link", "LIVE · 10 Hz", "ok", true);
    $("fc").textContent = `Connection: live, ${rtt === null ? "—" : `${rtt} ms`}`;
  }

  $("up").textContent = `${Math.floor(m.up / 60000)}m ${Math.floor((m.up / 1000) % 60)}s`;

  const ovCls = m.est || m.tf ? "cr" : m.sc === 2 ? "ok" : m.sc === 1 ? "in" : "wn";
  setBadge("ovState", `${m.state} · GPIO4 ${m.en ? "HIGH" : "LOW"}`, ovCls, m.sc === 2);
  $("ovWhy").textContent = m.why;

  const modeStr = m.mode ? "Dashboard" : "FlySky";
  const ownStr = m.own === 0 ? "None" : m.own === cid && !isReplay ? "You" : `Client ${m.own}`;
  const armStr = m.mode ? (m.arm ? "ARMED" : "Disarmed") : "n/a (FlySky)";

  $("mode").textContent = modeStr;
  $("own").textContent = ownStr;
  $("fo").textContent = `Owner: ${ownStr}`;
  $("arm").textContent = armStr;
  $("fs").textContent = `Safety: ${m.est ? "E-STOP" : m.tf ? "TILT FAULT" : m.obs ? "OBSTACLE" : "nominal"}`;
  $("ibvMini").textContent = m.ibv ? `${m.ibr} Hz` : "NO DATA";
  setBadge("ovTxBadge", m.txok ? "TX OK" : "TX BLOCKED", m.txok ? "ok" : "wn");

  $("lv").textContent = String(m.l);
  $("rv").textContent = String(m.r);
  $("lv2").textContent = String(m.l);
  $("rv2").textContent = String(m.r);

  const maxPwm = H ? H.maxpwm : 150;
  const setVertBar = (id: string, val: number) => {
    const el = $(id);
    const p = Math.min(50, (Math.abs(val) / maxPwm) * 50);
    el.style.height = `${p}%`;
    if (val >= 0) {
      el.style.bottom = "50%";
      el.style.top = "auto";
    } else {
      el.style.top = "50%";
      el.style.bottom = "auto";
    }
  };
  setVertBar("lb", m.l);
  setVertBar("rb", m.r);

  $("distMini").textContent = m.dist === null ? "No echo" : `${m.dist.toFixed(1)} cm`;
  $("osnMini").textContent = m.dist === null ? "Obstacle sensing unavailable" : m.obs ? "OBSTACLE BLOCKING FWD" : `Stop < ${H?.obs ?? 25} cm`;
  $("tiltMini").textContent = m.mpu ? `${m.tilt.toFixed(1)}°` : "Not available";

  // Drive view badges
  $("drvOwn").textContent = ownStr;
  $("drvMode").textContent = modeStr;
  $("drvEst").textContent = m.est ? "LATCHED" : "Clear";
  $("drvTx").textContent = m.txok ? "GRANTED" : "DENIED";
  $("drvObs").textContent = m.dist === null ? "UNAVAILABLE" : m.obs ? "OBSTACLE" : `CLEAR (${m.dist.toFixed(1)} cm)`;
  setBadge("drvArmBadge", m.arm ? "ARMED" : "DISARMED", m.arm ? "ok" : "wn", !!m.arm);
  setBadge("hbBadge", m.hba >= 0 ? `HB ${m.hba} ms` : "NO HB", m.hba >= 0 && m.hba <= (H?.hb ?? 300) ? "ok" : "wn");

  // Sensors tab
  $("ibv").innerHTML = m.ibv ? '<span class="badge ok">VALID</span>' : '<span class="badge wn">NO DATA</span>';
  $("ibn").textContent = `${m.ibf} / ${m.ibr} Hz / ${ageText(m.iba)}`;
  const chNames = ["CH1", "CH2", "CH3 thr", "CH4 str", "CH5 perm", "CH6"];
  $("chs").innerHTML = m.ch
    .map(
      (v, i) =>
        `<div class="kv"><span>${chNames[i]}</span><span class="n v">${v}</span></div><div class="bar"><i style="width:${Math.max(0, Math.min(100, (v - 1000) / 10))}%"></i></div>`
    )
    .join("");

  $("tilt").textContent = m.mpu ? `${m.tilt.toFixed(1)} ° / limit ${H?.tilt ?? 45} °` : "Not available";
  const tb = $("tiltb");
  tb.style.width = m.mpu ? `${Math.min(100, (m.tilt / 90) * 100)}%` : "0";
  tb.className = m.tf ? "cr" : "";
  $("acc").textContent = m.mpu ? m.a.map((v) => v.toFixed(2)).join(" / ") : "Not available";
  $("gyr").textContent = m.mpu ? m.g.map((v) => v.toFixed(2)).join(" / ") : "Not available";
  $("mt").textContent = m.mpu ? `${m.mt.toFixed(1)} °C` : "Not available";
  $("ptilt").textContent = ptilt === null ? "—" : `${ptilt.toFixed(1)} °`;

  $("dist").textContent = m.dist === null ? "No echo" : `${m.dist.toFixed(1)} cm`;
  const db = $("distb");
  db.style.width = m.dist === null ? "0" : `${Math.min(100, (m.dist / 200) * 100)}%`;
  db.className = m.obs ? "cr" : "";
  $("osn").innerHTML =
    m.dist === null
      ? '<span class="badge wn">UNAVAILABLE</span>'
      : m.obs
        ? '<span class="badge cr">OBSTACLE</span>'
        : '<span class="badge ok">CLEAR</span>';
  $("mind").textContent = mind === null ? "—" : `${mind.toFixed(1)} cm`;

  const gNames = ["MQ-2 (Combustible)", "MQ-4 (Methane)", "MQ-7 (CO)"];
  const gw = H ? H.gw : [4000, 4000, 4000];
  const gasHtml =
    m.mq
      .map((v, i) => {
        const w = (m.mw >> i) & 1;
        return `<div class="kv"><span>${gNames[i]}</span><span class="n v">${v} / ${gw[i]} ${w ? '<span class="badge cr">WARN</span>' : ""}</span></div><div class="bar"><i class="${w ? "cr" : ""}" style="width:${(v / 4095) * 100}%"></i><b style="left:${(gw[i] / 4095) * 100}%"></b></div>`;
      })
      .join("") +
    (m.wr > 0 ? `<div class="na" style="font-size:11.5px">Warming up: ${Math.ceil(m.wr / 1000)} s remaining</div>` : "");
  $("gas").innerHTML = gasHtml;
  $("gasMini").innerHTML = gasHtml;
  setBadge("gasBadge", m.mw ? "GAS WARN" : m.wr > 0 ? "WARM-UP" : "WARMED UP", m.mw ? "cr" : m.wr > 0 ? "wn" : "ok");

  const sensors: Array<[string, number, boolean]> = [
    ["iBUS", m.iba, !!m.ibv],
    ["MPU6050", m.mage, !!m.mpu],
    ["Ultrasonic", m.dage, m.dist !== null],
    ["MQ gas (all)", m.gage, true]
  ];
  $("sh").innerHTML = sensors
    .map(([name, age, avail]) => {
      const [label, cls] = !avail ? ["UNAVAILABLE", "wn"] : age > 1000 ? ["STALE", "wn"] : ["OK", "ok"];
      return `<div class="kv"><span>${name}</span><span><span class="n">${ageText(age)}</span> <span class="badge ${cls}">${label}</span></span></div>`;
    })
    .join("");

  $("ready").innerHTML = readiness(m)
    .map(([name, st, msg]) => {
      const lbl = st === "ok" ? "PASS" : st === "cr" ? "FAIL" : "CHECK";
      return `<div class="kv"><span>${name}</span><span><span class="badge ${st}">${lbl}</span> ${msg}</span></div>`;
    })
    .join("");

  $("heap").textContent = `${m.heap} / ${m.minh} B`;
  $("loop").textContent = `${m.lhz} Hz / ${(m.lmax / 1000).toFixed(1)} ms`;
  $("cli").textContent = String(m.cli);
  $("loss").textContent = `${lost} lost of ${rxc + lost}`;
  $("seqb").textContent = `#${m.seq} / ${m.boot}`;
  $("limv").textContent = `${m.lim} %`;
  if (document.activeElement !== $("lim")) ($("lim") as HTMLInputElement).value = String(m.lim);

  $("report").innerHTML = [
    ["Recorded samples", String(store.frames.length)],
    ["Peak tilt", ptilt === null ? "—" : `${ptilt.toFixed(1)} °`],
    ["Minimum distance", mind === null ? "—" : `${mind.toFixed(1)} cm`],
    ["Packet loss", `${lost} / ${rxc + lost}`],
    ["Safety incidents", String(incidents.length)]
  ]
    .map(([k, v]) => `<div class="kv"><span>${k}</span><span class="n">${v}</span></div>`)
    .join("");

  const mine = (!isReplay && m.own === cid) || demoActive;
  const ok = (!isReplay && !!H && !H.bad) || demoActive;
  ($("bAcq") as HTMLButtonElement).disabled = !ok || mine || m.own !== 0;
  ($("bRel") as HTMLButtonElement).disabled = !mine;
  ($("bMode") as HTMLButtonElement).disabled = !mine || !!m.est;
  ($("mobMode") as HTMLButtonElement).disabled = !mine || !!m.est;
  if (confirmT === null) {
    $("bMode").textContent = m.mode ? "Switch to FlySky" : "Switch to Dashboard";
    $("mobMode").textContent = `Mode: ${m.mode ? "Dash" : "FlySky"}`;
  }
  ($("bArm") as HTMLButtonElement).disabled = !mine || !m.mode || !!m.arm || !!m.est;
  ($("bClr") as HTMLButtonElement).disabled = !mine || !m.est;
  ($("lim") as HTMLInputElement).disabled = !mine;
}

// ---- Stale, rate & mission timers
window.setInterval(() => {
  if (replayActive || demoActive) {
    $("main").classList.remove("stale");
    return;
  }
  const stale = !!S && performance.now() - lastRx > 1000;
  $("main").classList.toggle("stale", stale);
  if (stale) setBadge("link", "STALE", "wn");
}, 500);

window.setInterval(() => {
  if (replayActive || demoActive) return;
  const c = rxc;
  window.setTimeout(() => {
    if (!replayActive && !demoActive) $("trate").textContent = `${((rxc - c) / 2).toFixed(1)} Hz`;
  }, 2000);
}, 4000);

window.setInterval(() => {
  const sec = Math.floor((Date.now() - sessionStartMs) / 1000);
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  $("mission").textContent = `${mm}:${ss}`;
}, 1000);

// ---- Controls
function triggerEstop(): void {
  if (demoActive) {
    demoEstop = true;
    demoArmed = false;
    addEventLog(demoTick * 100, "DEMO: E-STOP latched (simulated)");
    return;
  }
  send("E");
  send("E");
}
$("estop").onclick = triggerEstop;
$("drvEstop").onclick = triggerEstop;
$("mobEstop").onclick = triggerEstop;

window.addEventListener("keydown", (e) => {
  if (e.code === "Space" && e.target === document.body) {
    e.preventDefault();
    triggerEstop();
  }
});

$("bAcq").onclick = () => {
  let p = "";
  if (H?.pin) p = prompt("Control PIN") || "";
  send(`A,${p}`);
};
$("bRel").onclick = () => send("R");
$("bArm").onclick = () => {
  if (demoActive) {
    if (!demoEstop) {
      demoArmed = true;
      addEventLog(demoTick * 100, "DEMO: Armed (simulated)");
    }
    return;
  }
  send("Y");
};
$("bClr").onclick = () => {
  if (demoActive) {
    demoEstop = false;
    demoArmed = true;
    addEventLog(demoTick * 100, "DEMO: E-stop cleared (simulated)");
    return;
  }
  send("C");
};

function handleModeSwitch(btn: HTMLElement): void {
  if (!S) return;
  if (confirmT !== null) {
    clearTimeout(confirmT);
    confirmT = null;
    if (demoActive) {
      demoMode = S.mode ? 0 : 1;
      demoArmed = demoMode === 1;
      addEventLog(demoTick * 100, `DEMO: Mode switched to ${demoMode ? "DASHBOARD" : "FLYSKY"}`);
      return;
    }
    send(`M,${S.mode ? 0 : 1}`);
    return;
  }
  const old = btn.textContent || "";
  btn.textContent = "Confirm? (rover stops)";
  confirmT = window.setTimeout(() => {
    confirmT = null;
    btn.textContent = old;
  }, 3000);
}
$("bMode").onclick = () => handleModeSwitch($("bMode"));
$("mobMode").onclick = () => handleModeSwitch($("mobMode"));
$("lim").onchange = (e) => {
  const val = Number((e.target as HTMLInputElement).value);
  if (demoActive) {
    demoLimit = val;
    addEventLog(demoTick * 100, `DEMO: Speed cap set to ${val}%`);
    return;
  }
  send(`L,${val}`);
};

$("bWake").onclick = async () => {
  if (!("wakeLock" in navigator)) {
    $("bWake").textContent = "Wake lock: unsupported";
    return;
  }
  try {
    if (wakeLock) {
      await wakeLock.release();
      wakeLock = null;
      $("bWake").textContent = "Wake lock: off";
    } else {
      wakeLock = await navigator.wakeLock.request("screen");
      $("bWake").textContent = "Wake lock: ON";
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
        $("bWake").textContent = "Wake lock: off";
      });
    }
  } catch {
    $("bWake").textContent = "Wake lock: denied";
  }
};

// ---- Drive Pad + Keyboard + Gamepad
const pad = $("pad");
const knob = $("knob");
let drag = false;
const keys = new Set<string>();

function setCtl(t: number, s: number): void {
  thr = Math.round(t);
  str = Math.round(s);
  const ring = pad.querySelector(".gimbal-ring") as HTMLElement | null;
  const half = (ring?.clientWidth || 224) / 2;
  const travel = half * 0.76;
  knob.style.left = `${half + (str / 100) * travel}px`;
  knob.style.top = `${half - (thr / 100) * travel}px`;
  $("padThr").textContent = `${thr}%`;
  $("padStr").textContent = `${str}%`;
}

function handlePointer(e: PointerEvent): void {
  const r = pad.getBoundingClientRect();
  const x = (e.clientX - r.left - r.width / 2) / (r.width / 2);
  const y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
  const mag = Math.hypot(x, y);
  const div = Math.max(1, mag);
  const scale = Math.min(1, mag) * 100;
  setCtl((-y / div) * scale, (x / div) * scale);
}

pad.onpointerdown = (e) => {
  drag = true;
  pad.setPointerCapture(e.pointerId);
  handlePointer(e);
};
pad.onpointermove = (e) => drag && handlePointer(e);
pad.onpointerup = pad.onpointercancel = () => {
  drag = false;
  setCtl(0, 0);
};

function updateKeyboard(): void {
  let t = 0;
  let s = 0;
  if (keys.has("w") || keys.has("arrowup")) t += 100;
  if (keys.has("s") || keys.has("arrowdown")) t -= 100;
  if (keys.has("d") || keys.has("arrowright")) s += 100;
  if (keys.has("a") || keys.has("arrowleft")) s -= 100;
  if (!drag) setCtl(t, s);
}

window.addEventListener("keydown", (e) => {
  if (["INPUT", "SELECT"].includes((e.target as HTMLElement).tagName)) return;
  const k = e.key.toLowerCase();
  if ((k.length === 1 && "wasd".includes(k)) || k.startsWith("arrow")) {
    keys.add(k);
    updateKeyboard();
    e.preventDefault();
  }
});
window.addEventListener("keyup", (e) => {
  keys.delete(e.key.toLowerCase());
  updateKeyboard();
});

function zeroInputs(): void {
  keys.clear();
  drag = false;
  setCtl(0, 0);
  send(`H,${++seq},0,0`);
}
window.addEventListener("blur", zeroInputs);
document.addEventListener("visibilitychange", () => document.hidden && zeroInputs());

window.setInterval(() => {
  if (!("getGamepads" in navigator)) {
    $("gpState").textContent = "Gamepad: unsupported";
    return;
  }
  const gp = navigator.getGamepads().find((g) => g && g.connected) || null;
  if (!gp) {
    $("gpState").textContent = "Gamepad: none";
    return;
  }
  $("gpState").textContent = `Gamepad: ${gp.id.slice(0, 20)}`;
  if (drag || keys.size > 0 || document.hidden) return;
  const dead = (v: number) => (Math.abs(v) < 0.12 ? 0 : Math.round(v * 100));
  setCtl(dead(-(gp.axes[1] ?? 0)), dead(gp.axes[0] ?? 0));
}, 50);

window.setInterval(() => {
  if (!replayActive && S && H && !H.bad && S.own === cid && !document.hidden && ws?.readyState === WebSocket.OPEN) {
    send(`H,${++seq},${thr},${str}`);
  }
}, 100);

// ---- Graph
$("gsel").innerHTML = GRAPH_KEYS.map((k) => `<button class="btn" data-k="${k}">${GRAPH_LABELS[k]}</button>`).join("");
$("gsel").onclick = (e) => {
  const k = (e.target as HTMLElement).dataset.k as GraphKey | undefined;
  if (k) {
    graphBuf.sel = k;
    drawGraph($<HTMLCanvasElement>("cv"), graphBuf, H);
  }
};
window.addEventListener("resize", () => {
  rover3dMain.resize();
  drawGraph($<HTMLCanvasElement>("cv"), graphBuf, H);
});

// ---- Replay & Export
function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

$("bSaveRep").onclick = () => {
  const json = store.exportJson();
  if (!json) return alert("No telemetry recorded yet.");
  downloadText(`jatayu-session-${Date.now()}.json`, json, "application/json");
};
$("bCsv").onclick = () => {
  const csv = store.exportCsv();
  if (!csv) return alert("No telemetry recorded yet.");
  downloadText(`jatayu-telemetry-${Date.now()}.csv`, csv, "text/csv");
};
$("bPrint").onclick = () => window.print();
$("bLoadRep").onclick = () => $<HTMLInputElement>("repFile").click();

$<HTMLInputElement>("repFile").onchange = async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const parsed = parseReplayFile(await file.text());
  if (!parsed) return alert("Invalid JATAYU session file.");
  enterReplay(parsed);
};

function enterReplay(session: ReplaySession): void {
  replayActive = true;
  replayPlaying = false;
  if (replayTimer !== null) clearInterval(replayTimer);
  if (reconT !== null) clearTimeout(reconT);
  if (ws) {
    ws.onclose = null;
    ws.close();
    ws = null;
  }
  finishBoot();
  replayData = session;
  replayIdx = 0;
  H = session.hello;
  S = null;
  ptilt = null;
  mind = null;
  incidents.length = 0;
  $("incidents").innerHTML = "";
  $("log").innerHTML = "";
  resetGraphBuffer(graphBuf);
  renderHello(session.hello);
  session.events.forEach((ev) => addEventLog(ev.up, ev.m));

  $("ban").style.display = "none";
  $("replayBar").style.display = "flex";
  const scrub = $<HTMLInputElement>("repScrub");
  scrub.max = String(session.frames.length - 1);
  scrub.value = "0";
  stepReplay(0);
}

function stepReplay(idx: number): void {
  if (!replayData) return;
  replayIdx = Math.max(0, Math.min(replayData.frames.length - 1, idx));
  $<HTMLInputElement>("repScrub").value = String(replayIdx);
  $("repMeta").textContent = `${replayIdx + 1} / ${replayData.frames.length}`;
  processTelemetry(replayData.frames[replayIdx], true);
}

$("repPlay").onclick = () => {
  if (!replayData) return;
  replayPlaying = !replayPlaying;
  $("repPlay").textContent = replayPlaying ? "Pause" : "Play";
  if (replayTimer !== null) clearInterval(replayTimer);
  if (replayPlaying) {
    replayTimer = window.setInterval(() => {
      if (!replayData || !replayPlaying) return;
      if (replayIdx >= replayData.frames.length - 1) {
        replayPlaying = false;
        $("repPlay").textContent = "Play";
        if (replayTimer !== null) clearInterval(replayTimer);
        return;
      }
      stepReplay(replayIdx + 1);
    }, Math.max(20, Math.round(100 / replaySpeed)));
  }
};

$("repScrub").oninput = (e) => stepReplay(Number((e.target as HTMLInputElement).value));
$("repSpeed").onchange = (e) => {
  replaySpeed = Number((e.target as HTMLSelectElement).value) || 1;
  if (replayPlaying) {
    $("repPlay").click();
    $("repPlay").click();
  }
};
$("repExit").onclick = () => {
  replayActive = false;
  replayPlaying = false;
  if (replayTimer !== null) clearInterval(replayTimer);
  $("replayBar").style.display = "none";
  S = null;
  H = null;
  booted = false;
  const b = $("boot");
  b.style.display = "flex";
  b.classList.remove("done");
  resetGraphBuffer(graphBuf);
  connect();
};

window.setInterval(() => !replayActive && !demoActive && send(`P,${Math.round(performance.now())}`), 2000);

// ---- Demo / Testing Mode (100% isolated simulated telemetry for presentation)
function makeDemoHello(): HelloMsg {
  return {
    t: "hello",
    pv: EXPECTED_PV,
    fw: "1.1.0-m2 (DEMO)",
    boot: 9999,
    reset: "simulated-demo",
    cid: 1,
    maxpwm: 150,
    tilt: 45,
    obs: 25,
    hb: 800,
    gw: [4000, 4000, 4000],
    warm: 60000,
    pin: 0,
    txreq: 0,
    echoblk: 0,
    armthr: 1600,
    nvs: 1
  };
}

function stepDemo(): void {
  if (!demoActive || demoPaused) return;
  demoTick++;
  const t = demoTick * 0.1;

  // Simulated distance: mostly clear 70..190cm, with a brief 21cm obstacle window every 20s
  const cycle = t % 20;
  const distVal = cycle > 15.5 && cycle < 18.0 ? 21.4 : Number((125 + Math.sin(t * 0.4) * 55).toFixed(1));
  const obs = distVal < 25 ? 1 : 0;

  let lCmd = 0;
  let rCmd = 0;
  if (!demoEstop && demoArmed && demoMode === 1) {
    const cap = Math.round((150 * demoLimit) / 100);
    if (thr !== 0 || str !== 0) {
      lCmd = Math.max(-cap, Math.min(cap, Math.round(((thr + str) / 100) * cap)));
      rCmd = Math.max(-cap, Math.min(cap, Math.round(((thr - str) / 100) * cap)));
    } else {
      // Smooth autopilot figure-eight / mine corridor sweep
      const cruise = 0.72 * cap;
      const steer = Math.sin(t * 0.55) * 0.35 * cap;
      lCmd = Math.round(cruise + steer);
      rCmd = Math.round(cruise - steer);
    }
    if (obs && (lCmd > 0 || rCmd > 0)) {
      lCmd = 0;
      rCmd = 0;
    }
  }

  const tiltDeg = Number(Math.abs(Math.sin(t * 0.45) * 8.5 + Math.cos(t * 0.9) * 2.5).toFixed(1));
  const mq0 = Math.round(840 + Math.sin(t * 0.25) * 140);
  const mq1 = Math.round(1160 + Math.cos(t * 0.2) * 180);
  const mq2 = Math.round(650 + Math.sin(t * 0.35) * 90);
  const sc = demoEstop || !demoArmed || obs ? 0 : lCmd === 0 && rCmd === 0 ? 1 : 2;
  const state = sc === 0 ? "STOPPED" : sc === 1 ? "READY" : "DRIVING (demo)";
  const why = demoEstop
    ? "E-STOP latched (demo)"
    : obs
      ? "Obstacle ahead (demo)"
      : !demoArmed
        ? "Disarmed (demo)"
        : "Simulated mine patrol";

  const tel: TelMsg = {
    t: "tel",
    pv: EXPECTED_PV,
    seq: demoTick,
    boot: 9999,
    up: Math.round(t * 1000),
    mode: demoMode,
    sc,
    state,
    why,
    est: demoEstop ? 1 : 0,
    own: 1,
    arm: demoArmed ? 1 : 0,
    lim: demoLimit,
    l: lCmd,
    r: rCmd,
    en: sc === 2 ? 1 : 0,
    ibv: 1,
    ibf: 18,
    ibr: 142,
    iba: 12,
    ch: [
      1500,
      1500,
      1500 + Math.round(lCmd * 2.4),
      1500 + Math.round((lCmd - rCmd) * 1.4),
      2000,
      1000
    ],
    txok: 1,
    hba: 22,
    dist: distVal,
    dage: 24,
    obs,
    tilt: tiltDeg,
    tf: 0,
    mpu: 1,
    mage: 12,
    a: [
      Number((Math.sin(t * 0.5) * 1.35).toFixed(2)),
      Number((Math.cos(t * 0.7) * 0.75).toFixed(2)),
      9.74
    ],
    g: [
      Number((Math.cos(t * 0.8) * 0.08).toFixed(2)),
      Number((Math.sin(t * 0.6) * 0.06).toFixed(2)),
      Number(((lCmd - rCmd) * 0.004).toFixed(2))
    ],
    mt: Number((31.2 + Math.sin(t * 0.1) * 0.5).toFixed(1)),
    mq: [mq0, mq1, mq2],
    mw: 0,
    gage: 45,
    wr: 0,
    heap: 184320,
    minh: 162400,
    lhz: 412,
    lmax: 1840,
    cli: 1
  };

  processTelemetry(tel, true);
  setBadge("link", "DEMO · 10 Hz", "wn", true);
  $("rtt").textContent = "12 ms";
  $("trate").textContent = "10.0 Hz";
}

function enterDemo(): void {
  if (replayActive) {
    replayActive = false;
    replayPlaying = false;
    if (replayTimer !== null) clearInterval(replayTimer);
    $("replayBar").style.display = "none";
  }
  demoActive = true;
  demoPaused = false;
  demoTick = 0;
  demoEstop = false;
  demoArmed = true;
  demoMode = 1;
  demoLimit = 65;
  if (demoTimer !== null) clearInterval(demoTimer);
  if (reconT !== null) clearTimeout(reconT);
  if (ws) {
    ws.onclose = null;
    ws.close();
    ws = null;
  }
  finishBoot();
  const hello = makeDemoHello();
  H = hello;
  S = null;
  cid = hello.cid;
  ptilt = null;
  mind = null;
  incidents.length = 0;
  $("incidents").innerHTML = "";
  $("log").innerHTML = "";
  resetGraphBuffer(graphBuf);
  renderHello(hello);
  addEventLog(0, "DEMO MODE started — simulated telemetry, no rover connected");
  $("ban").style.display = "none";
  $("demoBar").style.display = "flex";
  $("demoPause").textContent = "Pause";
  stepDemo();
  demoTimer = window.setInterval(stepDemo, 100);
}

function exitDemo(): void {
  demoActive = false;
  demoPaused = false;
  if (demoTimer !== null) {
    clearInterval(demoTimer);
    demoTimer = null;
  }
  $("demoBar").style.display = "none";
  S = null;
  H = null;
  booted = false;
  const b = $("boot");
  b.style.display = "flex";
  b.classList.remove("done");
  resetGraphBuffer(graphBuf);
  connect();
}

$("bDemo").onclick = () => enterDemo();
$("demoPause").onclick = () => {
  demoPaused = !demoPaused;
  $("demoPause").textContent = demoPaused ? "Resume" : "Pause";
};
$("demoExit").onclick = () => exitDemo();

// ---- Live Drive Rover Visualizer (Drive tab)
let drvScroll = 0;
let drvYaw = 0;
let drvLastT = performance.now();
function renderDriveVisual(now: number): void {
  const dt = Math.min(0.05, (now - drvLastT) / 1000);
  drvLastT = now;
  if (activeView === "drive") {
    const cv = document.getElementById("driveCanvas") as HTMLCanvasElement | null;
    if (cv && cv.clientWidth > 0) {
      const r = window.devicePixelRatio || 1;
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      if (cv.width !== Math.round(w * r) || cv.height !== Math.round(h * r)) {
        cv.width = Math.round(w * r);
        cv.height = Math.round(h * r);
      }
      const ctx = cv.getContext("2d");
      if (ctx) {
        ctx.setTransform(r, 0, 0, r, 0, 0);
        ctx.clearRect(0, 0, w, h);

        const maxPwm = H?.maxpwm || 150;
        const l = S ? S.l : 0;
        const rCmd = S ? S.r : 0;
        const fwd = (l + rCmd) / (2 * maxPwm); // -1..1
        const diff = (l - rCmd) / (2 * maxPwm); // -1..1

        drvScroll = (drvScroll + fwd * 90 * dt) % 24;
        drvYaw = drvYaw + diff * 1.6 * dt;

        // Scrolling ground grid
        ctx.strokeStyle = "#E2E8F0";
        ctx.lineWidth = 1;
        for (let x = 0; x < w; x += 24) {
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        }
        for (let y = (drvScroll + 24) % 24; y < h; y += 24) {
          ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
        }

        // Draw rover in center rotated by differential yaw
        ctx.save();
        ctx.translate(w / 2, h / 2 + 8);
        ctx.rotate(drvYaw);

        // Schematic forward ultrasonic arc
        const dist = S?.dist ?? null;
        ctx.fillStyle = S?.obs ? "rgba(220,38,38,0.14)" : dist === null ? "rgba(217,119,6,0.10)" : "rgba(5,150,105,0.12)";
        ctx.strokeStyle = S?.obs ? "#DC2626" : dist === null ? "#D97706" : "#059669";
        ctx.beginPath();
        ctx.moveTo(0, -26);
        ctx.arc(0, -26, 48, -Math.PI * 0.72, -Math.PI * 0.28);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // 4 track pods
        ctx.fillStyle = "#0F172A";
        const pods: Array<[number, number]> = [[-26, -22], [18, -22], [-26, 6], [18, 6]];
        pods.forEach(([px, py]) => ctx.fillRect(px, py, 8, 18));

        // Chassis
        ctx.fillStyle = "#FFFFFF";
        ctx.strokeStyle = "#0369A1";
        ctx.lineWidth = 2;
        ctx.fillRect(-16, -24, 32, 48);
        ctx.strokeRect(-16, -24, 32, 48);

        // Direction arrow
        ctx.fillStyle = "#0369A1";
        ctx.beginPath();
        ctx.moveTo(0, -18); ctx.lineTo(-6, -6); ctx.lineTo(6, -6); ctx.closePath();
        ctx.fill();
        ctx.restore();

        // Speed & command overlay
        ctx.fillStyle = "#475569";
        ctx.font = "700 10.5px ui-monospace, monospace";
        ctx.fillText(`NET CMD: ${Math.round(fwd * 100)}%`, 8, 15);
        ctx.textAlign = "right";
        ctx.fillText(`DIFF: ${Math.round(diff * 100)}%`, w - 8, 15);
        ctx.textAlign = "left";
      }
    }
  }
  requestAnimationFrame(renderDriveVisual);
}
requestAnimationFrame(renderDriveVisual);

stageReset();
connect();
