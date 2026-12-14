/** One OHLC candle (open time in ms UTC). Any candle type with these fields works, volume is ignored. */
export interface Ohlc {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/**
 * CRT (Candle Range Theory): M15 range + M5 confirmation, as in the "CRT M15 Gold
 * Trading Guide":
 *
 *  1. A completed M15 candle is the range: wick high = Range High, wick low = Range Low.
 *  2. Within the next few M15 candles price sweeps the liquidity beyond one side...
 *  3. ...and that sweep candle closes back inside the range (reclaim). A close outside,
 *     or a sweep of both sides, means no setup.
 *  4. On M5, after the sweep extreme: displacement plus a structure break, either
 *     MSS (close beyond the last M5 swing before the sweep) or CISD (close beyond the
 *     open of the candle run that delivered price into the sweep).
 *  5. Entry on the retest of the broken level (or at market), stop beyond the sweep
 *     extreme plus a spread/volatility buffer, target the opposite range boundary
 *     (or a fixed reward:risk).
 *  6. Skipped: reward:risk too small, stop too wide, outside London / New York (when
 *     filtered), daily loss limit reached, a trade already running. One setup per range.
 *
 * Closed candles only: every decision uses data that existed at that moment, so the
 * backtest is walk-forward. Spread is charged on every trade.
 */

export type CrtDirection = "BUY" | "SELL";
export type CrtStatus = "WIN" | "LOSS" | "TIMEOUT" | "OPEN" | "PENDING" | "MISSED" | "SKIPPED";
export type ConfirmKind = "MSS" | "CISD" | "MSS+CISD";
export type SessionName = "London" | "New York" | "Off-session";
export type CrtGrade = "A" | "B" | "C";

export interface CrtConfig {
  /** only take sweeps that happen in the London or New York window */
  sessionFilter: boolean;
  /** M15 candles after the range candle in which the sweep may happen */
  maxWait: number;
  /** M5 candles after the sweep extreme in which MSS / CISD must appear */
  confirmWindow: number;
  /** retest = limit order at the broken level; market = enter on confirmation */
  entryMode: "retest" | "market";
  /** M5 candles a retest order stays valid */
  entryWindow: number;
  /**
   * liquidity = nearest liquidity pool with enough room: the opposite range boundary first,
   * then external liquidity beyond it (M15 swing points, previous day high/low);
   * range = opposite range boundary only; rr = fixed reward:risk
   */
  targetMode: "liquidity" | "range" | "rr";
  targetRR: number;
  /** skip setups whose reward:risk is below this */
  minRR: number;
  /** M5 candles before a time exit */
  maxHold: number;
  /** stop for the day after this many losses */
  maxDailyLosses: number;
  /** only take setups at this grade or better */
  minGrade: CrtGrade;
  /** spread in price units; omitted = the instrument's default */
  spread?: number;
}

export const DEFAULT_CRT: CrtConfig = {
  sessionFilter: true,
  maxWait: 3,
  confirmWindow: 9,
  entryMode: "retest",
  entryWindow: 6,
  targetMode: "liquidity",
  targetRR: 2,
  minRR: 1.5,
  maxHold: 48,
  maxDailyLosses: 2,
  minGrade: "C",
};

export interface Instrument {
  id: string;
  digits: number;
  /** typical broker spread in price units, charged on every trade */
  spread: number;
  /** units per standard lot */
  contract: number;
  /** how a price move converts to USD: quote currency is USD, base is USD, or a cross */
  usd: "quote" | "base" | "cross";
}

const inst = (id: string, digits: number, spread: number, contract: number, usd: Instrument["usd"]): Instrument => ({
  id,
  digits,
  spread,
  contract,
  usd,
});

export const INSTRUMENTS: Record<string, Instrument> = {
  XAUUSD: inst("XAUUSD", 2, 0.3, 100, "quote"),
  EURUSD: inst("EURUSD", 5, 0.00012, 100_000, "quote"),
  GBPUSD: inst("GBPUSD", 5, 0.00015, 100_000, "quote"),
  AUDUSD: inst("AUDUSD", 5, 0.00015, 100_000, "quote"),
  NZDUSD: inst("NZDUSD", 5, 0.0002, 100_000, "quote"),
  USDJPY: inst("USDJPY", 3, 0.012, 100_000, "base"),
  USDCAD: inst("USDCAD", 5, 0.00018, 100_000, "base"),
  USDCHF: inst("USDCHF", 5, 0.00018, 100_000, "base"),
  EURJPY: inst("EURJPY", 3, 0.02, 100_000, "cross"),
  GBPJPY: inst("GBPJPY", 3, 0.03, 100_000, "cross"),
};

export function instrumentOf(id: string): Instrument {
  return INSTRUMENTS[id] ?? inst(id, 5, 0, 100_000, "cross");
}

/** Lot size that risks `riskPct` of `balance` between entry and stop. Null for crosses (needs a USD rate). */
export function positionSize(i: Instrument, entry: number, sl: number, balance: number, riskPct: number) {
  const riskUsd = (balance * riskPct) / 100;
  const dist = Math.abs(entry - sl);
  if (dist <= 0 || i.usd === "cross") return null;
  const perLot = i.usd === "quote" ? dist * i.contract : (dist * i.contract) / entry;
  return { lots: riskUsd / perLot, riskUsd, perLot };
}

export interface CrtCheck {
  id: string;
  label: string;
  pass: boolean;
  points: number;
  max: number;
  detail: string;
}

export interface CrtSetup {
  id: string;
  direction: CrtDirection;
  /** M15 range candle */
  rangeTime: number;
  rangeHigh: number;
  rangeLow: number;
  /** M15 candle that swept and reclaimed */
  sweepTime: number;
  sweepExtreme: number;
  /** M5 candle that printed the sweep extreme */
  sweepExtremeTime: number;
  /** M5 candle that confirmed (MSS / CISD) */
  confirmTime: number;
  confirm: ConfirmKind;
  mssLevel: number | null;
  cisdLevel: number | null;
  /** strongest displacement candle, as a multiple of the average M5 body */
  displacement: number;
  /** when the order can be placed: confirmation closed and the M15 reclaim close is in */
  readyTime: number;
  entry: number;
  sl: number;
  tp: number;
  /** what the target is, e.g. "range low" or "previous day high" */
  tpLabel: string;
  risk: number;
  rr: number;
  session: SessionName;
  score: number;
  grade: CrtGrade;
  checks: CrtCheck[];
  status: CrtStatus;
  reason?: string;
  /** retest order expiry (pending orders) */
  expiresTime?: number;
  fillTime?: number;
  exitTime?: number;
  exitPrice?: number;
  /** result in R after spread; for an open trade, the live R */
  r?: number;
}

/** A range or sweep that is still developing on the latest data. */
export interface CrtWatch {
  stage: "RANGE" | "SWEPT";
  direction?: CrtDirection;
  rangeTime: number;
  rangeHigh: number;
  rangeLow: number;
  sweepTime?: number;
  sweepExtreme?: number;
  detail: string;
}

export interface CrtBucket {
  label: string;
  trades: number;
  wins: number;
  winRate: number;
  avgR: number;
  totalR: number;
}

export interface CrtStats {
  trades: number;
  wins: number;
  losses: number;
  timeouts: number;
  winRate: number;
  avgR: number;
  totalR: number;
  profitFactor: number;
  maxLosingStreak: number;
  maxDrawdownR: number;
  equity: { time: number; r: number }[];
  bySession: CrtBucket[];
  byGrade: CrtBucket[];
  byDirection: CrtBucket[];
  byConfirm: CrtBucket[];
  missed: number;
  skipped: number;
  noConfirm: number;
  days: number;
}

/**
 * What has to happen next for a trade on a watched range, with the levels the trade would
 * use. Before the sweep the levels are projections; once swept they are the bot's own.
 */
export interface CrtPlanSide {
  /** SELL when the range high is swept, BUY when the range low is swept */
  direction: CrtDirection;
  /** WAIT_SWEEP: price still inside; SWEEPING: beyond the level now, the M15 close decides;
   *  WAIT_CONFIRM: swept and reclaimed, waiting for the M5 MSS / CISD close */
  stage: "WAIT_SWEEP" | "SWEEPING" | "WAIT_CONFIRM";
  /** range boundary price has to run through */
  trigger: number;
  /** live price to the trigger (0 once beyond it) */
  distance: number;
  sweepExtreme: number | null;
  /** an M5 close beyond one of these (with a strong candle) confirms */
  mss: number | null;
  cisd: number | null;
  entry: number;
  sl: number;
  tp: number;
  tpLabel: string;
  rr: number;
  /** true while entry / stop are projections */
  estimated: boolean;
  /** why the bot would skip it at these levels, if it would */
  warning: string | null;
}

export interface CrtPlan {
  rangeTime: number;
  rangeHigh: number;
  rangeLow: number;
  /** after this time the setup can no longer form (sweep window or confirmation window over) */
  validUntil: number;
  sides: CrtPlanSide[];
}

export interface CrtResult {
  instrument: Instrument;
  spread: number;
  m5: Ohlc[];
  m15: Ohlc[];
  formingM5: Ohlc | null;
  formingM15: Ohlc | null;
  setups: CrtSetup[];
  live: CrtSetup | null;
  watch: CrtWatch[];
  /** trade plans for the watched ranges: swept-and-waiting first, then the range to watch */
  plans: CrtPlan[];
  stats: CrtStats;
  sessionNow: SessionName;
  lossesToday: number;
  atr15: number;
  lastPrice: number;
}

const M5 = 5 * 60_000;
const M15 = 15 * 60_000;
const H1 = 60 * 60_000;
const DAY = 24 * H1;
const GAP = 30 * 60_000; // a hole this long in M5 data = market closed
const GRADE_RANK: Record<CrtGrade, number> = { A: 3, B: 2, C: 1 };

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const body = (c: Ohlc) => Math.abs(c.close - c.open);
const rng = (c: Ohlc) => c.high - c.low;

// ---------- time helpers

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function hourIn(t: number, tz: string): number {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    fmtCache.set(tz, f);
  }
  let h = 0;
  let m = 0;
  for (const p of f.formatToParts(new Date(t))) {
    if (p.type === "hour") h = Number(p.value);
    else if (p.type === "minute") m = Number(p.value);
  }
  return h + m / 60;
}

/** London 07:00-12:00 London time, New York 07:00-12:00 New York time (daylight saving handled). */
export function crtSession(t: number): SessionName {
  const ny = hourIn(t, "America/New_York");
  if (ny >= 7 && ny < 12) return "New York";
  const ldn = hourIn(t, "Europe/London");
  if (ldn >= 7 && ldn < 12) return "London";
  return "Off-session";
}

/** Gold / forex week: closed from Friday 21:00 UTC to Sunday 22:00 UTC (approximate). */
export function marketOpen(t: number): boolean {
  const d = new Date(t);
  const day = d.getUTCDay();
  const h = d.getUTCHours();
  if (day === 6) return false;
  if (day === 5 && h >= 21) return false;
  if (day === 0 && h < 22) return false;
  return true;
}

// ---------- series helpers

interface Bar extends Ohlc {
  /** index range of the source candles */
  first: number;
  last: number;
}

function aggregate(src: Ohlc[], ms: number): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const t = Math.floor(c.time / ms) * ms;
    const cur = out[out.length - 1];
    if (cur && cur.time === t) {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.last = i;
    } else {
      out.push({ time: t, open: c.open, high: c.high, low: c.low, close: c.close, first: i, last: i });
    }
  }
  return out;
}

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k)));
  return out;
}

/** Swing highs / lows: extreme of `k` candles each side (first of equal extremes wins). */
function swings(c: Ohlc[], k: number) {
  const hi: boolean[] = new Array(c.length).fill(false);
  const lo: boolean[] = new Array(c.length).fill(false);
  for (let j = k; j < c.length - k; j++) {
    let h = true;
    let l = true;
    for (let q = j - k; q <= j + k && (h || l); q++) {
      if (q === j) continue;
      if (q < j ? c[q].high >= c[j].high : c[q].high > c[j].high) h = false;
      if (q < j ? c[q].low <= c[j].low : c[q].low < c[j].low) l = false;
    }
    hi[j] = h;
    lo[j] = l;
  }
  return { hi, lo };
}

/** Mean of f over the `n` items before i (exclusive). */
function trailingMean(c: Ohlc[], n: number, f: (x: Ohlc) => number): number[] {
  const out: number[] = new Array(c.length);
  let sum = 0;
  for (let i = 0; i < c.length; i++) {
    const cnt = Math.min(i, n);
    out[i] = (cnt ? sum / cnt : f(c[i])) || 1e-9;
    sum += f(c[i]);
    if (i >= n) sum -= f(c[i - n]);
  }
  return out;
}

// ---------- detection

interface Candidate {
  d: 1 | -1; // +1 buy (swept the low), -1 sell (swept the high)
  r: number;
  s: number;
  extreme: number;
  e: number;
  k: number;
  ready: number;
  kind: ConfirmKind;
  mss: number | null;
  cisd: number | null;
  /** broken MSS / CISD levels price is still beyond when the order goes in, nearest first */
  levels: number[];
  displacement: number;
  rangePts: number;
  rangeDetail: string;
  liqPts: number;
  liqDetail: string;
}

interface Pending {
  d: 1 | -1;
  r: number;
  s: number;
  extreme: number;
  /** for a sweep still waiting on M5: the candle of the extreme and the levels to break */
  e?: number;
  mss?: number | null;
  cisd?: number | null;
}

export function runCrt(
  all5: Ohlc[],
  instrument: Instrument,
  cfg: CrtConfig = DEFAULT_CRT,
  now = Date.now(),
  /** latest traded price, when the feed has no forming candle (used for live R and the price line) */
  livePrice?: number,
): CrtResult {
  const spread = cfg.spread ?? instrument.spread;
  const sorted = all5.filter((c) => marketOpen(c.time)).sort((a, b) => a.time - b.time);
  const lastRaw = sorted[sorted.length - 1];
  const formingM5 = lastRaw && lastRaw.time + M5 > now ? lastRaw : null;
  const c5 = formingM5 ? sorted.slice(0, -1) : sorted;
  const n5 = c5.length;
  const knownUntil = n5 ? c5[n5 - 1].time + M5 : 0;

  // M15 bars from M5; the last bucket is complete only once all its 15 minutes have passed
  const bars = aggregate(c5, M15);
  let open15: Bar | null = null;
  if (bars.length && bars[bars.length - 1].time + M15 > knownUntil) open15 = bars.pop()!;
  // the M15 candle forming now: closed M5 candles of this quarter hour plus the forming M5
  let formingM15: Ohlc | null = null;
  if (formingM5) {
    const t = Math.floor(formingM5.time / M15) * M15;
    const base = open15 && open15.time === t ? open15 : null;
    formingM15 = {
      time: t,
      open: base ? base.open : formingM5.open,
      high: Math.max(base?.high ?? -Infinity, formingM5.high),
      low: Math.min(base?.low ?? Infinity, formingM5.low),
      close: formingM5.close,
    };
  } else if (open15) {
    const { time, open, high, low, close } = open15;
    formingM15 = { time, open, high, low, close };
  }
  const n15 = bars.length;

  const atr = trailingMean(bars, 14, rng);
  const sw15 = swings(bars, 2);
  const sw5 = swings(c5, 2);
  const avgBody5 = trailingMean(c5, 20, body);

  // previous day high / low (UTC days)
  const dayHL = new Map<number, { high: number; low: number }>();
  for (const b of bars) {
    const key = Math.floor(b.time / DAY);
    const cur = dayHL.get(key);
    if (cur) {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
    } else dayHL.set(key, { high: b.high, low: b.low });
  }
  const dayKeys = Array.from(dayHL.keys()).sort((a, b) => a - b);
  const prevDay = (t: number) => {
    const key = Math.floor(t / DAY);
    let prev: { high: number; low: number } | null = null;
    for (const k of dayKeys) {
      if (k >= key) break;
      prev = dayHL.get(k)!;
    }
    return prev;
  };

  // H1 bias from EMA 20 / 50 on H1 candles that closed before the bar in question
  const h1 = aggregate(bars, H1).filter((h) => h.time + H1 <= knownUntil);
  const h1Close = h1.map((h) => h.close);
  const e20 = ema(h1Close, 20);
  const e50 = ema(h1Close, 50);
  const biasAt = (t: number): { dir: 1 | -1 | 0; detail: string } => {
    let h = -1;
    for (let lo = 0, hi = h1.length - 1; lo <= hi; ) {
      const mid = (lo + hi) >> 1;
      if (h1[mid].time + H1 <= t) {
        h = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (h < 50) return { dir: 0, detail: "not enough H1 history" };
    if (e20[h] > e50[h] && h1[h].close > e50[h]) return { dir: 1, detail: "H1 bullish (EMA20 > EMA50)" };
    if (e20[h] < e50[h] && h1[h].close < e50[h]) return { dir: -1, detail: "H1 bearish (EMA20 < EMA50)" };
    return { dir: 0, detail: "H1 ranging" };
  };

  const fmt = (p: number) => p.toFixed(instrument.digits);
  const eps = (i: number) => 0.03 * atr[i];

  /** range candle r is a sensible size (not unclear, not a news spike) */
  const rangeOk = (r: number) => {
    const ratio = rng(bars[r]) / atr[r];
    return ratio >= 0.5 && ratio <= 3;
  };
  /** bars between r and s stayed inside the range and swept nothing */
  const stayedInside = (r: number, s: number) => {
    const R = bars[r];
    for (let q = r + 1; q < s; q++) {
      const b = bars[q];
      if (b.high > R.high + eps(r) || b.low < R.low - eps(r)) return false;
      if (b.close > R.high || b.close < R.low) return false;
    }
    return true;
  };
  const sweeps = (r: number, s: number, d: 1 | -1) => {
    const R = bars[r];
    const S = bars[s];
    if (S.close > R.high || S.close < R.low) return false; // no reclaim: closed outside
    return d < 0
      ? S.high > R.high + eps(r) && S.low >= R.low - eps(r)
      : S.low < R.low - eps(r) && S.high <= R.high + eps(r);
  };
  const scoreRange = (r: number, s: number, d: 1 | -1) => {
    const R = bars[r];
    const ratio = rng(R) / atr[r];
    const rangePts = ratio >= 0.8 && ratio <= 2 ? 2 : 1;
    const extreme = d < 0 ? bars[s].high : bars[s].low;
    const edge = d < 0 ? R.high : R.low;
    const zoneLo = d < 0 ? edge - 0.3 * atr[r] : extreme;
    const zoneHi = d < 0 ? extreme : edge + 0.3 * atr[r];
    const inZone = (p: number) => p >= zoneLo && p <= zoneHi;
    const pd = prevDay(R.time);
    let liqPts = 0.5;
    let liqDetail = `only the range ${d < 0 ? "high" : "low"} itself`;
    if (pd && inZone(d < 0 ? pd.high : pd.low)) {
      liqPts = 2;
      liqDetail = `previous day ${d < 0 ? "high" : "low"} ${fmt(d < 0 ? pd.high : pd.low)} swept`;
    } else {
      for (let j = r - 2; j >= Math.max(0, r - 48); j--) {
        if (d < 0 ? sw15.hi[j] && inZone(bars[j].high) : sw15.lo[j] && inZone(bars[j].low)) {
          liqPts = 1.5;
          liqDetail = `M15 swing ${d < 0 ? "high" : "low"} ${fmt(d < 0 ? bars[j].high : bars[j].low)} swept`;
          break;
        }
      }
    }
    return {
      rangePts,
      rangeDetail: `${fmt(R.low)} – ${fmt(R.high)} · ${ratio.toFixed(2)}× ATR`,
      liqPts,
      liqDetail,
    };
  };

  /**
   * Take-profit for direction d from `entry` with `risk`: the opposite range boundary, a fixed R,
   * or (liquidity mode) the nearest liquidity pool giving at least the minimum RR: the range
   * boundary, unbroken M15 swing points of the last day up to bar `last`, the previous day high/low.
   */
  const targetFor = (d: 1 | -1, R: Bar, last: number, entry: number, risk: number, t: number) => {
    const boundary = { p: d > 0 ? R.high : R.low, label: d > 0 ? "range high" : "range low" };
    if (cfg.targetMode === "rr") return { p: entry + d * cfg.targetRR * risk, label: `fixed ${cfg.targetRR}R` };
    if (cfg.targetMode !== "liquidity" || risk <= 0) return boundary;
    const pools = [boundary];
    for (let j = last - 2; j >= Math.max(0, last - 96); j--) {
      const p = d > 0 ? bars[j].high : bars[j].low;
      if (!(d > 0 ? sw15.hi[j] : sw15.lo[j]) || d * (p - boundary.p) <= 0) continue;
      let taken = false;
      for (let q = j + 1; q <= last && !taken; q++) taken = d > 0 ? bars[q].high >= p : bars[q].low <= p;
      if (!taken) pools.push({ p, label: `M15 swing ${d > 0 ? "high" : "low"}` });
    }
    const pd = prevDay(t);
    if (pd) pools.push({ p: d > 0 ? pd.high : pd.low, label: `previous day ${d > 0 ? "high" : "low"}` });
    const ahead = pools.filter((x) => d * (x.p - entry) > 0).sort((a, b) => d * (a.p - b.p));
    return ahead.find((x) => (d * (x.p - entry)) / risk >= cfg.minRR) ?? ahead[0] ?? boundary;
  };

  const candidates: Candidate[] = [];
  const failed: { p: Pending; reason: string }[] = [];
  const waiting: Pending[] = [];
  const used = new Set<number>();

  for (let s = 15; s < n15; s++) {
    let pick: (Pending & ReturnType<typeof scoreRange>) | null = null;
    for (const d of [-1, 1] as const) {
      for (let r = s - 1; r >= Math.max(14, s - cfg.maxWait); r--) {
        if (used.has(r) || !rangeOk(r) || !stayedInside(r, s) || !sweeps(r, s, d)) continue;
        const sc = scoreRange(r, s, d);
        if (!pick || sc.rangePts + sc.liqPts > pick.rangePts + pick.liqPts) {
          pick = { d, r, s, extreme: d < 0 ? bars[s].high : bars[s].low, ...sc };
        }
      }
    }
    if (!pick) continue;
    used.add(pick.r);
    const { d, r } = pick;
    const R = bars[r];
    const S = bars[s];
    let X = pick.extreme;

    // the M5 candle that printed the sweep extreme
    let e = S.first;
    for (let j = S.first; j <= S.last; j++) if (d < 0 ? c5[j].high > c5[e].high : c5[j].low < c5[e].low) e = j;

    const delivering = (c: Ohlc) => (d > 0 ? c.close < c.open : c.close > c.open);
    const levelsFrom = (ex: number) => {
      // MSS: last M5 swing on the other side before the sweep extreme
      let mss: number | null = null;
      for (let j = ex - 1; j >= Math.max(0, ex - 24); j--) {
        if (d > 0 ? sw5.hi[j] : sw5.lo[j]) {
          mss = d > 0 ? c5[j].high : c5[j].low;
          break;
        }
      }
      if (mss === null && ex >= 6) {
        const seg = c5.slice(ex - 6, ex);
        mss = d > 0 ? Math.max(...seg.map((c) => c.high)) : Math.min(...seg.map((c) => c.low));
      }
      // CISD: open of the candle run that delivered price into the sweep
      let cisd: number | null = null;
      let t0 = delivering(c5[ex]) ? ex : ex - 1;
      if (t0 >= 0 && delivering(c5[t0])) {
        while (t0 - 1 >= 0 && delivering(c5[t0 - 1]) && ex - t0 < 8) t0--;
        cisd = c5[t0].open;
      }
      return { mss, cisd };
    };
    let { mss, cisd } = levelsFrom(e);

    const isDisp = (j: number) => {
      const c = c5[j];
      const r5 = rng(c);
      if (r5 <= 0 || d * (c.close - c.open) <= 0) return 0;
      const pos = d > 0 ? (c.close - c.low) / r5 : (c.high - c.close) / r5;
      const mult = body(c) / avgBody5[j];
      return mult >= 1.5 && pos >= 0.6 ? mult : 0;
    };

    let k = -1;
    let kind: ConfirmKind = "CISD";
    let disp = 0;
    let reason = "";
    let ranOut = false;
    let end = e + cfg.confirmWindow;
    const hardEnd = S.last + 2 * cfg.confirmWindow;
    for (let j = e + 1; j <= Math.min(end, hardEnd); j++) {
      if (j >= n5) {
        ranOut = true;
        break;
      }
      const c = c5[j];
      if (c.time - c5[j - 1].time > GAP) {
        reason = "market closed before confirmation";
        break;
      }
      // a later M15 candle closing outside the range = sustained acceptance outside, no reclaim
      if (j > S.last && (c.time + M5) % M15 === 0 && (d > 0 ? c.close < R.low : c.close > R.high)) {
        reason = "an M15 candle closed back outside the range (no reclaim)";
        break;
      }
      if (d > 0 ? c.low < X : c.high > X) {
        // a deeper wick is still the same sweep: move the extreme and look again from there
        X = d > 0 ? c.low : c.high;
        e = j;
        ({ mss, cisd } = levelsFrom(j));
        disp = 0;
        end = j + cfg.confirmWindow;
        continue;
      }
      disp = Math.max(disp, isDisp(j));
      const bMss = mss !== null && d * (c.close - mss) > 0;
      const bCisd = cisd !== null && d * (c.close - cisd) > 0;
      if (disp > 0 && (bMss || bCisd)) {
        k = j;
        kind = bMss && bCisd ? "MSS+CISD" : bMss ? "MSS" : "CISD";
        break;
      }
    }
    if (k < 0) {
      if (ranOut && !reason) waiting.push({ ...pick, extreme: X, e, mss, cisd });
      else
        failed.push({
          p: { ...pick, extreme: X },
          reason: reason || `no M5 MSS/CISD with displacement within ${cfg.confirmWindow * 5} min`,
        });
      continue;
    }

    // the order goes in once the confirmation candle and the M15 reclaim close are both done
    const ready = Math.max(k, S.last);
    const levels = [mss, cisd]
      .filter((l): l is number => l !== null && d * (c5[ready].close - l) > 0)
      .sort((a, b) => Math.abs(c5[ready].close - a) - Math.abs(c5[ready].close - b));
    if (levels.length === 0) {
      failed.push({ p: { ...pick, extreme: X }, reason: "confirmation lost before the M15 close" });
      continue;
    }
    candidates.push({
      d,
      r,
      s,
      extreme: X,
      e,
      k,
      ready,
      kind,
      mss,
      cisd,
      levels,
      displacement: disp,
      rangePts: pick.rangePts,
      rangeDetail: pick.rangeDetail,
      liqPts: pick.liqPts,
      liqDetail: pick.liqDetail,
    });
  }

  // ---------- trade plan, filters and simulation, in the order setups became ready

  candidates.sort((a, b) => c5[a.ready].time - c5[b.ready].time);
  const setups: CrtSetup[] = [];
  const lossesByDay = new Map<number, number>();
  let busyUntil = -Infinity;

  for (const cd of candidates) {
    const { d, r, s } = cd;
    const R = bars[r];
    const S = bars[s];
    const a15 = atr[s];
    const buffer = spread + 0.05 * a15;
    const sl = cd.extreme - d * buffer;
    const entry = cfg.entryMode === "retest" ? cd.levels[0] : c5[cd.ready].close;
    const risk = d * (entry - sl);
    const target = targetFor(d, R, s, entry, risk, S.time);
    const tp = target.p;
    const reward = d * (tp - entry);
    const rr = risk > 0 ? reward / risk : 0;
    const readyTime = c5[cd.ready].time + M5;
    const session = crtSession(S.time);
    const bias = biasAt(S.time);

    const biasPts = bias.dir === d ? 1.5 : bias.dir === 0 ? 0.75 : 0;
    const confPts = cd.kind === "MSS+CISD" ? 2 : cd.kind === "MSS" ? 1.75 : 1.25;
    const sessPts = session === "Off-session" ? 0 : 1.5;
    const rrPts = rr >= 3 ? 1 : rr >= 2 ? 0.75 : rr >= 1.5 ? 0.5 : 0.25;
    const side = d > 0 ? "low" : "high";
    const checks: CrtCheck[] = [
      {
        id: "range",
        label: "M15 range candle complete, high/low marked",
        pass: true,
        points: cd.rangePts,
        max: 2,
        detail: cd.rangeDetail,
      },
      {
        id: "liquidity",
        label: "Relevant liquidity at the swept side",
        pass: cd.liqPts >= 1.5,
        points: cd.liqPts,
        max: 2,
        detail: cd.liqDetail,
      },
      {
        id: "sweep",
        label: `Sweep beyond the range ${side}`,
        pass: true,
        points: 0,
        max: 0,
        detail: `reached ${fmt(cd.extreme)}, ${(Math.abs(cd.extreme - (d > 0 ? R.low : R.high)) / a15).toFixed(2)}× ATR beyond`,
      },
      {
        id: "reclaim",
        label: "Reclaim: M15 closed back inside the range",
        pass: true,
        points: 0,
        max: 0,
        detail: `sweep candle closed at ${fmt(S.close)}`,
      },
      {
        id: "confirm",
        label: "M5 MSS / CISD with displacement",
        pass: true,
        points: confPts,
        max: 2,
        detail: `${cd.kind}${cd.mss !== null ? ` · MSS ${fmt(cd.mss)}` : ""}${cd.cisd !== null ? ` · CISD ${fmt(cd.cisd)}` : ""} · displacement ${cd.displacement.toFixed(1)}× avg body`,
      },
      {
        id: "session",
        label: "London / New York session",
        pass: session !== "Off-session",
        points: sessPts,
        max: 1.5,
        detail: session,
      },
      {
        id: "bias",
        label: "Higher-timeframe bias agrees",
        pass: bias.dir === d,
        points: biasPts,
        max: 1.5,
        detail: bias.detail,
      },
      {
        id: "rr",
        label: "Entry, SL and TP defined with room",
        pass: rr >= cfg.minRR,
        points: rrPts,
        max: 1,
        detail: `entry ${fmt(entry)} · SL ${fmt(sl)} · TP ${fmt(tp)} (${target.label}) · RR ${rr.toFixed(2)}`,
      },
    ];
    const score = Math.round(clamp(checks.reduce((x, c) => x + c.points, 0), 0, 10) * 10) / 10;
    const grade: CrtGrade = score >= 7.5 ? "A" : score >= 6 ? "B" : "C";

    const setup: CrtSetup = {
      id: `${R.time}:${d > 0 ? "B" : "S"}`,
      direction: d > 0 ? "BUY" : "SELL",
      rangeTime: R.time,
      rangeHigh: R.high,
      rangeLow: R.low,
      sweepTime: S.time,
      sweepExtreme: cd.extreme,
      sweepExtremeTime: c5[cd.e].time,
      confirmTime: c5[cd.k].time,
      confirm: cd.kind,
      mssLevel: cd.mss,
      cisdLevel: cd.cisd,
      displacement: cd.displacement,
      readyTime,
      entry,
      sl,
      tp,
      tpLabel: target.label,
      risk,
      rr,
      session,
      score,
      grade,
      checks,
      status: "SKIPPED",
    };
    setups.push(setup);

    const dayKey = Math.floor(readyTime / DAY);
    const skip =
      cfg.sessionFilter && session === "Off-session"
        ? "outside the London / New York window"
        : reward <= 0
          ? "price already beyond the target"
          : rr < cfg.minRR
            ? `RR ${rr.toFixed(2)} below your minimum ${cfg.minRR}`
            : risk > 2.5 * a15
              ? `stop too wide (${(risk / a15).toFixed(1)}× ATR)`
              : GRADE_RANK[grade] < GRADE_RANK[cfg.minGrade]
                ? `grade ${grade} below your minimum ${cfg.minGrade}`
                : readyTime < busyUntil
                  ? "another CRT trade was still running"
                  : (lossesByDay.get(dayKey) ?? 0) >= cfg.maxDailyLosses
                    ? `daily loss limit (${cfg.maxDailyLosses}) reached`
                    : null;
    checks.push({
      id: "risk",
      label: "Risk within plan (daily limit, one trade at a time)",
      pass: skip === null || !/limit|running/.test(skip),
      points: 0,
      max: 0,
      detail: skip && /limit|running/.test(skip) ? skip : `${lossesByDay.get(dayKey) ?? 0} loss(es) that day`,
    });
    if (skip) {
      setup.reason = skip;
      continue;
    }

    // ----- simulate on M5
    const exitAt = (j: number, price: number, status: CrtStatus) => {
      setup.status = status;
      setup.exitTime = c5[j].time + M5;
      setup.exitPrice = price;
      setup.r = (d * (price - entry)) / risk - spread / risk;
    };
    let fill = -1;
    if (cfg.entryMode === "market") {
      fill = cd.ready;
    } else {
      setup.expiresTime = readyTime + cfg.entryWindow * M5;
      let j = cd.ready + 1;
      for (; j <= cd.ready + cfg.entryWindow && j < n5; j++) {
        const c = c5[j];
        if (c.time - c5[j - 1].time > GAP) {
          setup.status = "MISSED";
          setup.reason = "market closed before the retest";
          break;
        }
        if (d > 0 ? c.low <= entry : c.high >= entry) {
          fill = j;
          break;
        }
        if (d > 0 ? c.high >= tp : c.low <= tp) {
          setup.status = "MISSED";
          setup.reason = "target reached without a retest";
          break;
        }
      }
      if (fill < 0 && setup.status === "SKIPPED") {
        if (j >= n5 && j <= cd.ready + cfg.entryWindow && now < setup.expiresTime) {
          setup.status = "PENDING";
          busyUntil = Infinity;
        } else {
          setup.status = "MISSED";
          setup.reason = `no retest of ${fmt(entry)} within ${cfg.entryWindow * 5} min`;
        }
      }
      if (fill < 0) {
        if (setup.status === "MISSED") busyUntil = Math.min(setup.expiresTime, c5[Math.min(j, n5 - 1)].time + M5);
        continue;
      }
    }

    setup.fillTime = cfg.entryMode === "market" ? readyTime : c5[fill].time;
    // a limit fill and the stop can happen in the same candle: count it as a loss
    if (fill > cd.ready && (d > 0 ? c5[fill].low <= sl : c5[fill].high >= sl)) {
      exitAt(fill, sl, "LOSS");
    } else {
      for (let j = fill + 1; j < n5; j++) {
        const c = c5[j];
        if (c.time - c5[j - 1].time > GAP) {
          exitAt(j - 1, c5[j - 1].close, "TIMEOUT");
          break;
        }
        if (d > 0 ? c.low <= sl : c.high >= sl) {
          exitAt(j, sl, "LOSS");
          break;
        }
        if (d > 0 ? c.high >= tp : c.low <= tp) {
          exitAt(j, tp, "WIN");
          break;
        }
        if (j - fill >= cfg.maxHold) {
          exitAt(j, c.close, "TIMEOUT");
          break;
        }
      }
    }
    if (setup.status === "SKIPPED") {
      setup.status = "OPEN";
      const price = livePrice ?? formingM5?.close ?? c5[n5 - 1].close;
      setup.r = (d * (price - entry)) / risk - spread / risk;
      busyUntil = Infinity;
    } else {
      busyUntil = setup.exitTime!;
      if (setup.status === "LOSS") {
        const k2 = Math.floor(setup.exitTime! / DAY);
        lossesByDay.set(k2, (lossesByDay.get(k2) ?? 0) + 1);
      }
    }
  }

  // sweeps that never confirmed, for the journal
  for (const f of failed) {
    const R = bars[f.p.r];
    setups.push({
      id: `${R.time}:${f.p.d > 0 ? "B" : "S"}`,
      direction: f.p.d > 0 ? "BUY" : "SELL",
      rangeTime: R.time,
      rangeHigh: R.high,
      rangeLow: R.low,
      sweepTime: bars[f.p.s].time,
      sweepExtreme: f.p.extreme,
      sweepExtremeTime: bars[f.p.s].time,
      confirmTime: 0,
      confirm: "CISD",
      mssLevel: null,
      cisdLevel: null,
      displacement: 0,
      readyTime: bars[f.p.s].time + M15,
      entry: 0,
      sl: 0,
      tp: 0,
      tpLabel: "",
      risk: 0,
      rr: 0,
      session: crtSession(bars[f.p.s].time),
      score: 0,
      grade: "C",
      checks: [],
      status: "SKIPPED",
      reason: `no confirmation: ${f.reason}`,
    });
  }
  setups.sort((a, b) => a.readyTime - b.readyTime);

  // ---------- live state

  const live = setups.find((x) => x.status === "PENDING" || x.status === "OPEN") ?? null;
  const watch: CrtWatch[] = waiting.map((p) => ({
    stage: "SWEPT",
    direction: p.d > 0 ? "BUY" : "SELL",
    rangeTime: bars[p.r].time,
    rangeHigh: bars[p.r].high,
    rangeLow: bars[p.r].low,
    sweepTime: bars[p.s].time,
    sweepExtreme: p.extreme,
    detail: `Swept the range ${p.d > 0 ? "low" : "high"} at ${fmt(p.extreme)} and closed back inside. Waiting for M5 MSS/CISD with displacement.`,
  }));
  // ranges still able to be swept by the candle forming now or the next ones
  for (let r = n15 - 1; r >= Math.max(15, n15 - cfg.maxWait) && n15 > 0; r--) {
    if (used.has(r) || !rangeOk(r) || !stayedInside(r, n15)) continue;
    const R = bars[r];
    let detail = "Waiting for price to sweep above the high or below the low, then close back inside.";
    if (formingM15) {
      if (formingM15.high > R.high + eps(r)) detail = "Sweeping the HIGH now: needs the M15 candle to close back inside for a SELL setup.";
      else if (formingM15.low < R.low - eps(r)) detail = "Sweeping the LOW now: needs the M15 candle to close back inside for a BUY setup.";
    }
    watch.push({ stage: "RANGE", rangeTime: R.time, rangeHigh: R.high, rangeLow: R.low, detail });
    break; // the most recent clean range is the one to watch
  }

  const lastPrice = livePrice ?? formingM5?.close ?? c5[n5 - 1]?.close ?? 0;

  // ---------- trade plans: "if price does X, this trade forms"

  const plans: CrtPlan[] = [];
  const lossesNow = lossesByDay.get(Math.floor(now / DAY)) ?? 0;
  const aNow = n15 ? atr[n15 - 1] : 0;
  const planSide = (d: 1 | -1, r: number, swept: Pending | null): CrtPlanSide => {
    const R = bars[r];
    const trigger = d > 0 ? R.low : R.high;
    let extreme: number;
    let mss: number | null = null;
    let cisd: number | null = null;
    let stage: CrtPlanSide["stage"];
    if (swept) {
      extreme = swept.extreme;
      mss = swept.mss ?? null;
      cisd = swept.cisd ?? null;
      stage = "WAIT_CONFIRM";
    } else {
      // where price is in the forming M15 candle, including the live tick
      const hiNow = Math.max(formingM15?.high ?? -Infinity, lastPrice);
      const loNow = Math.min(formingM15?.low ?? Infinity, lastPrice);
      const beyond = d > 0 ? loNow < R.low - eps(r) : hiNow > R.high + eps(r);
      // a typical sweep runs about a quarter ATR past the level
      extreme = beyond ? (d > 0 ? loNow : hiNow) : trigger - d * Math.max(eps(r), 0.25 * aNow);
      stage = beyond ? "SWEEPING" : "WAIT_SWEEP";
      // M5 structure that would have to break: the last confirmed M5 swing on the other side
      for (let j = n5 - 3; j >= Math.max(0, n5 - 24); j--) {
        if (d > 0 ? sw5.hi[j] : sw5.lo[j]) {
          const lv = d > 0 ? c5[j].high : c5[j].low;
          if (d * (lv - extreme) > 0) mss = lv;
          break;
        }
      }
      // CISD: open of the M5 run that is delivering price toward the level right now
      const delivering = (c: Ohlc) => (d > 0 ? c.close < c.open : c.close > c.open);
      let t0 = n5 - 1;
      if (t0 >= 0 && delivering(c5[t0])) {
        while (t0 - 1 >= 0 && delivering(c5[t0 - 1]) && n5 - t0 < 8) t0--;
        if (d * (c5[t0].open - extreme) > 0) cisd = c5[t0].open;
      }
    }
    // the first level price closes through is the nearer one: that is the retest entry
    const levels = [mss, cisd].filter((x): x is number => x !== null && d * (x - extreme) > 0);
    const entry = levels.length ? (d > 0 ? Math.min(...levels) : Math.max(...levels)) : (R.high + R.low) / 2;
    const sl = extreme - d * (spread + 0.05 * aNow);
    const risk = d * (entry - sl);
    const target = targetFor(d, R, n15 - 1, entry, risk, now);
    const rr = risk > 0 ? (d * (target.p - entry)) / risk : 0;
    const warning =
      d * (target.p - entry) <= 0
        ? "no room to the target from here"
        : rr < cfg.minRR
          ? `RR ≈ ${rr.toFixed(2)} is below your minimum ${cfg.minRR}: the bot skips it unless the levels improve`
          : risk > 2.5 * aNow
            ? `stop would be ${(risk / aNow).toFixed(1)}× ATR wide: too wide, skipped`
            : live
              ? "a CRT trade is already running: one trade at a time"
              : lossesNow >= cfg.maxDailyLosses
                ? `daily loss limit (${cfg.maxDailyLosses}) reached`
                : cfg.sessionFilter && !swept && crtSession(now) === "Off-session"
                  ? "outside London / New York now: a sweep before the session opens is skipped"
                  : null;
    return {
      direction: d > 0 ? "BUY" : "SELL",
      stage,
      trigger,
      distance: stage === "WAIT_SWEEP" ? Math.max(0, d > 0 ? lastPrice - trigger : trigger - lastPrice) : 0,
      sweepExtreme: stage === "WAIT_SWEEP" ? null : extreme,
      mss,
      cisd,
      entry,
      sl,
      tp: target.p,
      tpLabel: target.label,
      rr,
      estimated: !swept,
      warning,
    };
  };
  for (const p of waiting) {
    const R = bars[p.r];
    const confirmBy = (p.e !== undefined ? c5[p.e].time : bars[p.s].time + M15) + (cfg.confirmWindow + 1) * M5;
    plans.push({
      rangeTime: R.time,
      rangeHigh: R.high,
      rangeLow: R.low,
      validUntil: confirmBy,
      sides: [planSide(p.d, p.r, p)],
    });
  }
  for (const w of watch) {
    if (w.stage !== "RANGE") continue;
    const r = bars.findIndex((b) => b.time === w.rangeTime);
    if (r < 0) continue;
    plans.push({
      rangeTime: w.rangeTime,
      rangeHigh: w.rangeHigh,
      rangeLow: w.rangeLow,
      validUntil: w.rangeTime + (cfg.maxWait + 1) * M15,
      sides: [planSide(-1, r, null), planSide(1, r, null)],
    });
  }

  return {
    plans,
    instrument,
    spread,
    m5: c5,
    m15: bars.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })),
    formingM5,
    formingM15,
    setups,
    live,
    watch,
    stats: statsOf(setups, n5 ? (c5[n5 - 1].time - c5[0].time) / DAY : 0),
    sessionNow: crtSession(now),
    lossesToday: lossesByDay.get(Math.floor(now / DAY)) ?? 0,
    atr15: n15 ? atr[n15 - 1] : 0,
    lastPrice,
  };
}

function bucket(label: string, xs: CrtSetup[]): CrtBucket {
  const totalR = xs.reduce((a, x) => a + (x.r ?? 0), 0);
  const wins = xs.filter((x) => (x.r ?? 0) > 0).length;
  return {
    label,
    trades: xs.length,
    wins,
    winRate: xs.length ? wins / xs.length : 0,
    avgR: xs.length ? totalR / xs.length : 0,
    totalR,
  };
}

function statsOf(setups: CrtSetup[], days: number): CrtStats {
  const closed = setups.filter((x) => x.status === "WIN" || x.status === "LOSS" || x.status === "TIMEOUT");
  closed.sort((a, b) => (a.exitTime ?? 0) - (b.exitTime ?? 0));
  let cum = 0;
  let peak = 0;
  let dd = 0;
  let streak = 0;
  let maxStreak = 0;
  const equity: { time: number; r: number }[] = [];
  for (const t of closed) {
    cum += t.r ?? 0;
    peak = Math.max(peak, cum);
    dd = Math.max(dd, peak - cum);
    streak = (t.r ?? 0) <= 0 ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
    equity.push({ time: t.exitTime ?? 0, r: cum });
  }
  const pos = closed.reduce((a, t) => a + Math.max(0, t.r ?? 0), 0);
  const neg = closed.reduce((a, t) => a + Math.max(0, -(t.r ?? 0)), 0);
  const all = bucket("All", closed);
  return {
    trades: closed.length,
    wins: all.wins,
    losses: closed.filter((t) => t.status === "LOSS").length,
    timeouts: closed.filter((t) => t.status === "TIMEOUT").length,
    winRate: all.winRate,
    avgR: all.avgR,
    totalR: all.totalR,
    profitFactor: neg > 0 ? pos / neg : pos > 0 ? Infinity : 0,
    maxLosingStreak: maxStreak,
    maxDrawdownR: dd,
    equity,
    bySession: (["London", "New York", "Off-session"] as const).map((s) =>
      bucket(s, closed.filter((t) => t.session === s)),
    ),
    byGrade: (["A", "B", "C"] as const).map((g) => bucket(`Grade ${g}`, closed.filter((t) => t.grade === g))),
    byDirection: (["BUY", "SELL"] as const).map((d) => bucket(d, closed.filter((t) => t.direction === d))),
    byConfirm: (["MSS", "CISD", "MSS+CISD"] as const).map((k) => bucket(k, closed.filter((t) => t.confirm === k))),
    missed: setups.filter((x) => x.status === "MISSED").length,
    skipped: setups.filter((x) => x.status === "SKIPPED" && !x.reason?.startsWith("no confirmation")).length,
    noConfirm: setups.filter((x) => x.reason?.startsWith("no confirmation")).length,
    days,
  };
}
