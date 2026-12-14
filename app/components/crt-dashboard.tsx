"use client";

import Link from "next/link";
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Ohlc as Candle } from "@/lib/crt-bot";
import {
  CrtBucket,
  CrtConfig,
  CrtPlan,
  CrtPlanSide,
  CrtSetup,
  CrtStats,
  CrtWatch,
  DEFAULT_CRT,
  Instrument,
  marketOpen,
  positionSize,
  SessionName,
} from "@/lib/crt-bot";
import CrtChart from "./crt-chart";
import { TradingViewChart } from "./tradingview-chart";

/** Instrument as listed by /api/crt */
interface SymbolInfo {
  id: string;
  label: string;
  note: string;
}

/** /api/crt?view=live: everything except candles (refreshed every 15 s) */
interface LiveResponse {
  symbol: SymbolInfo;
  symbols: SymbolInfo[];
  serverTime: number;
  config: CrtConfig;
  instrument: Instrument;
  spread: number;
  /** where the live price comes from (gold: OANDA:XAUUSD spot) */
  priceSource: string;
  lastPrice: number;
  lastClosedM5: number | null;
  plans: CrtPlan[];
  formingM5: Candle | null;
  formingM15: Candle | null;
  live: CrtSetup | null;
  watch: CrtWatch[];
  /** profitFactor arrives as null when there were no losing trades (JSON has no Infinity) */
  stats: Omit<CrtStats, "profitFactor"> & { profitFactor: number | null };
  sessionNow: SessionName;
  lossesToday: number;
  atr15: number;
  /** live view: the latest trades only; full view: the whole journal */
  setups: CrtSetup[];
}

/** /api/crt: adds the candles (fetched again only when a new M5 candle closes) */
interface FullResponse extends LiveResponse {
  m5: Candle[];
  m15: Candle[];
}

interface Settings {
  symbolId: string;
  sessionFilter: boolean;
  entryMode: CrtConfig["entryMode"];
  targetMode: CrtConfig["targetMode"];
  targetRR: number;
  minRR: number;
  maxDailyLosses: number;
  minGrade: CrtConfig["minGrade"];
  /** empty = instrument default */
  spread: string;
  balance: number;
  riskPct: number;
  sound: boolean;
  telegram: boolean;
  /** alerts when price nears a range, sweeps it, or waits for M5 confirmation */
  headsUp: boolean;
  showSkipped: boolean;
  tvInterval: "5" | "15";
}

const DEFAULTS: Settings = {
  symbolId: "XAUUSD",
  sessionFilter: DEFAULT_CRT.sessionFilter,
  entryMode: DEFAULT_CRT.entryMode,
  targetMode: DEFAULT_CRT.targetMode,
  targetRR: DEFAULT_CRT.targetRR,
  minRR: DEFAULT_CRT.minRR,
  maxDailyLosses: DEFAULT_CRT.maxDailyLosses,
  minGrade: DEFAULT_CRT.minGrade,
  spread: "",
  balance: 1000,
  riskPct: 0.5,
  sound: true,
  telegram: false,
  headsUp: true,
  showSkipped: false,
  tvInterval: "15",
};
const STORE = "crt:settings:v1";
const LIVE_MS = 15_000;
const M5 = 300_000;
const M15 = 900_000;
const TRADED = new Set(["WIN", "LOSS", "TIMEOUT", "OPEN", "PENDING"]);

function loadSettings(): Settings {
  try {
    const raw = window.localStorage.getItem(STORE);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Settings>) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

const two = (n: number) => String(n).padStart(2, "0");
const fmtClock = (t: number) => {
  const d = new Date(t);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};
const fmtHm = (t: number) => {
  const d = new Date(t);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};
const fmtWhen = (t: number) =>
  new Date(t).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${two(s % 60)}`;
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const signedR = (r: number) => `${r > 0 ? "+" : ""}${r.toFixed(2)}R`;

const STATUS_STYLE: Record<string, string> = {
  WIN: "text-emerald-400",
  LOSS: "text-red-400",
  TIMEOUT: "text-amber-400",
  OPEN: "text-sky-400",
  PENDING: "text-sky-400",
  MISSED: "text-zinc-400",
  SKIPPED: "text-zinc-400",
};

const H2 = "mb-3 text-sm font-semibold uppercase tracking-wide text-zinc-400";
const CARD = "rounded-xl border border-zinc-800 bg-zinc-900/60";
const SELECT = "rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-100 disabled:opacity-40";

// ---- clocks: only these tiny components re-render every second, not the whole page

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
function Clock() {
  return <>{fmtClock(useNow())}</>;
}
function Countdown({ to }: { to: number }) {
  return <>{mmss(to - useNow())}</>;
}
function NextM15() {
  const now = useNow();
  return <>{mmss((Math.floor(now / M15) + 1) * M15 - now)}</>;
}

export default function CrtDashboard() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setSettings((s) => ({ ...s, [k]: v }));
  useEffect(() => {
    window.localStorage.setItem(STORE, JSON.stringify(settings));
  }, [settings]);

  const [snap, setSnap] = useState<LiveResponse | null>(null);
  const [full, setFull] = useState<FullResponse | null>(null);
  const [symbols, setSymbols] = useState<SymbolInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [journalFilter, setJournalFilter] = useState<"trades" | "planned" | "all">("trades");
  const [manual, setManual] = useState<Record<string, boolean>>({});
  const [chartKey, setChartKey] = useState(0);
  const botChartRef = useRef<HTMLElement>(null);

  const query = useMemo(() => {
    const q = new URLSearchParams({
      symbol: settings.symbolId,
      sessionFilter: settings.sessionFilter ? "1" : "0",
      entryMode: settings.entryMode,
      targetMode: settings.targetMode,
      targetRR: String(settings.targetRR),
      minRR: String(settings.minRR),
      maxDailyLosses: String(settings.maxDailyLosses),
      minGrade: settings.minGrade,
    });
    if (settings.spread.trim() !== "") q.set("spread", settings.spread.trim());
    return q.toString();
  }, [settings]);

  // ---- polling: a light snapshot every 15 s; candles + journal again only after a new M5 close
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fullM5: number | null | undefined; // newest closed M5 the loaded candles include
    const get = async <T,>(url: string): Promise<T> => {
      const res = await fetch(url, { cache: "no-store" });
      const j = (await res.json()) as T & { error?: string; symbols?: SymbolInfo[] };
      if (!cancelled && j.symbols) setSymbols(j.symbols);
      if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
      return j;
    };
    const loadFull = async () => {
      const f = await get<FullResponse>(`/api/crt?${query}`);
      if (cancelled) return;
      fullM5 = f.lastClosedM5;
      setFull(f);
      setSnap(f);
    };
    const loop = async () => {
      try {
        if (fullM5 === undefined) await loadFull();
        else {
          const j = await get<LiveResponse>(`/api/crt?${query}&view=live`);
          if (cancelled) return;
          if (j.lastClosedM5 !== fullM5) await loadFull();
          else setSnap(j);
        }
        if (!cancelled) setError(null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Network error");
      }
      if (!cancelled) timer = setTimeout(loop, LIVE_MS);
    };
    loop();
    // the embedded TradingView chart dies if the connection drops mid-load: remount it
    const onOnline = () => setChartKey((k) => k + 1);
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [query]);

  // ---- sound + Telegram
  const audioCtx = useRef<AudioContext | null>(null);
  const [audioReady, setAudioReady] = useState(false);
  const enableAudio = () => {
    if (!audioCtx.current) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx.current = new Ctor();
    }
    audioCtx.current.resume();
    setAudioReady(true);
  };
  const beep = useCallback(
    (up: boolean, count = 3) => {
      if (!settings.sound || !audioCtx.current) return;
      const ctx = audioCtx.current;
      [0, 0.2, 0.4].slice(0, count).forEach((t, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = (up ? 784 : 523) * (i === 2 ? 1.5 : 1);
        g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
        g.gain.exponentialRampToValueAtTime(0.35, ctx.currentTime + t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.17);
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + t);
        o.stop(ctx.currentTime + t + 0.2);
      });
    },
    [settings.sound],
  );
  const notify = useCallback(
    (text: string) => {
      if (!settings.telegram) return;
      fetch("/api/crt/notify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      }).catch(() => undefined);
    },
    [settings.telegram],
  );
  const alerted = useRef<Set<string>>(new Set());
  const primed = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!snap) return;
    const fmt = (v: number) => v.toFixed(snap.instrument.digits);
    const label = snap.symbol.label;
    // trades: once when they become ready, once when they close
    for (const s of snap.setups) {
      if (!TRADED.has(s.status)) continue;
      const recent = snap.serverTime - s.readyTime < 10 * 60_000;
      const key = `${snap.symbol.id}:${s.id}`;
      let text: string | null = null;
      if ((s.status === "PENDING" || s.status === "OPEN") && recent && !alerted.current.has(key)) {
        alerted.current.add(key);
        text =
          `${s.direction === "BUY" ? "🟢" : "🔴"} CRT ${label}: ${s.direction} ${s.status === "PENDING" ? "LIMIT " : ""}${fmt(s.entry)}\n` +
          `🛑 SL ${fmt(s.sl)} · 🎯 TP ${fmt(s.tp)} (${s.tpLabel}) · RR ${s.rr.toFixed(2)}\n` +
          `Grade ${s.grade} ${s.score}/10 · ${s.confirm} · ${s.session}\n⚠️ Not financial advice.`;
      } else if (s.exitTime && snap.serverTime - s.exitTime < 10 * 60_000 && alerted.current.has(key) && !alerted.current.has(`${key}:x`)) {
        alerted.current.add(`${key}:x`);
        text = `CRT ${label}: ${s.direction} closed ${s.status} ${signedR(s.r ?? 0)}`;
      }
      if (text) {
        beep(s.direction === "BUY");
        notify(text);
      }
    }
    // heads-up: price near the range, sweeping it, or swept and waiting for M5
    // (the state already showing when the page opens is not announced)
    const first = !primed.current.has(snap.symbol.id);
    primed.current.add(snap.symbol.id);
    if (!settings.headsUp) return;
    for (const p of snap.plans) {
      for (const s of p.sides) {
        if (s.warning) continue;
        const near = s.stage === "WAIT_SWEEP" && snap.atr15 > 0 && s.distance <= 0.3 * snap.atr15;
        const level = s.stage === "WAIT_CONFIRM" ? "confirm" : s.stage === "SWEEPING" ? "sweep" : near ? "near" : null;
        if (!level) continue;
        const key = `${snap.symbol.id}:${p.rangeTime}:${s.direction}:${level}`;
        if (alerted.current.has(key)) continue;
        alerted.current.add(key);
        if (first) continue;
        const side = s.direction === "BUY" ? "low" : "high";
        const text =
          level === "near"
            ? `👀 CRT ${label}: price ${fmt(snap.lastPrice)} is ${fmt(s.distance)} from the range ${side} ${fmt(s.trigger)}. A sweep + M15 close back inside sets up a ${s.direction}.`
            : level === "sweep"
              ? `⚡ CRT ${label}: sweeping the range ${side} ${fmt(s.trigger)} now. If this M15 candle closes back inside, a ${s.direction} setup forms.`
              : `⏳ CRT ${label}: range ${side} swept and reclaimed. ${s.direction} if an M5 candle closes ${s.direction === "BUY" ? "above" : "below"} ${fmt(s.entry)} with a strong body. Plan ≈ entry ${fmt(s.entry)}, SL ${fmt(s.sl)}, TP ${fmt(s.tp)}.`;
        beep(s.direction === "BUY", 1);
        notify(text);
      }
    }
  }, [snap, beep, notify, settings.headsUp]);

  // ---- derived
  const digits = snap?.instrument.digits ?? 2;
  const fmt = useCallback((v: number) => v.toFixed(digits), [digits]);
  const symbol = symbols.find((s) => s.id === settings.symbolId) ?? snap?.symbol;
  const allSetups = useMemo(() => full?.setups ?? [], [full]);
  const focus = allSetups.find((s) => s.id === selectedId) ?? null;
  const live = snap?.live ?? null;
  const lastTrade = [...allSetups].reverse().find((s) => s.status === "WIN" || s.status === "LOSS" || s.status === "TIMEOUT");
  const checkSetup = focus ?? live ?? lastTrade ?? null;
  const plans = snap?.plans ?? [];
  const watchRange = plans.find((p) => p.sides.length === 2) ?? plans[0] ?? null;
  const limitHit = snap ? snap.lossesToday >= settings.maxDailyLosses : false;
  const closed = snap ? !marketOpen(snap.serverTime) : false;
  const lagMin = snap?.lastClosedM5 ? (snap.serverTime - (snap.lastClosedM5 + M5)) / 60_000 : 0;

  const size = (s: CrtSetup | null) =>
    s && snap && s.entry > 0 ? positionSize(snap.instrument, s.entry, s.sl, settings.balance, settings.riskPct) : null;

  const journal = useMemo(() => {
    const rows = allSetups.filter((s) =>
      journalFilter === "trades" ? TRADED.has(s.status) : journalFilter === "planned" ? s.entry > 0 : true,
    );
    return rows.slice().reverse().slice(0, 300);
  }, [allSetups, journalFilter]);

  const exportCsv = () => {
    if (!full) return;
    const head = ["range_time", "direction", "session", "confirm", "grade", "score", "entry", "sl", "tp", "target", "rr", "status", "result_r", "fill_time", "exit_time", "reason"];
    const iso = (t?: number) => (t ? new Date(t).toISOString() : "");
    const lines = allSetups.map((s) =>
      [
        iso(s.rangeTime),
        s.direction,
        s.session,
        s.confirmTime ? s.confirm : "",
        s.grade,
        s.score,
        s.entry ? fmt(s.entry) : "",
        s.sl ? fmt(s.sl) : "",
        s.tp ? fmt(s.tp) : "",
        s.tpLabel,
        s.rr ? s.rr.toFixed(2) : "",
        s.status,
        s.r !== undefined ? s.r.toFixed(3) : "",
        iso(s.fillTime),
        iso(s.exitTime),
        `"${(s.reason ?? "").replace(/"/g, "'")}"`,
      ].join(","),
    );
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `crt-journal-${full.symbol.id}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const pick = (id: string) => {
    setSelectedId(id === selectedId ? null : id);
    if (id !== selectedId) botChartRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // ---- bot signal card
  const botCard = () => {
    if (error && !snap) {
      return (
        <div className="text-sm text-amber-400">
          {error}
          <div className="mt-2 text-zinc-400">The data feed sometimes blips; the bot retries every {LIVE_MS / 1000} seconds.</div>
        </div>
      );
    }
    if (!snap) return <div className="text-sm text-zinc-400">Loading candles…</div>;
    if (live) {
      const buy = live.direction === "BUY";
      const sz = size(live);
      const pending = live.status === "PENDING";
      return (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className={`text-xs font-bold tracking-widest ${pending ? "text-sky-400" : "text-amber-400"}`}>
              {pending ? "SETUP READY · PLACE LIMIT ORDER" : "IN TRADE"}
            </span>
            <span className="text-xs text-zinc-400">
              Grade <b className="text-zinc-100">{live.grade}</b> · {live.score}/10
            </span>
          </div>
          <div className={`text-4xl font-black tracking-wider ${buy ? "text-emerald-400" : "text-red-400"}`}>
            {live.direction}
            {pending && <span className="ml-2 text-lg font-bold text-zinc-400">LIMIT</span>}
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <Level label="Entry" value={fmt(live.entry)} />
            <Level label="Stop loss" value={fmt(live.sl)} tone="down" />
            <Level label="Take profit" value={fmt(live.tp)} tone="up" />
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-400">
            <span>
              RR <b className="text-zinc-100">{live.rr.toFixed(2)}</b>
            </span>
            <span>Target: {live.tpLabel}</span>
            <span>{live.confirm}</span>
            <span>{live.session}</span>
          </div>
          {pending ? (
            <div className="text-xs text-sky-400">
              Order valid for <Countdown to={live.expiresTime ?? 0} />. If price does not come back to {fmt(live.entry)} by then, the
              setup is skipped (no chasing).
            </div>
          ) : (
            <div className="text-sm">
              Live: <b className={(live.r ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}>{signedR(live.r ?? 0)}</b>
              <span className="text-zinc-400"> · price {fmt(snap.lastPrice)}</span>
            </div>
          )}
          <div className="border-t border-zinc-800 pt-2 text-xs text-zinc-400">
            {sz ? (
              <>
                Size for {settings.riskPct}% of ${settings.balance.toLocaleString()}:{" "}
                <b className="font-mono tabular-nums text-zinc-100">{sz.lots.toFixed(2)} lots</b> (risk ${sz.riskUsd.toFixed(2)})
              </>
            ) : (
              "Lot size: n/a for this cross (needs a USD conversion rate)."
            )}
          </div>
        </div>
      );
    }
    const swept = plans.find((p) => p.sides.some((s) => s.stage === "WAIT_CONFIRM"));
    const sweeping = plans.find((p) => p.sides.some((s) => s.stage === "SWEEPING"));
    const stage = limitHit
      ? { title: "STOPPED FOR TODAY", tone: "text-red-400", text: `Daily loss limit reached (${snap.lossesToday}/${settings.maxDailyLosses}). The plan says stop trading until tomorrow.` }
      : swept
        ? { title: "SWEPT · WAITING FOR M5 CONFIRMATION", tone: "text-amber-400", text: "A range was swept and reclaimed. One strong M5 close through the level in the plan makes it a trade." }
        : sweeping
          ? { title: "SWEEPING A RANGE NOW", tone: "text-amber-400", text: "Price is beyond a range level. If the M15 candle closes back inside, the setup is on." }
          : watchRange
            ? { title: "RANGE MARKED · WATCHING", tone: "text-sky-400", text: `Waiting for price to sweep ${fmt(watchRange.rangeHigh)} (sell side) or ${fmt(watchRange.rangeLow)} (buy side).` }
            : { title: "SCANNING", tone: "text-zinc-400", text: "No clean M15 range to watch right now. Waiting for the next completed M15 candle." };
    return (
      <div className="flex flex-col gap-3">
        <span className={`text-xs font-bold tracking-widest ${stage.tone}`}>{stage.title}</span>
        <div className="text-3xl font-black tracking-wider text-zinc-500">NO TRADE YET</div>
        <div className="text-sm">{stage.text}</div>
        {settings.sessionFilter && snap.sessionNow === "Off-session" && (
          <div className="text-xs text-amber-400">
            Outside the London / New York window: new setups are skipped until the next session. Turn the session filter off in Rules &
            risk to see every setup.
          </div>
        )}
        <div className="text-xs text-zinc-400">
          Next M15 close in <NextM15 />
        </div>
      </div>
    );
  };

  const st = snap?.stats;

  return (
    <main className="min-h-screen bg-zinc-950 px-4 py-8 text-zinc-100 sm:px-8 [&_input[type=range]]:accent-emerald-500">
      <div className="mx-auto max-w-6xl">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <Link href="/" className="text-sm text-zinc-400 transition hover:text-zinc-200">
              ← Dashboard
            </Link>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">
              CRT Bot <span className="text-amber-400">·</span> {snap?.symbol.label ?? symbol?.label ?? "Gold & Forex"}
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              M15 range + M5 confirmation · auto-refreshes every {LIVE_MS / 1000}s ·{" "}
              <span className="font-mono tabular-nums">
                <Clock />
              </span>
            </p>
          </div>
          {snap && (
            <div className="text-right">
              <p className="text-3xl font-bold tabular-nums">{fmt(snap.lastPrice)}</p>
              <p className="text-xs text-zinc-400">
                <span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${error ? "bg-red-500" : lagMin > 10 && !closed ? "bg-amber-400" : "bg-emerald-400"}`} />
                {snap.lastClosedM5 ? `last M5 candle ${fmtHm(snap.lastClosedM5)}` : "no candles"}
                {snap.sessionNow !== "Off-session" ? ` · ${snap.sessionNow} session` : " · off-session"}
              </p>
            </div>
          )}
        </header>

        <div className="mb-6 flex flex-wrap items-center gap-2">
          {(symbols.length ? symbols : [{ id: "XAUUSD", label: "Gold (XAU/USD)", note: "" }]).map((s) => (
            <button
              key={s.id}
              onClick={() => {
                if (s.id === settings.symbolId) return;
                set("symbolId", s.id);
                setSnap(null);
                setFull(null);
                setSelectedId(null);
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                s.id === settings.symbolId
                  ? "border-amber-500/70 bg-amber-950/40 text-amber-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
              }`}
            >
              {s.label}
            </button>
          ))}
          {!audioReady && (
            <button onClick={enableAudio} className="ml-auto rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800">
              🔔 Enable sound alerts
            </button>
          )}
        </div>

        {error && snap && (
          <div className="mb-6 rounded-lg border border-red-900 bg-red-950/50 px-4 py-3 text-sm text-red-300">Refresh failed: {error} (showing the last good data)</div>
        )}
        {closed && (
          <div className="mb-6 rounded-lg border border-zinc-800 bg-zinc-900/60 px-4 py-3 text-sm text-amber-400">
            Gold and forex are closed for the weekend. The bot resumes when the market opens (Sunday about 22:00 UTC).
          </div>
        )}

        <section className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Session" value={snap ? snap.sessionNow : "–"} />
          <Stat label="CRT range high" value={watchRange ? fmt(watchRange.rangeHigh) : "–"} tone="down" />
          <Stat label="CRT range low" value={watchRange ? fmt(watchRange.rangeLow) : "–"} tone="up" />
          <Stat label="M15 ATR" value={snap ? fmt(snap.atr15) : "–"} />
          <Stat label="Next M15 close" value={<NextM15 />} />
          <Stat label="Losses today" value={snap ? `${snap.lossesToday} / ${settings.maxDailyLosses}` : "–"} />
        </section>

        {/* signal + trade plan */}
        <section className="mb-8">
          <h2 className={H2}>Bot signal & next trade plan — where a CRT trade forms</h2>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className={`${CARD} p-4`}>{botCard()}</div>
            <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
              {plans.length === 0 && (
                <div className={`${CARD} p-4 text-sm text-zinc-400`}>
                  {snap ? (
                    <>
                      No CRT range to watch right now (the last M15 candles were too small, too big, or already used). The next range is
                      marked when this M15 candle closes, in <NextM15 />.
                    </>
                  ) : (
                    "Loading the plan…"
                  )}
                </div>
              )}
              {snap &&
                plans.map((p) => (
                  <PlanCard key={`${p.rangeTime}:${p.sides.length}`} plan={p} fmt={fmt} atr={snap.atr15} price={snap.lastPrice} />
                ))}
            </div>
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            Before the sweep the entry, stop and target are estimates from the current M5 structure. They lock in once the M5 confirmation
            candle closes, and the bot then shows the trade on the left.
          </p>
        </section>

        {/* TradingView */}
        <section className="mb-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">Live chart — candles (TradingView)</h2>
            <div className="flex items-center gap-2">
              {(["5", "15"] as const).map((iv) => (
                <button
                  key={iv}
                  onClick={() => set("tvInterval", iv)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                    settings.tvInterval === iv ? "border-amber-500/70 text-amber-300" : "border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
                  }`}
                >
                  M{iv}
                </button>
              ))}
              <button
                onClick={() => setChartKey((k) => k + 1)}
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800"
              >
                ↻ Reload chart
              </button>
            </div>
          </div>
          <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/60">
            <TradingViewChart key={`${chartKey}:${settings.symbolId}`} symbol={`OANDA:${settings.symbolId}`} interval={settings.tvInterval} />
          </div>
          {watchRange && (
            <p className="mt-2 text-xs text-zinc-500">
              Mark the CRT range on this chart with the horizontal line tool: high {fmt(watchRange.rangeHigh)}, low {fmt(watchRange.rangeLow)}{" "}
              (M15 candle of {fmtHm(watchRange.rangeTime)}). The bot chart below draws it for you. Prices can differ from your broker by a
              few points.
            </p>
          )}
        </section>

        {/* bot chart */}
        <section className="mb-8 scroll-mt-4" ref={botChartRef}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">
              Bot chart — range, sweeps and trades marked
              {focus && (
                <span className="ml-2 normal-case tracking-normal text-zinc-500">
                  showing {focus.direction} {fmtWhen(focus.rangeTime)}{" "}
                  <button className="ml-1 text-sky-400" onClick={() => setSelectedId(null)}>
                    clear
                  </button>
                </span>
              )}
            </h2>
            <label className="flex items-center gap-1.5 text-xs text-zinc-400">
              <input type="checkbox" checked={settings.showSkipped} onChange={(e) => set("showSkipped", e.target.checked)} />
              show skipped setups
            </label>
          </div>
          <div className={`${CARD} p-3`}>
            {full && snap && full.symbol.id === snap.symbol.id ? (
              <CrtChart
                m5={full.m5}
                m15={full.m15}
                formingM5={snap.formingM5}
                formingM15={snap.formingM15}
                setups={full.setups}
                watch={snap.watch}
                focus={focus}
                live={live}
                digits={digits}
                lastPrice={snap.lastPrice}
                showSkipped={settings.showSkipped}
              />
            ) : (
              <div className="flex h-[480px] items-center justify-center text-sm text-zinc-400">{error ?? "Loading chart…"}</div>
            )}
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-400">
              <span>
                <span className="text-sky-400">■</span> CRT range (M15 high/low)
              </span>
              <span>
                <span className="text-amber-400">▲▼</span> liquidity sweep
              </span>
              <span>
                <span className="text-amber-400">┄</span> MSS <span style={{ color: "#b38cff" }}>┄</span> CISD
              </span>
              <span>
                <span className="text-emerald-400">■</span> target zone <span className="text-red-400">■</span> stop zone
              </span>
              <span>Drag to scroll · click a journal row to jump to it</span>
            </div>
          </div>
        </section>

        {/* checklist */}
        <section className="mb-8">
          <h2 className={H2}>Checklist — {checkSetup ? (checkSetup === focus ? "selected" : checkSetup === live ? "live" : "last") : ""} setup</h2>
          <div className={`${CARD} grid gap-4 p-4 md:grid-cols-3`}>
            <div className="md:col-span-2">
              {checkSetup ? (
                <>
                  <div className="mb-2 text-xs text-zinc-400">
                    {checkSetup.direction} · range {fmtWhen(checkSetup.rangeTime)} · grade {checkSetup.grade} ({checkSetup.score}/10)
                  </div>
                  <ul className="grid gap-1.5 text-xs sm:grid-cols-2">
                    {checkSetup.checks.map((c) => (
                      <li key={c.id} className="flex gap-2">
                        <span className={c.pass ? "text-emerald-400" : "text-red-400"}>{c.pass ? "✓" : "✗"}</span>
                        <span className="flex-1">
                          {c.label}
                          <span className="block text-zinc-400">{c.detail}</span>
                        </span>
                        {c.max > 0 && (
                          <span className="font-mono tabular-nums text-zinc-400">
                            {c.points}/{c.max}
                          </span>
                        )}
                      </li>
                    ))}
                    {checkSetup.checks.length === 0 && <li className="text-zinc-400">{checkSetup.reason}</li>}
                  </ul>
                </>
              ) : (
                <div className="text-xs text-zinc-400">{full ? "No setup yet." : "Loading…"}</div>
              )}
            </div>
            <div className="flex flex-col gap-1.5 text-xs md:border-l md:border-zinc-800 md:pl-4">
              <div className="text-zinc-400">Your checks (the bot cannot see these):</div>
              {[
                ["news", "No high-impact USD news in the next 30 min"],
                ["spread", "Broker spread is normal"],
                ["journal", "Trade written in the journal"],
              ].map(([k, label]) => (
                <label key={k} className="flex items-center gap-2">
                  <input type="checkbox" checked={Boolean(manual[k])} onChange={(e) => setManual((m) => ({ ...m, [k]: e.target.checked }))} />
                  {label}
                </label>
              ))}
            </div>
          </div>
        </section>

        {/* stats */}
        {st && (
          <section className="mb-8">
            <h2 className={H2}>Backtest — last {st.days.toFixed(0)} days of M5, walk-forward, spread included</h2>
            <div className={`${CARD} p-4`}>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
                <Kpi label="Trades" value={String(st.trades)} />
                <Kpi label="Win rate" value={st.trades ? pct(st.winRate) : "–"} />
                <Kpi label="Avg R" value={st.trades ? signedR(st.avgR) : "–"} tone={st.avgR > 0 ? "up" : st.avgR < 0 ? "down" : undefined} />
                <Kpi label="Total R" value={st.trades ? signedR(st.totalR) : "–"} tone={st.totalR > 0 ? "up" : st.totalR < 0 ? "down" : undefined} />
                <Kpi label="Profit factor" value={st.trades ? (st.profitFactor === null ? "∞" : st.profitFactor.toFixed(2)) : "–"} />
                <Kpi label="Max losing streak" value={String(st.maxLosingStreak)} />
                <Kpi label="Max drawdown" value={`${st.maxDrawdownR.toFixed(1)}R`} />
              </div>
              <div className="mt-4 grid gap-4 lg:grid-cols-3">
                <div className="lg:col-span-1">
                  <div className="mb-1 text-[11px] text-zinc-400">Equity curve (R)</div>
                  <Equity points={st.equity} />
                </div>
                <div className="grid gap-3 text-xs sm:grid-cols-2 lg:col-span-2">
                  <Buckets title="By session" rows={st.bySession} />
                  <Buckets title="By grade" rows={st.byGrade} />
                  <Buckets title="By direction" rows={st.byDirection} />
                  <Buckets title="By confirmation" rows={st.byConfirm} />
                </div>
              </div>
              <div className="mt-3 text-[11px] text-zinc-400">
                {st.noConfirm} sweeps without confirmation · {st.skipped} skipped by rules · {st.missed} retests missed. Your guide asks for
                50–100 examples before trusting a rule set.{" "}
                {st.trades < 50 ? `This sample has only ${st.trades} trades, so treat these numbers as noise, not proof.` : ""} Stops and targets
                hit in the same candle are counted as losses.
              </div>
            </div>
          </section>
        )}

        {/* settings + risk */}
        <section className="mb-8">
          <h2 className={H2}>Rules & risk</h2>
          <div className={`${CARD} grid gap-3 p-4 text-xs sm:grid-cols-2 lg:grid-cols-4`}>
            <Field label="Entry">
              <select className={SELECT} value={settings.entryMode} onChange={(e) => set("entryMode", e.target.value as Settings["entryMode"])}>
                <option value="retest">Retest of the broken level (limit)</option>
                <option value="market">Market on confirmation</option>
              </select>
            </Field>
            <Field label="Target">
              <select className={SELECT} value={settings.targetMode} onChange={(e) => set("targetMode", e.target.value as Settings["targetMode"])}>
                <option value="liquidity">Nearest liquidity with enough room</option>
                <option value="range">Opposite range boundary</option>
                <option value="rr">Fixed reward:risk</option>
              </select>
            </Field>
            <Field label={`Fixed target (R): ${settings.targetRR}`}>
              <input
                type="range"
                min={1}
                max={5}
                step={0.5}
                value={settings.targetRR}
                disabled={settings.targetMode !== "rr"}
                onChange={(e) => set("targetRR", Number(e.target.value))}
              />
            </Field>
            <Field label={`Minimum RR: ${settings.minRR}`}>
              <input type="range" min={1} max={4} step={0.25} value={settings.minRR} onChange={(e) => set("minRR", Number(e.target.value))} />
            </Field>
            <Field label="Minimum grade">
              <select className={SELECT} value={settings.minGrade} onChange={(e) => set("minGrade", e.target.value as Settings["minGrade"])}>
                <option value="C">C (all valid setups)</option>
                <option value="B">B and better</option>
                <option value="A">A only</option>
              </select>
            </Field>
            <Field label={`Daily loss limit: ${settings.maxDailyLosses}`}>
              <input type="range" min={1} max={5} step={1} value={settings.maxDailyLosses} onChange={(e) => set("maxDailyLosses", Number(e.target.value))} />
            </Field>
            <Field label={`Spread (default ${snap ? fmt(snap.instrument.spread) : "–"})`}>
              <input className={`${SELECT} font-mono`} placeholder="default" value={settings.spread} onChange={(e) => set("spread", e.target.value)} />
            </Field>
            <Field label="Session filter">
              <label className="flex items-center gap-2 py-2">
                <input type="checkbox" checked={settings.sessionFilter} onChange={(e) => set("sessionFilter", e.target.checked)} />
                London / New York only (07:00–12:00 local)
              </label>
            </Field>
            <Field label="Account balance ($)">
              <input
                className={`${SELECT} font-mono`}
                type="number"
                min={0}
                value={settings.balance}
                onChange={(e) => set("balance", Math.max(0, Number(e.target.value) || 0))}
              />
            </Field>
            <Field label={`Risk per trade: ${settings.riskPct}%`}>
              <input type="range" min={0.25} max={1} step={0.25} value={settings.riskPct} onChange={(e) => set("riskPct", Number(e.target.value))} />
            </Field>
            <Field label="Alerts">
              <div className="flex flex-col gap-1 py-1">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={settings.sound} onChange={(e) => set("sound", e.target.checked)} />
                  Sound
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={settings.headsUp} onChange={(e) => set("headsUp", e.target.checked)} />
                  Heads-up: price near the range, sweep, waiting for M5
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={settings.telegram} onChange={(e) => set("telegram", e.target.checked)} />
                  Telegram (TELEGRAM_TOKEN in .env.local)
                </label>
              </div>
            </Field>
            <Field label="Reset">
              <button
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-300 hover:bg-zinc-800"
                onClick={() => setSettings({ ...DEFAULTS, symbolId: settings.symbolId })}
              >
                Restore guide defaults
              </button>
            </Field>
          </div>
        </section>

        {/* journal */}
        <section className="mb-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">Journal</h2>
            <div className="flex items-center gap-2 text-xs">
              {(
                [
                  ["trades", "Trades"],
                  ["planned", "All planned"],
                  ["all", "Every sweep"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => setJournalFilter(k)}
                  className={`rounded-md border px-2 py-1 ${journalFilter === k ? "border-amber-500/60 text-amber-300" : "border-zinc-800 text-zinc-400"}`}
                >
                  {label}
                </button>
              ))}
              <button onClick={exportCsv} className="rounded-md border border-zinc-800 px-2 py-1 text-zinc-400 hover:text-zinc-100">
                Export CSV
              </button>
            </div>
          </div>
          <div className={`${CARD} overflow-x-auto p-4`}>
            <table className="w-full text-xs">
              <thead className="text-left text-zinc-400">
                <tr className="border-b border-zinc-800">
                  <th className="py-2 pr-3 font-normal">Range (M15)</th>
                  <th className="pr-3 font-normal">Side</th>
                  <th className="pr-3 font-normal">Session</th>
                  <th className="pr-3 font-normal">Confirm</th>
                  <th className="pr-3 font-normal">Grade</th>
                  <th className="pr-3 text-right font-normal">Entry</th>
                  <th className="pr-3 text-right font-normal">SL</th>
                  <th className="pr-3 text-right font-normal">TP</th>
                  <th className="pr-3 text-right font-normal">RR</th>
                  <th className="pr-3 font-normal">Status</th>
                  <th className="pr-3 text-right font-normal">Result</th>
                  <th className="font-normal">Note</th>
                </tr>
              </thead>
              <tbody>
                {journal.map((s) => (
                  <tr
                    key={s.id}
                    onClick={() => pick(s.id)}
                    className={`cursor-pointer border-b border-zinc-800/60 hover:bg-zinc-800/60 ${s.id === selectedId ? "bg-amber-500/10" : ""}`}
                  >
                    <td className="whitespace-nowrap py-1.5 pr-3 font-mono tabular-nums">{fmtWhen(s.rangeTime)}</td>
                    <td className={`pr-3 font-bold ${s.direction === "BUY" ? "text-emerald-400" : "text-red-400"}`}>{s.direction}</td>
                    <td className="whitespace-nowrap pr-3">{s.session}</td>
                    <td className="pr-3">{s.confirmTime ? s.confirm : "–"}</td>
                    <td className="pr-3">{s.checks.length ? `${s.grade} · ${s.score}` : "–"}</td>
                    <td className="pr-3 text-right font-mono tabular-nums">{s.entry ? fmt(s.entry) : "–"}</td>
                    <td className="pr-3 text-right font-mono tabular-nums">{s.sl ? fmt(s.sl) : "–"}</td>
                    <td className="pr-3 text-right font-mono tabular-nums">{s.tp ? fmt(s.tp) : "–"}</td>
                    <td className="pr-3 text-right font-mono tabular-nums">{s.rr ? s.rr.toFixed(2) : "–"}</td>
                    <td className={`pr-3 font-bold ${STATUS_STYLE[s.status]}`}>{s.status}</td>
                    <td className={`pr-3 text-right font-mono tabular-nums ${(s.r ?? 0) > 0 ? "text-emerald-400" : (s.r ?? 0) < 0 ? "text-red-400" : ""}`}>
                      {s.r !== undefined ? signedR(s.r) : "–"}
                    </td>
                    <td className="text-zinc-400">{s.reason ?? (s.tpLabel ? `target: ${s.tpLabel}` : "")}</td>
                  </tr>
                ))}
                {journal.length === 0 && (
                  <tr>
                    <td colSpan={12} className="py-4 text-center text-zinc-400">
                      {full ? "Nothing in this view yet." : "Loading…"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* how it works */}
        <section className={`${CARD} mb-8 p-4 text-xs text-zinc-400`}>
          <details>
            <summary className="cursor-pointer text-sm font-semibold uppercase tracking-wide text-zinc-300">How the bot trades (from your CRT guide)</summary>
            <ol className="ml-5 mt-3 flex list-decimal flex-col gap-1.5">
              <li>Takes a completed M15 candle as the range: its wick high is the Range High, its wick low the Range Low. Ranges that are tiny or huge compared with recent candles are ignored as unclear.</li>
              <li>Waits up to {DEFAULT_CRT.maxWait} M15 candles for price to sweep the liquidity above the high or below the low (a sweep of both sides is ignored).</li>
              <li>Requires a reclaim: the sweep candle must close back inside the range. A later M15 close outside the range cancels the setup.</li>
              <li>Drops to M5 and waits for displacement (a strong candle at least 1.5× the average body) plus a break of structure: MSS (close past the last M5 swing before the sweep) or CISD (close past the open of the candles that delivered price into the sweep).</li>
              <li>Plans the trade before entry: limit at the retest of the broken level, stop beyond the sweep extreme plus spread and a small buffer, target at the nearest liquidity (range boundary, M15 swing, previous day high/low) that gives at least your minimum RR.</li>
              <li>Skips: RR too low, stop wider than 2.5× the M15 ATR, outside London / New York (07:00–12:00 local in each city, daylight saving handled), daily loss limit hit, a trade already running, or a range already used.</li>
              <li>Grades each setup out of 10: range quality, liquidity swept (previous day high/low &gt; M15 swing), confirmation type, session, H1 trend agreement, RR.</li>
            </ol>
            <p className="mt-3">
              The bot only alerts; it never places orders. It cannot see the economic calendar, so check high-impact USD news yourself. Risk
              0.25–1% per trade as your guide says.
            </p>
          </details>
        </section>

        <footer className="mt-10 text-center text-xs text-zinc-600">
          {snap ? `${snap.symbol.note} Live price: ${snap.priceSource}. ` : ""}Chart by TradingView. Educational tool — not financial advice.
        </footer>
      </div>
    </main>
  );
}

// ---- trade plan

function PlanCard({ plan, fmt, atr, price }: { plan: CrtPlan; fmt: (v: number) => string; atr: number; price: number }) {
  const swept = plan.sides.length === 1 && plan.sides[0].stage === "WAIT_CONFIRM";
  // sell side (above) first, buy side (below) second, like on a chart
  const sides = [...plan.sides].sort((a, b) => (a.direction === "SELL" ? 0 : 1) - (b.direction === "SELL" ? 0 : 1));
  return (
    <div className={`${CARD} p-4`}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-sm font-semibold">
          {swept ? "Swept range" : "CRT range"}{" "}
          <span className="font-mono tabular-nums text-zinc-300">
            {fmt(plan.rangeLow)} – {fmt(plan.rangeHigh)}
          </span>
          <span className="ml-2 text-xs font-normal text-zinc-500">M15 candle {fmtHm(plan.rangeTime)}</span>
        </div>
        <div className="text-xs text-zinc-400">
          price <span className="font-mono tabular-nums text-zinc-200">{fmt(price)}</span> · valid until {fmtHm(plan.validUntil)}
        </div>
      </div>
      <div className={`grid gap-3 ${sides.length === 2 ? "md:grid-cols-2" : ""}`}>
        {sides.map((s) => (
          <PlanSide key={s.direction} s={s} fmt={fmt} atr={atr} compact={sides.length === 2} />
        ))}
      </div>
    </div>
  );
}

function PlanSide({ s, fmt, atr, compact }: { s: CrtPlanSide; fmt: (v: number) => string; atr: number; compact: boolean }) {
  const buy = s.direction === "BUY";
  const side = buy ? "low" : "high";
  const toneText = buy ? "text-emerald-400" : "text-red-400";
  const toneBorder = buy ? "border-emerald-900/70" : "border-red-900/70";
  const nearAtr = atr > 0 ? s.distance / atr : 0;
  const breakLevels = [s.mss !== null ? `MSS ${fmt(s.mss)}` : null, s.cisd !== null ? `CISD ${fmt(s.cisd)}` : null].filter(Boolean).join(" / ");
  const steps: { text: string; state: "done" | "now" | "todo" }[] = [
    {
      text: `Price sweeps the range ${side} ${fmt(s.trigger)}${s.sweepExtreme !== null ? ` (reached ${fmt(s.sweepExtreme)})` : ""}`,
      state: s.stage === "WAIT_SWEEP" ? "now" : "done",
    },
    {
      text: `M15 candle closes back ${buy ? "above" : "below"} ${fmt(s.trigger)}`,
      state: s.stage === "WAIT_CONFIRM" ? "done" : s.stage === "SWEEPING" ? "now" : "todo",
    },
    {
      text: `Strong M5 candle closes ${buy ? "above" : "below"} ${breakLevels || "the last M5 swing"}`,
      state: s.stage === "WAIT_CONFIRM" ? "now" : "todo",
    },
    { text: `${s.direction} limit on the retest ≈ ${fmt(s.entry)}`, state: "todo" },
  ];
  const head =
    s.stage === "WAIT_SWEEP"
      ? `${s.direction} if price sweeps ${fmt(s.trigger)}`
      : s.stage === "SWEEPING"
        ? `Sweeping the ${side} now → ${s.direction}?`
        : `Swept · ${s.direction} on M5 confirmation`;
  return (
    <div className={`rounded-lg border ${toneBorder} bg-zinc-950/40 p-3`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className={`text-base font-black tracking-wide ${toneText}`}>{head}</span>
        {s.stage === "WAIT_SWEEP" && (
          <span className={`whitespace-nowrap text-xs ${nearAtr <= 0.3 ? "font-bold text-amber-400" : "text-zinc-400"}`}>
            {fmt(s.distance)} away{atr > 0 ? ` · ${nearAtr.toFixed(1)} ATR` : ""}
          </span>
        )}
        {s.stage === "SWEEPING" && <span className="animate-pulse whitespace-nowrap text-xs font-bold text-amber-400">LIVE</span>}
      </div>
      <ol className="mt-2 flex flex-col gap-1 text-xs">
        {steps.map((st, i) => (
          <li key={i} className="flex gap-2">
            <span className={st.state === "done" ? "text-emerald-400" : st.state === "now" ? "animate-pulse text-amber-400" : "text-zinc-600"}>
              {st.state === "done" ? "✓" : st.state === "now" ? "●" : "○"}
            </span>
            <span className={st.state === "todo" ? "text-zinc-400" : "text-zinc-200"}>{st.text}</span>
          </li>
        ))}
      </ol>
      <div className={`mt-3 grid gap-1.5 text-center ${compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"}`}>
        <Level label={s.estimated ? "Entry ≈" : "Entry"} value={fmt(s.entry)} />
        <Level label={s.estimated ? "Stop ≈" : "Stop"} value={fmt(s.sl)} tone="down" />
        <Level label={s.estimated ? "Target ≈" : "Target"} value={fmt(s.tp)} tone="up" />
        <Level label="RR" value={s.rr > 0 ? s.rr.toFixed(2) : "–"} />
      </div>
      <div className="mt-1.5 text-[11px] text-zinc-500">Target: {s.tpLabel}</div>
      {s.warning && <div className="mt-1.5 text-[11px] text-amber-400">⚠ {s.warning}</div>}
    </div>
  );
}

// ---- small pieces

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: "up" | "down" }) {
  return (
    <div className={`${CARD} p-3`}>
      <p className="text-xs text-zinc-400">{label}</p>
      <p className={`mt-0.5 truncate font-semibold tabular-nums ${tone === "up" ? "text-emerald-400" : tone === "down" ? "text-red-400" : ""}`}>{value}</p>
    </div>
  );
}

function Level({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="rounded-lg border border-zinc-800 px-2 py-1.5">
      <div className="text-[10px] tracking-wider text-zinc-400">{label.toUpperCase()}</div>
      <div className={`truncate font-mono text-sm font-bold tabular-nums ${tone === "up" ? "text-emerald-400" : tone === "down" ? "text-red-400" : ""}`}>{value}</div>
    </div>
  );
}

function Kpi({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="rounded-lg border border-zinc-800 px-3 py-2">
      <div className="text-[10px] tracking-wider text-zinc-400">{label.toUpperCase()}</div>
      <div className={`font-mono text-lg font-bold tabular-nums ${tone === "up" ? "text-emerald-400" : tone === "down" ? "text-red-400" : ""}`}>{value}</div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-zinc-400">{label}</span>
      {children}
    </label>
  );
}

function Buckets({ title, rows }: { title: string; rows: CrtBucket[] }) {
  return (
    <div>
      <div className="mb-1 text-zinc-400">{title}</div>
      <table className="w-full">
        <tbody>
          {rows.map((b) => (
            <tr key={b.label} className="border-b border-zinc-800/60">
              <td className="py-1">{b.label}</td>
              <td className="text-right font-mono tabular-nums text-zinc-400">{b.trades}</td>
              <td className="text-right font-mono tabular-nums">{b.trades ? pct(b.winRate) : "–"}</td>
              <td className={`text-right font-mono tabular-nums ${b.totalR > 0 ? "text-emerald-400" : b.totalR < 0 ? "text-red-400" : "text-zinc-400"}`}>
                {b.trades ? signedR(b.totalR) : "–"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Equity({ points }: { points: { time: number; r: number }[] }) {
  const W = 320;
  const H = 110;
  if (points.length < 2) return <div className="flex h-[110px] items-center text-xs text-zinc-400">Not enough closed trades yet.</div>;
  const rs = [0, ...points.map((p) => p.r)];
  const lo = Math.min(...rs);
  const hi = Math.max(...rs);
  const span = hi - lo || 1;
  const x = (i: number) => (i / (rs.length - 1)) * (W - 4) + 2;
  const y = (r: number) => H - 6 - ((r - lo) / span) * (H - 12);
  const path = rs.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(r).toFixed(1)}`).join(" ");
  const last = rs[rs.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-[110px] w-full">
      <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="#27272a" strokeDasharray="3 3" />
      <path d={path} fill="none" stroke={last >= 0 ? "#34d399" : "#f87171"} strokeWidth={1.8} />
    </svg>
  );
}
