"use client";

import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Ohlc as Candle } from "@/lib/crt-bot";
import {
  CrtBucket,
  CrtConfig,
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
import Link from "next/link";

/** Instrument as listed by /api/crt */
interface SymbolInfo {
  id: string;
  label: string;
  note: string;
}

interface CrtResponse {
  symbol: SymbolInfo;
  symbols: SymbolInfo[];
  serverTime: number;
  config: CrtConfig;
  instrument: Instrument;
  spread: number;
  /** where the live price comes from (gold: OANDA:XAUUSD spot) */
  priceSource: string;
  m5: Candle[];
  m15: Candle[];
  formingM5: Candle | null;
  formingM15: Candle | null;
  setups: CrtSetup[];
  live: CrtSetup | null;
  watch: CrtWatch[];
  /** profitFactor arrives as null when there were no losing trades (JSON has no Infinity) */
  stats: Omit<CrtStats, "profitFactor"> & { profitFactor: number | null };
  sessionNow: SessionName;
  lossesToday: number;
  atr15: number;
  lastPrice: number;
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
  showSkipped: boolean;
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
  showSkipped: false,
};
const STORE = "crt:settings:v1";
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

export default function CrtDashboard() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setSettings((s) => ({ ...s, [k]: v }));
  useEffect(() => {
    window.localStorage.setItem(STORE, JSON.stringify(settings));
  }, [settings]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const [data, setData] = useState<CrtResponse | null>(null);
  const [symbols, setSymbols] = useState<SymbolInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [journalFilter, setJournalFilter] = useState<"trades" | "planned" | "all">("trades");
  const [manual, setManual] = useState<Record<string, boolean>>({});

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

  // ---- polling
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loop = async () => {
      const wait = 30_000; // M5 strategy: data changes at most once per 5-minute candle
      try {
        const res = await fetch(`/api/crt?${query}`, { cache: "no-store" });
        const j = (await res.json()) as Partial<CrtResponse> & { error?: string };
        if (cancelled) return;
        if (j.symbols) setSymbols(j.symbols);
        if (!res.ok || j.error) {
          setError(j.error ?? `HTTP ${res.status}`);
          setData(null);
        } else {
          setError(null);
          setData(j as CrtResponse);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Network error");
      }
      if (!cancelled) timer = setTimeout(loop, wait);
    };
    loop();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [query]);

  // ---- sound + Telegram, once per setup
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
    (up: boolean) => {
      if (!settings.sound || !audioCtx.current) return;
      const ctx = audioCtx.current;
      [0, 0.2, 0.4].forEach((t, i) => {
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
  const alerted = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!data) return;
    const fmt = (v: number) => v.toFixed(data.instrument.digits);
    for (const s of data.setups) {
      if (!TRADED.has(s.status) && s.status !== "MISSED") continue;
      const recent = data.serverTime - s.readyTime < 10 * 60_000;
      const key = `${data.symbol.id}:${s.id}`;
      let text: string | null = null;
      if ((s.status === "PENDING" || s.status === "OPEN") && recent && !alerted.current.has(key)) {
        alerted.current.add(key);
        text =
          `${s.direction === "BUY" ? "🟢" : "🔴"} CRT ${data.symbol.label}: ${s.direction} ${s.status === "PENDING" ? "LIMIT " : ""}${fmt(s.entry)}\n` +
          `🛑 SL ${fmt(s.sl)} · 🎯 TP ${fmt(s.tp)} (${s.tpLabel}) · RR ${s.rr.toFixed(2)}\n` +
          `Grade ${s.grade} ${s.score}/10 · ${s.confirm} · ${s.session}\n⚠️ Not financial advice.`;
      } else if (s.exitTime && data.serverTime - s.exitTime < 10 * 60_000 && alerted.current.has(key) && !alerted.current.has(`${key}:x`)) {
        alerted.current.add(`${key}:x`);
        text = `CRT ${data.symbol.label}: ${s.direction} closed ${s.status} ${signedR(s.r ?? 0)}`;
      }
      if (text) {
        beep(s.direction === "BUY");
        if (settings.telegram) {
          fetch("/api/crt/notify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text }),
          }).catch(() => undefined);
        }
      }
    }
  }, [data, beep, settings.telegram]);

  // ---- derived
  const symbol = symbols.find((s) => s.id === settings.symbolId) ?? data?.symbol;
  const digits = data?.instrument.digits ?? 2;
  const fmt = (v: number) => v.toFixed(digits);
  const setups = useMemo(() => data?.setups ?? [], [data]);
  const focus = setups.find((s) => s.id === selectedId) ?? null;
  const live = data?.live ?? null;
  const lastTrade = [...setups].reverse().find((s) => s.status === "WIN" || s.status === "LOSS" || s.status === "TIMEOUT");
  const checkSetup = focus ?? live ?? lastTrade ?? null;
  const swept = data?.watch.find((w) => w.stage === "SWEPT");
  const ranged = data?.watch.find((w) => w.stage === "RANGE");
  const limitHit = data ? data.lossesToday >= settings.maxDailyLosses : false;
  const closed = !marketOpen(now);
  const nextM15 = (Math.floor(now / M15) + 1) * M15 - now;

  const size = (s: CrtSetup | null) =>
    s && data && s.entry > 0 ? positionSize(data.instrument, s.entry, s.sl, settings.balance, settings.riskPct) : null;

  const journal = useMemo(() => {
    const rows = setups.filter((s) =>
      journalFilter === "trades" ? TRADED.has(s.status) : journalFilter === "planned" ? s.entry > 0 : true,
    );
    return rows.slice().reverse().slice(0, 300);
  }, [setups, journalFilter]);

  const exportCsv = () => {
    if (!data) return;
    const head = ["range_time", "direction", "session", "confirm", "grade", "score", "entry", "sl", "tp", "target", "rr", "status", "result_r", "fill_time", "exit_time", "reason"];
    const iso = (t?: number) => (t ? new Date(t).toISOString() : "");
    const lines = setups.map((s) =>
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
    a.download = `crt-journal-${data.symbol.id}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---- bot state card
  const botCard = () => {
    if (error && !data) {
      return (
        <div className="text-sm text-amber-400">
          {error}
          <div className="text-zinc-400 mt-2">The free Yahoo feed sometimes blips; the bot retries every 30 seconds.</div>
        </div>
      );
    }
    if (!data) return <div className="text-sm text-zinc-400">Loading candles…</div>;
    if (live) {
      const buy = live.direction === "BUY";
      const sz = size(live);
      const pending = live.status === "PENDING";
      return (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className={`text-xs tracking-widest font-bold ${pending ? "text-sky-400" : "text-amber-400"}`}>
              {pending ? "SETUP READY · PLACE LIMIT ORDER" : "IN TRADE"}
            </span>
            <span className="text-xs text-zinc-400">
              Grade <b className="text-zinc-100">{live.grade}</b> · {live.score}/10
            </span>
          </div>
          <div className={`text-4xl font-black tracking-wider ${buy ? "text-emerald-400" : "text-red-400"}`}>
            {live.direction}
            {pending && <span className="text-lg ml-2 text-zinc-400 font-bold">LIMIT</span>}
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <Level label="Entry" value={fmt(live.entry)} />
            <Level label="Stop loss" value={fmt(live.sl)} tone="down" />
            <Level label="Take profit" value={fmt(live.tp)} tone="up" />
          </div>
          <div className="text-xs text-zinc-400 flex flex-wrap gap-x-4 gap-y-1">
            <span>
              RR <b className="text-zinc-100">{live.rr.toFixed(2)}</b>
            </span>
            <span>Target: {live.tpLabel}</span>
            <span>{live.confirm}</span>
            <span>{live.session}</span>
          </div>
          {pending ? (
            <div className="text-xs text-sky-400">
              Order valid for {mmss((live.expiresTime ?? now) - now)}. If price does not come back to {fmt(live.entry)} by then, the setup is
              skipped (no chasing).
            </div>
          ) : (
            <div className="text-sm">
              Live:{" "}
              <b className={(live.r ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}>{signedR(live.r ?? 0)}</b>
              <span className="text-zinc-400"> · price {fmt(data.lastPrice)}</span>
            </div>
          )}
          <div className="text-xs border-t border-zinc-800 pt-2 text-zinc-400">
            {sz ? (
              <>
                Size for {settings.riskPct}% of ${settings.balance.toLocaleString()}:{" "}
                <b className="text-zinc-100 font-mono tabular-nums">{sz.lots.toFixed(2)} lots</b> (risk ${sz.riskUsd.toFixed(2)})
              </>
            ) : (
              "Lot size: n/a for this cross (needs a USD conversion rate)."
            )}
          </div>
        </div>
      );
    }
    const stage = limitHit
      ? { title: "STOPPED FOR TODAY", tone: "text-red-400", text: `Daily loss limit reached (${data.lossesToday}/${settings.maxDailyLosses}). The plan says stop trading until tomorrow.` }
      : swept
        ? { title: "SWEPT · WAITING FOR M5 CONFIRMATION", tone: "text-amber-400", text: swept.detail }
        : ranged
          ? { title: "RANGE MARKED · WATCHING", tone: "text-sky-400", text: `CRT range ${fmt(ranged.rangeLow)} – ${fmt(ranged.rangeHigh)} (M15 ${fmtWhen(ranged.rangeTime)}). ${ranged.detail}` }
          : { title: "SCANNING", tone: "text-zinc-400", text: "No clean M15 range to watch right now. Waiting for the next completed M15 candle." };
    return (
      <div className="flex flex-col gap-3">
        <span className={`text-xs tracking-widest font-bold ${stage.tone}`}>{stage.title}</span>
        <div className="text-3xl font-black tracking-wider text-zinc-400">NO TRADE</div>
        <div className="text-sm">{stage.text}</div>
        {settings.sessionFilter && data.sessionNow === "Off-session" && (
          <div className="text-xs text-amber-400">Outside the London / New York window: new setups will be skipped until the next session.</div>
        )}
        <div className="text-xs text-zinc-400">Next M15 close in {mmss(nextM15)}</div>
      </div>
    );
  };

  const st = data?.stats;

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 px-4 py-8 sm:px-8 [&_input[type=range]]:accent-emerald-500">
    <div className="mx-auto max-w-6xl flex flex-col gap-5">
      <Link href="/" className="text-sm text-zinc-400 transition hover:text-zinc-200 -mb-3">
        ← Dashboard
      </Link>
      {/* header */}
      <header className="flex flex-wrap items-center gap-3 justify-between">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-gradient-to-br from-amber-400 to-sky-400 flex items-center justify-center font-black text-black">C</div>
          <div>
            <div className="font-black tracking-widest text-lg leading-none">CRT BOT · GOLD & FOREX</div>
            <div className="text-[11px] text-zinc-400 tracking-wider">M15 RANGE · LIQUIDITY SWEEP + RECLAIM · M5 MSS / CISD</div>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <select
            className="bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm"
            value={settings.symbolId}
            onChange={(e) => {
              set("symbolId", e.target.value);
              setData(null);
              setSelectedId(null);
            }}
          >
            {(symbols.length ? symbols : [{ id: "XAUUSD", label: "Gold (XAU/USD)", note: "" }]).map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <span
            className={`h-2.5 w-2.5 rounded-full ${error ? "bg-red-500" : data ? "bg-emerald-400" : "bg-amber-400"}`}
            title={error ?? (data ? "connected" : "connecting")}
          />
          <span className="font-mono tabular-nums text-sm text-zinc-400">{fmtClock(now)}</span>
          {data && (
            <span
              className={`text-xs rounded-md px-2 py-1 border ${data.sessionNow === "Off-session" ? "border-zinc-800 text-zinc-400" : "border-amber-500/50 text-amber-400"}`}
            >
              {data.sessionNow === "Off-session" ? "Off-session" : `${data.sessionNow} session`}
            </span>
          )}
          {!audioReady && (
            <button onClick={enableAudio} className="text-xs border border-zinc-800 rounded-lg px-2 py-1.5 hover:bg-zinc-800/60">
              Enable sound
            </button>
          )}
        </div>
      </header>

      {data && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-3 text-xs text-zinc-400">
          <b className="text-amber-400">Data.</b> {data.symbol.note} Live price: {data.priceSource}.
        </div>
      )}
      {closed && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-3 text-xs text-amber-400">Gold and forex are closed for the weekend. The bot resumes when the market opens (Sunday about 22:00 UTC).</div>
      )}

      {/* chart + bot */}
      <div className="grid gap-5 lg:grid-cols-3">
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 lg:col-span-2 min-w-0">
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs tracking-widest text-zinc-400">
              CHART · {data?.symbol.label ?? symbol?.label ?? ""}
              {focus && (
                <>
                  {" "}
                  · showing {focus.direction} {fmtWhen(focus.rangeTime)}{" "}
                  <button className="text-sky-400 ml-1" onClick={() => setSelectedId(null)}>
                    clear
                  </button>
                </>
              )}
            </div>
            <label className="text-xs text-zinc-400 flex items-center gap-1.5">
              <input type="checkbox" checked={settings.showSkipped} onChange={(e) => set("showSkipped", e.target.checked)} />
              show skipped setups
            </label>
          </div>
          {data ? (
            <CrtChart
              m5={data.m5}
              m15={data.m15}
              formingM5={data.formingM5}
              formingM15={data.formingM15}
              setups={data.setups}
              watch={data.watch}
              focus={focus}
              live={live}
              digits={digits}
              lastPrice={data.lastPrice}
              showSkipped={settings.showSkipped}
            />
          ) : (
            <div className="h-[520px] flex items-center justify-center text-zinc-400 text-sm">{error ?? "Loading chart…"}</div>
          )}
          <div className="mt-2 text-[11px] text-zinc-400 flex flex-wrap gap-x-4 gap-y-1">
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
        </section>

        <div className="flex flex-col gap-5 min-w-0">
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <div className="text-xs tracking-widest text-zinc-400 mb-3">BOT</div>
            {botCard()}
          </section>

          <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <div className="text-xs tracking-widest text-zinc-400 mb-1">CHECKLIST</div>
            {checkSetup ? (
              <>
                <div className="text-[11px] text-zinc-400 mb-2">
                  {checkSetup === focus ? "Selected" : checkSetup === live ? "Live" : "Last"} setup: {checkSetup.direction} · range{" "}
                  {fmtWhen(checkSetup.rangeTime)} · grade {checkSetup.grade} ({checkSetup.score}/10)
                </div>
                <ul className="flex flex-col gap-1.5 text-xs">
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
              <div className="text-xs text-zinc-400">No setup yet.</div>
            )}
            <div className="border-t border-zinc-800 mt-3 pt-2 text-xs flex flex-col gap-1.5">
              <div className="text-zinc-400">Your checks (the bot cannot see these):</div>
              {[
                ["news", "No high-impact USD news in the next 30 min"],
                ["spread", "Broker spread is normal"],
                ["journal", "Trade written in the journal"],
              ].map(([k, label]) => (
                <label key={k} className="flex gap-2 items-center">
                  <input type="checkbox" checked={Boolean(manual[k])} onChange={(e) => setManual((m) => ({ ...m, [k]: e.target.checked }))} />
                  {label}
                </label>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* stats */}
      {st && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="text-xs tracking-widest text-zinc-400">
              BACKTEST · LAST {st.days.toFixed(0)} DAYS OF M5 · WALK-FORWARD, SPREAD INCLUDED
            </div>
            <div className="text-[11px] text-zinc-400">
              {st.noConfirm} sweeps without confirmation · {st.skipped} skipped by rules · {st.missed} retests missed
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            <Kpi label="Trades" value={String(st.trades)} />
            <Kpi label="Win rate" value={st.trades ? pct(st.winRate) : "–"} />
            <Kpi label="Avg R" value={st.trades ? signedR(st.avgR) : "–"} tone={st.avgR > 0 ? "up" : st.avgR < 0 ? "down" : undefined} />
            <Kpi label="Total R" value={st.trades ? signedR(st.totalR) : "–"} tone={st.totalR > 0 ? "up" : st.totalR < 0 ? "down" : undefined} />
            <Kpi label="Profit factor" value={st.trades ? (st.profitFactor === null ? "∞" : st.profitFactor.toFixed(2)) : "–"} />
            <Kpi label="Max losing streak" value={String(st.maxLosingStreak)} />
            <Kpi label="Max drawdown" value={`${st.maxDrawdownR.toFixed(1)}R`} />
          </div>
          <div className="grid gap-4 lg:grid-cols-3 mt-4">
            <div className="lg:col-span-1">
              <div className="text-[11px] text-zinc-400 mb-1">Equity curve (R)</div>
              <Equity points={st.equity} />
            </div>
            <div className="lg:col-span-2 grid sm:grid-cols-2 gap-3 text-xs">
              <Buckets title="By session" rows={st.bySession} />
              <Buckets title="By grade" rows={st.byGrade} />
              <Buckets title="By direction" rows={st.byDirection} />
              <Buckets title="By confirmation" rows={st.byConfirm} />
            </div>
          </div>
          <div className="text-[11px] text-zinc-400 mt-3">
            Your guide asks for 50–100 examples before trusting a rule set. {st.trades < 50 ? `This sample has only ${st.trades} trades, so treat these numbers as noise, not proof.` : ""}{" "}
            Stops and targets hit in the same candle are counted as losses.
          </div>
        </section>
      )}

      {/* settings + risk */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="text-xs tracking-widest text-zinc-400 mb-3">RULES & RISK</div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <Field label="Entry">
            <select className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-100 disabled:opacity-40" value={settings.entryMode} onChange={(e) => set("entryMode", e.target.value as Settings["entryMode"])}>
              <option value="retest">Retest of the broken level (limit)</option>
              <option value="market">Market on confirmation</option>
            </select>
          </Field>
          <Field label="Target">
            <select className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-100 disabled:opacity-40" value={settings.targetMode} onChange={(e) => set("targetMode", e.target.value as Settings["targetMode"])}>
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
            <select className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-100 disabled:opacity-40" value={settings.minGrade} onChange={(e) => set("minGrade", e.target.value as Settings["minGrade"])}>
              <option value="C">C (all valid setups)</option>
              <option value="B">B and better</option>
              <option value="A">A only</option>
            </select>
          </Field>
          <Field label={`Daily loss limit: ${settings.maxDailyLosses}`}>
            <input
              type="range"
              min={1}
              max={5}
              step={1}
              value={settings.maxDailyLosses}
              onChange={(e) => set("maxDailyLosses", Number(e.target.value))}
            />
          </Field>
          <Field label={`Spread (default ${data ? fmt(data.instrument.spread) : "–"})`}>
            <input className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-100 disabled:opacity-40 font-mono" placeholder="default" value={settings.spread} onChange={(e) => set("spread", e.target.value)} />
          </Field>
          <Field label="Session filter">
            <label className="flex items-center gap-2 py-2">
              <input type="checkbox" checked={settings.sessionFilter} onChange={(e) => set("sessionFilter", e.target.checked)} />
              London / New York only (07:00–12:00 local)
            </label>
          </Field>
          <Field label="Account balance ($)">
            <input
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-100 disabled:opacity-40 font-mono"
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
                <input type="checkbox" checked={settings.telegram} onChange={(e) => set("telegram", e.target.checked)} />
                Telegram (TELEGRAM_TOKEN in .env.local)
              </label>
            </div>
          </Field>
          <Field label="Reset">
            <button className="border border-zinc-800 rounded-lg px-3 py-2 hover:bg-zinc-800/60" onClick={() => setSettings({ ...DEFAULTS, symbolId: settings.symbolId })}>
              Restore guide defaults
            </button>
          </Field>
        </div>
      </section>

      {/* journal */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="text-xs tracking-widest text-zinc-400">JOURNAL</div>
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
                className={`rounded-md px-2 py-1 border ${journalFilter === k ? "border-sky-500/60 text-sky-400" : "border-zinc-800 text-zinc-400"}`}
              >
                {label}
              </button>
            ))}
            <button onClick={exportCsv} className="rounded-md px-2 py-1 border border-zinc-800 text-zinc-400 hover:text-zinc-100">
              Export CSV
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-zinc-400 text-left">
              <tr className="border-b border-zinc-800">
                <th className="py-2 pr-3 font-normal">Range (M15)</th>
                <th className="pr-3 font-normal">Side</th>
                <th className="pr-3 font-normal">Session</th>
                <th className="pr-3 font-normal">Confirm</th>
                <th className="pr-3 font-normal">Grade</th>
                <th className="pr-3 font-normal text-right">Entry</th>
                <th className="pr-3 font-normal text-right">SL</th>
                <th className="pr-3 font-normal text-right">TP</th>
                <th className="pr-3 font-normal text-right">RR</th>
                <th className="pr-3 font-normal">Status</th>
                <th className="pr-3 font-normal text-right">Result</th>
                <th className="font-normal">Note</th>
              </tr>
            </thead>
            <tbody>
              {journal.map((s) => (
                <tr
                  key={s.id}
                  onClick={() => setSelectedId(s.id === selectedId ? null : s.id)}
                  className={`border-b border-zinc-800/60 cursor-pointer hover:bg-zinc-800/60 ${s.id === selectedId ? "bg-sky-500/10" : ""}`}
                >
                  <td className="py-1.5 pr-3 font-mono tabular-nums whitespace-nowrap">{fmtWhen(s.rangeTime)}</td>
                  <td className={`pr-3 font-bold ${s.direction === "BUY" ? "text-emerald-400" : "text-red-400"}`}>{s.direction}</td>
                  <td className="pr-3 whitespace-nowrap">{s.session}</td>
                  <td className="pr-3">{s.confirmTime ? s.confirm : "–"}</td>
                  <td className="pr-3">{s.checks.length ? `${s.grade} · ${s.score}` : "–"}</td>
                  <td className="pr-3 font-mono tabular-nums text-right">{s.entry ? fmt(s.entry) : "–"}</td>
                  <td className="pr-3 font-mono tabular-nums text-right">{s.sl ? fmt(s.sl) : "–"}</td>
                  <td className="pr-3 font-mono tabular-nums text-right">{s.tp ? fmt(s.tp) : "–"}</td>
                  <td className="pr-3 font-mono tabular-nums text-right">{s.rr ? s.rr.toFixed(2) : "–"}</td>
                  <td className={`pr-3 font-bold ${STATUS_STYLE[s.status]}`}>{s.status}</td>
                  <td className={`pr-3 font-mono tabular-nums text-right ${(s.r ?? 0) > 0 ? "text-emerald-400" : (s.r ?? 0) < 0 ? "text-red-400" : ""}`}>
                    {s.r !== undefined ? signedR(s.r) : "–"}
                  </td>
                  <td className="text-zinc-400">{s.reason ?? (s.tpLabel ? `target: ${s.tpLabel}` : "")}</td>
                </tr>
              ))}
              {journal.length === 0 && (
                <tr>
                  <td colSpan={12} className="py-4 text-center text-zinc-400">
                    {data ? "Nothing in this view yet." : "Loading…"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* how it works */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 text-xs text-zinc-400">
        <details>
          <summary className="cursor-pointer text-zinc-100 tracking-widest">HOW THE BOT TRADES (FROM YOUR CRT GUIDE)</summary>
          <ol className="list-decimal ml-5 mt-3 flex flex-col gap-1.5">
            <li>Takes a completed M15 candle as the range: its wick high is the Range High, its wick low the Range Low. Ranges that are tiny or huge compared with recent candles are ignored as unclear.</li>
            <li>Waits up to {DEFAULT_CRT.maxWait} M15 candles for price to sweep the liquidity above the high or below the low (a sweep of both sides is ignored).</li>
            <li>Requires a reclaim: the sweep candle must close back inside the range. A later M15 close outside the range cancels the setup.</li>
            <li>Drops to M5 and waits for displacement (a strong candle at least 1.5× the average body) plus a break of structure: MSS (close past the last M5 swing before the sweep) or CISD (close past the open of the candles that delivered price into the sweep).</li>
            <li>Plans the trade before entry: limit at the retest of the broken level, stop beyond the sweep extreme plus spread and a small buffer, target at the nearest liquidity (range boundary, M15 swing, previous day high/low) that gives at least your minimum RR.</li>
            <li>Skips: RR too low, stop wider than 2.5× the M15 ATR, outside London / New York (07:00–12:00 local in each city, daylight saving handled), daily loss limit hit, a trade already running, or a range already used.</li>
            <li>Grades each setup out of 10: range quality, liquidity swept (previous day high/low &gt; M15 swing), confirmation type, session, H1 trend agreement, RR.</li>
          </ol>
          <p className="mt-3">
            The bot only alerts; it never places orders. It cannot see the economic calendar, so check high-impact USD news yourself. Educational
            tool, not financial advice; no strategy wins every trade. Risk 0.25–1% per trade as your guide says.
          </p>
        </details>
      </section>
    </div>
    </main>
  );
}

function Level({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="rounded-lg border border-zinc-800 px-2 py-2">
      <div className="text-[10px] text-zinc-400 tracking-wider">{label.toUpperCase()}</div>
      <div className={`font-mono tabular-nums font-bold ${tone === "up" ? "text-emerald-400" : tone === "down" ? "text-red-400" : ""}`}>{value}</div>
    </div>
  );
}

function Kpi({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="rounded-lg border border-zinc-800 px-3 py-2">
      <div className="text-[10px] text-zinc-400 tracking-wider">{label.toUpperCase()}</div>
      <div className={`font-mono tabular-nums text-lg font-bold ${tone === "up" ? "text-emerald-400" : tone === "down" ? "text-red-400" : ""}`}>{value}</div>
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
      <div className="text-zinc-400 mb-1">{title}</div>
      <table className="w-full">
        <tbody>
          {rows.map((b) => (
            <tr key={b.label} className="border-b border-zinc-800/60">
              <td className="py-1">{b.label}</td>
              <td className="font-mono tabular-nums text-right text-zinc-400">{b.trades}</td>
              <td className="font-mono tabular-nums text-right">{b.trades ? pct(b.winRate) : "–"}</td>
              <td className={`font-mono tabular-nums text-right ${b.totalR > 0 ? "text-emerald-400" : b.totalR < 0 ? "text-red-400" : "text-zinc-400"}`}>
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
  if (points.length < 2) return <div className="h-[110px] flex items-center text-zinc-400 text-xs">Not enough closed trades yet.</div>;
  const rs = [0, ...points.map((p) => p.r)];
  const lo = Math.min(...rs);
  const hi = Math.max(...rs);
  const span = hi - lo || 1;
  const x = (i: number) => (i / (rs.length - 1)) * (W - 4) + 2;
  const y = (r: number) => H - 6 - ((r - lo) / span) * (H - 12);
  const path = rs.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(r).toFixed(1)}`).join(" ");
  const last = rs[rs.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[110px]">
      <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="#1b2532" strokeDasharray="3 3" />
      <path d={path} fill="none" stroke={last >= 0 ? "#22ff88" : "#ff2d55"} strokeWidth={1.8} />
    </svg>
  );
}
