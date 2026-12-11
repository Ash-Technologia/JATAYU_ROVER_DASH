import type { HelloMsg, ReplaySession, TelMsg } from "./types";

const MAX_RECORDED_FRAMES = 6000;

export class SessionStore {
  hello: HelloMsg | null = null;
  frames: TelMsg[] = [];
  events: Array<{ up: number; m: string }> = [];

  recordHello(h: HelloMsg): void {
    this.hello = h;
  }

  recordFrame(t: TelMsg): void {
    this.frames.push(t);
    if (this.frames.length > MAX_RECORDED_FRAMES) {
      this.frames.shift();
    }
  }

  recordEvent(up: number, m: string): void {
    this.events.push({ up, m });
    if (this.events.length > 1000) this.events.shift();
  }

  clear(): void {
    this.frames = [];
    this.events = [];
  }

  exportJson(): string | null {
    if (!this.hello || this.frames.length === 0) return null;
    const payload: ReplaySession = {
      format: "jatayu-session-v1",
      exportedAt: new Date().toISOString(),
      hello: this.hello,
      frames: this.frames,
      events: this.events
    };
    return JSON.stringify(payload);
  }

  exportCsv(): string | null {
    if (this.frames.length === 0) return null;
    const hdr = [
      "uptime_ms", "seq", "mode", "state", "why", "estop", "armed",
      "left_pwm", "right_pwm", "ibus_ok", "ibus_rate_hz", "dist_cm",
      "obstacle", "tilt_deg", "tilt_fault", "mpu_ok", "mq2", "mq4", "mq7",
      "heap_free", "loop_hz", "max_loop_us"
    ].join(",");
    const rows = this.frames.map((f) => [
      f.up, f.seq, f.mode, JSON.stringify(f.state), JSON.stringify(f.why),
      f.est, f.arm, f.l, f.r, f.ibv, f.ibr, f.dist === null ? "" : f.dist.toFixed(1),
      f.obs, f.tilt.toFixed(1), f.tf, f.mpu, f.mq[0], f.mq[1], f.mq[2],
      f.heap, f.lhz, f.lmax
    ].join(","));
    return [hdr, ...rows].join("\n");
  }
}

export function parseReplayFile(text: string): ReplaySession | null {
  try {
    const obj = JSON.parse(text) as Partial<ReplaySession>;
    if (
      obj.format !== "jatayu-session-v1" ||
      !obj.hello ||
      !Array.isArray(obj.frames) ||
      obj.frames.length === 0
    ) {
      return null;
    }
    return {
      format: "jatayu-session-v1",
      exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : "",
      hello: obj.hello,
      frames: obj.frames,
      events: Array.isArray(obj.events) ? obj.events : []
    };
  } catch {
    return null;
  }
}
