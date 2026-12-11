import type { GraphKey, HelloMsg } from "./types";

export const GRAPH_KEYS: GraphKey[] = ["tilt", "dist", "mq2", "mq4", "mq7"];
export const GRAPH_LABELS: Record<GraphKey, string> = {
  tilt: "Tilt (°)",
  dist: "Distance (cm)",
  mq2: "MQ-2 (raw)",
  mq4: "MQ-4 (raw)",
  mq7: "MQ-7 (raw)"
};

export interface GraphBuffer {
  sel: GraphKey;
  lastPushMs: number;
  data: Record<GraphKey, Array<number | null>>;
}

export function createGraphBuffer(): GraphBuffer {
  return {
    sel: "tilt",
    lastPushMs: 0,
    data: { tilt: [], dist: [], mq2: [], mq4: [], mq7: [] }
  };
}

export function resetGraphBuffer(buf: GraphBuffer): void {
  for (const k of GRAPH_KEYS) buf.data[k] = [];
  buf.lastPushMs = 0;
}

export function pushGraphSample(
  buf: GraphBuffer,
  sample: Record<GraphKey, number | null>,
  nowMs: number
): boolean {
  if (nowMs - buf.lastPushMs < 500) return false;
  buf.lastPushMs = nowMs;
  for (const k of GRAPH_KEYS) {
    const arr = buf.data[k];
    arr.push(sample[k]);
    if (arr.length > 600) arr.shift();
  }
  return true;
}

export function drawGraph(canvas: HTMLCanvasElement, buf: GraphBuffer, hello: HelloMsg | null): void {
  const r = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w <= 0 || h <= 0) return;
  if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) {
    canvas.width = Math.round(w * r);
    canvas.height = Math.round(h * r);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.setTransform(r, 0, 0, r, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const cs = getComputedStyle(document.documentElement);
  const bd = cs.getPropertyValue("--bd").trim();
  const t2 = cs.getPropertyValue("--t2").trim();
  const cr = cs.getPropertyValue("--cr").trim();
  const ac = cs.getPropertyValue("--ac").trim();

  const arr = buf.data[buf.sel];
  const padL = 42;
  const padB = 18;
  const padT = 6;
  const plotH = h - padB - padT;
  const maxVal = buf.sel === "tilt" ? 90 : buf.sel === "dist" ? 200 : 4095;

  ctx.strokeStyle = bd;
  ctx.fillStyle = t2;
  ctx.font = "11px ui-monospace, Menlo, Consolas, monospace";

  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    ctx.fillText(String(Math.round(maxVal * (1 - i / 4))), 2, y + 4);
  }

  ctx.fillText("-5 min", padL, h - 4);
  ctx.fillText("now", w - 26, h - 4);

  const th = hello
    ? buf.sel === "tilt"
      ? hello.tilt
      : buf.sel === "dist"
        ? hello.obs
        : buf.sel === "mq2"
          ? hello.gw[0]
          : buf.sel === "mq4"
            ? hello.gw[1]
            : hello.gw[2]
    : 0;

  if (th > 0) {
    const y = padT + plotH * (1 - Math.min(th, maxVal) / maxVal);
    ctx.strokeStyle = cr;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.strokeStyle = ac;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  let penDown = false;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v === null) {
      penDown = false;
      continue;
    }
    const px = padL + (w - padL) * ((600 - arr.length + i) / 599);
    const py = padT + plotH * (1 - Math.min(Math.max(v, 0), maxVal) / maxVal);
    if (penDown) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
    penDown = true;
  }
  ctx.stroke();
  ctx.lineWidth = 1;
}
