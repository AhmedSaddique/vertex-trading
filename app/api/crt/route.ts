// GET /api/crt?symbol=XAUUSD — CRT bot (M15 range + M5 confirmation): candles, every
// detected setup, live state and backtest stats for one instrument.
import type { NextRequest } from "next/server";
import { CrtConfig, CrtGrade, CrtSetup, DEFAULT_CRT, instrumentOf, Ohlc, runCrt } from "@/lib/crt-bot";
import { CRT_SYMBOLS, crtSourceNote, fetchCrtFeed, getCrtSymbol } from "@/lib/crt-feed";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function num(v: string | null, fallback: number, lo: number, hi: number) {
  if (v === null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

function configFrom(p: URLSearchParams): CrtConfig {
  const pick = <T extends string>(v: string | null, options: readonly T[], fallback: T): T =>
    options.includes(v as T) ? (v as T) : fallback;
  const spread = p.get("spread");
  return {
    sessionFilter: p.get("sessionFilter") === null ? DEFAULT_CRT.sessionFilter : p.get("sessionFilter") === "1",
    maxWait: num(p.get("maxWait"), DEFAULT_CRT.maxWait, 1, 8),
    confirmWindow: num(p.get("confirmWindow"), DEFAULT_CRT.confirmWindow, 3, 24),
    entryMode: pick(p.get("entryMode"), ["retest", "market"] as const, DEFAULT_CRT.entryMode),
    entryWindow: num(p.get("entryWindow"), DEFAULT_CRT.entryWindow, 1, 24),
    targetMode: pick(p.get("targetMode"), ["liquidity", "range", "rr"] as const, DEFAULT_CRT.targetMode),
    targetRR: num(p.get("targetRR"), DEFAULT_CRT.targetRR, 0.5, 10),
    minRR: num(p.get("minRR"), DEFAULT_CRT.minRR, 0, 10),
    maxHold: num(p.get("maxHold"), DEFAULT_CRT.maxHold, 6, 288),
    maxDailyLosses: num(p.get("maxDailyLosses"), DEFAULT_CRT.maxDailyLosses, 1, 20),
    minGrade: pick<CrtGrade>(p.get("minGrade"), ["A", "B", "C"] as const, DEFAULT_CRT.minGrade),
    spread: spread === null || spread === "" ? undefined : num(spread, 0, 0, 1000),
  };
}

const TRADED = new Set(["WIN", "LOSS", "TIMEOUT", "OPEN", "PENDING"]);
const DAY = 86_400_000;

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const symbols = CRT_SYMBOLS.map((s) => ({ id: s.id, label: s.label, note: crtSourceNote(s) }));
  const sym = getCrtSymbol(params.get("symbol") ?? "XAUUSD");
  if (!sym) return Response.json({ error: "Unknown symbol", symbols }, { status: 400 });
  const config = configFrom(params);

  try {
    const feed = await fetchCrtFeed(sym);
    const now = Date.now();
    const instrument = instrumentOf(sym.id);
    const res = runCrt(feed.candles, instrument, config, now, feed.livePrice);

    // keep the payload light: full detail for trades and the last week, the rest summarised
    const recent = now - 7 * DAY;
    const setups: CrtSetup[] = res.setups
      .filter((s) => TRADED.has(s.status) || (s.entry > 0 && s.readyTime >= now - 21 * DAY) || s.readyTime >= recent)
      .map((s) => (TRADED.has(s.status) || s.readyTime >= recent ? s : { ...s, checks: [] }));
    const round = (c: Ohlc): Ohlc => {
      const f = 10 ** (instrument.digits + 1);
      const r = (v: number) => Math.round(v * f) / f;
      return { time: c.time, open: r(c.open), high: r(c.high), low: r(c.low), close: r(c.close) };
    };

    const base = {
      symbol: { id: sym.id, label: sym.label, note: crtSourceNote(sym) },
      symbols,
      serverTime: now,
      config,
      instrument,
      spread: res.spread,
      priceSource: feed.priceSource,
      lastPrice: res.lastPrice,
      /** open time of the newest closed M5 candle: shows how fresh the feed is */
      lastClosedM5: res.m5.length ? res.m5[res.m5.length - 1].time : null,
      plans: res.plans,
      formingM5: res.formingM5,
      formingM15: res.formingM15,
      live: res.live,
      watch: res.watch,
      stats: res.stats,
      sessionNow: res.sessionNow,
      lossesToday: res.lossesToday,
      atr15: res.atr15,
    };

    // light response for the 15-second refresh: no candles, only the latest trades
    if (params.get("view") === "live") {
      const trades = res.setups.filter((s) => TRADED.has(s.status)).slice(-25);
      return Response.json({ ...base, setups: trades });
    }

    return Response.json({
      ...base,
      m5: res.m5.slice(-1500).map(round),
      m15: res.m15.slice(-2000).map(round),
      setups,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Feed error";
    return Response.json({ error: message, symbols, symbol: { id: sym.id, label: sym.label, note: crtSourceNote(sym) } }, { status: 502 });
  }
}
