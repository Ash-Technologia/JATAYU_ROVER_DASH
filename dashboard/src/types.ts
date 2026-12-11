export interface HelloMsg {
  t: "hello";
  pv: number;
  fw: string;
  boot: number;
  reset: string;
  cid: number;
  maxpwm: number;
  tilt: number;
  obs: number;
  hb: number;
  gw: [number, number, number];
  warm: number;
  pin: number;
  txreq: number;
  echoblk: number;
  armthr: number;
  nvs?: number;
  bad?: boolean;
}

export interface TelMsg {
  t: "tel";
  pv: number;
  seq: number;
  boot: number;
  up: number;
  mode: number;
  sc: number;
  state: string;
  why: string;
  est: number;
  own: number;
  arm: number;
  lim: number;
  l: number;
  r: number;
  en: number;
  ibv: number;
  ibf: number;
  ibr: number;
  iba: number;
  ch: [number, number, number, number, number, number];
  txok: number;
  hba: number;
  dist: number | null;
  dage: number;
  obs: number;
  tilt: number;
  tf: number;
  mpu: number;
  mage: number;
  a: [number, number, number];
  g: [number, number, number];
  mt: number;
  mq: [number, number, number];
  mw: number;
  gage: number;
  wr: number;
  heap: number;
  minh: number;
  lhz: number;
  lmax: number;
  cli: number;
}

export interface AckMsg {
  t: "ack";
  c: string;
  ok: number;
  m: string;
}

export interface EvMsg {
  t: "ev";
  up: number;
  m: string;
}

export interface PongMsg {
  t: "pong";
  c: number;
}

export type InboundMsg = HelloMsg | TelMsg | AckMsg | EvMsg | PongMsg;

export interface ReplaySession {
  format: "jatayu-session-v1";
  exportedAt: string;
  hello: HelloMsg;
  frames: TelMsg[];
  events: Array<{ up: number; m: string }>;
}

export interface SafetyIncident {
  up: number;
  kind: string;
  detail: string;
}

export type StageState = "" | "a" | "d" | "w" | "f";
export type GraphKey = "tilt" | "dist" | "mq2" | "mq4" | "mq7";
