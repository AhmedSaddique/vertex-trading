// M5 candles for the CRT bot (server-side only).
//
// Gold: real-time XAU/USD spot from Twelve Data when TWELVEDATA_API_KEY is set (free plan:
// the 5-minute tail is fetched once per candle, about 300 credits a day). Without a key it
// falls back to the app's usual gold feed: COMEX futures (GC=F, 10 minutes delayed on
// Yahoo) re-anchored to OANDA:XAUUSD spot.
// Forex: Yahoo's real-time spot FX symbols (EURUSD=X ...), free, no key.
//
// Deep history is cached (Yahoo serves 60 days of 5-minute bars, Twelve Data 5000 bars)
// and merged with a short tail refreshed as candles close.
import { marketOpen } from "./crt-bot";
import { PAIRS } from "./config";
import { fetchLivePrice, fetchYahoo, resolveAnchor, shiftCandles } from "./data";
import type { Candle, PairConfig } from "./types";

export interface CrtSymbol {
  id: string;
  label: string;
  pair: PairConfig;
  /** Twelve Data symbol, used when TWELVEDATA_API_KEY is set */
  twelveData?: string;
}

const GOLD: PairConfig = PAIRS.find((p) => p.spotSymbol === "OANDA:XAUUSD") ?? {
  name: "GOLD (XAU/USD)",
  source: "yahoo",
  symbol: "GC=F",
  spotSymbol: "OANDA:XAUUSD",
};

const fx = (id: string, label: string): CrtSymbol => ({
  id,
  label,
  pair: { name: label, source: "yahoo", symbol: `${id}=X` },
});

export const CRT_SYMBOLS: CrtSymbol[] = [
  { id: "XAUUSD", label: "Gold (XAU/USD)", pair: GOLD, twelveData: "XAU/USD" },
  fx("EURUSD", "EUR/USD"),
  fx("GBPUSD", "GBP/USD"),
  fx("USDJPY", "USD/JPY"),
  fx("AUDUSD", "AUD/USD"),
  fx("NZDUSD", "NZD/USD"),
  fx("USDCAD", "USD/CAD"),
  fx("USDCHF", "USD/CHF"),
  fx("EURJPY", "EUR/JPY"),
  fx("GBPJPY", "GBP/JPY"),
];

export function getCrtSymbol(id: string): CrtSymbol | undefined {
  return CRT_SYMBOLS.find((s) => s.id === id);
}

const hasTwelveData = (sym: CrtSymbol) => Boolean(sym.twelveData && process.env.TWELVEDATA_API_KEY);

/** Where this instrument's candles come from, for the dashboard. */
export function crtSourceNote(sym: CrtSymbol): string {
  if (hasTwelveData(sym)) return "Real-time XAU/USD spot candles from Twelve Data (your free key).";
  if (sym.twelveData)
    return "COMEX gold futures (GC=F) re-anchored to OANDA:XAUUSD spot. Yahoo delays these candles about 10 minutes, so setups show up late; add TWELVEDATA_API_KEY to .env.local for real-time gold.";
  return "Yahoo Finance spot FX, real-time 5-minute candles. Your broker's prices can differ by a pip or two.";
}

export interface CrtFeed {
  candles: Candle[];
  livePrice: number;
  priceSource: string;
}

const M5 = 300_000;
/**
 * A 5-minute tail is fresh while it already holds the candle that is forming now. If the
 * provider had not published that candle yet when we fetched, retry after 30 s instead of
 * sitting one candle behind until the next boundary.
 */
const tailFresh = (at: number, now: number, candles: Candle[]) => {
  if (!marketOpen(now)) return now - at < 30 * 60_000; // weekend: nothing new to fetch
  const bucket = Math.floor(now / M5) * M5;
  const newest = candles.length ? candles[candles.length - 1].time : 0;
  if (newest >= bucket) return true;
  // not published yet: at most a couple of retries early in the candle, then wait for the next one
  return at >= bucket + 45_000 || (at >= bucket && now - at < 20_000);
};

interface Cached<T> {
  at: number;
  value: T;
}
const store = new Map<string, Cached<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

/** Cache with single-flight loading; serves the last good value if a refresh fails. */
async function cached<T>(
  key: string,
  fresh: (at: number, now: number, value: T) => boolean,
  load: () => Promise<T>,
): Promise<T> {
  const hit = store.get(key) as Cached<T> | undefined;
  if (hit && fresh(hit.at, Date.now(), hit.value)) return hit.value;
  let p = inflight.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load()
      .then((value) => {
        store.set(key, { at: Date.now(), value });
        return value;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  try {
    return await p;
  } catch (e) {
    if (hit) return hit.value;
    throw e;
  }
}

interface TDValue {
  datetime: string;
  open: string;
  high: string;
  low: string;
  close: string;
}

/** Twelve Data 5-minute candles, oldest first. The newest row is the in-progress bar. */
async function fetchTwelveData(symbol: string, size: number): Promise<Candle[]> {
  const key = process.env.TWELVEDATA_API_KEY ?? "";
  const url =
    `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}` +
    `&interval=5min&outputsize=${Math.min(5000, size)}&timezone=UTC&apikey=${key}`;
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  const json = (await res.json()) as { status?: string; message?: string; values?: TDValue[] };
  if (json.status === "error" || !json.values) throw new Error(`Twelve Data: ${json.message ?? `HTTP ${res.status}`}`);
  return json.values
    .map((v) => ({
      time: Date.parse(v.datetime.replace(" ", "T") + "Z"),
      open: Number(v.open),
      high: Number(v.high),
      low: Number(v.low),
      close: Number(v.close),
      volume: 0,
    }))
    .reverse();
}

/**
 * Merge candle lists into 5-minute buckets. Yahoo stamps its last, partial bar with the
 * tick time (e.g. 11:05:26), so bars are keyed by bucket and later lists win.
 */
function mergeM5(...lists: Candle[][]): Candle[] {
  const byBucket = new Map<number, Candle>();
  for (const list of lists) {
    for (const c of list) {
      const t = Math.floor(c.time / M5) * M5;
      byBucket.set(t, { ...c, time: t });
    }
  }
  return [...byBucket.values()].sort((a, b) => a.time - b.time);
}

async function loadTwelveData(sym: CrtSymbol): Promise<CrtFeed> {
  const td = sym.twelveData!;
  const hist = await cached(`td:${sym.id}:hist`, (at, now) => now - at < 30 * 60_000, () => fetchTwelveData(td, 5000));
  const tail = await cached(`td:${sym.id}:tail`, tailFresh, () => fetchTwelveData(td, 60));
  const candles = mergeM5(hist, tail);
  // the tail refreshes once per candle; the live price comes from the free TradingView quote
  const live = await cached(`live:${sym.id}`, (at, now) => now - at < 15_000, () => fetchLivePrice(sym.pair));
  return {
    candles,
    livePrice: live?.price ?? candles[candles.length - 1].close,
    priceSource: live ? `${live.source} (candles: Twelve Data)` : "Twelve Data XAU/USD",
  };
}

async function loadYahoo(sym: CrtSymbol): Promise<CrtFeed> {
  const hist = await cached(`yf:${sym.id}:hist`, (at, now) => now - at < 20 * 60_000, () =>
    fetchYahoo(sym.pair.symbol, "5m", 20_000, "60d"),
  );
  return cached(
    `yf:${sym.id}:feed`,
    (at, now) => now - at < 30_000,
    async () => {
      const recent = await fetchYahoo(sym.pair.symbol, "5m", 1_000, "2d");
      // a bar stamped off the 5-minute grid is Yahoo's partial last bar: not a closed candle
      const onGrid = (cs: Candle[]) => cs.filter((c) => c.time % M5 === 0);
      const raw = mergeM5(onGrid(hist), onGrid(recent));
      if (!raw.length) throw new Error(`no 5m candles for ${sym.pair.symbol}`);
      const anchor = await resolveAnchor(sym.pair, raw[raw.length - 1].close);
      return { candles: shiftCandles(raw, anchor.basis), livePrice: anchor.livePrice, priceSource: anchor.priceSource };
    },
  );
}

export async function fetchCrtFeed(sym: CrtSymbol): Promise<CrtFeed> {
  return hasTwelveData(sym) ? loadTwelveData(sym) : loadYahoo(sym);
}
