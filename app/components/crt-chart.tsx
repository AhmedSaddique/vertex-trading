"use client";

import { memo, PointerEvent as ReactPointerEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Ohlc as Candle } from "@/lib/crt-bot";
import { crtSession, CrtSetup, CrtWatch } from "@/lib/crt-bot";

const M5 = 300_000;
const M15 = 900_000;
const H = 480;
const PAD_T = 22;
const PAD_B = 26;
const PAD_L = 6;
const AXIS_R = 82;

const GREEN = "#22ff88";
const RED = "#ff2d55";
const CYAN = "#2dd4ff";
const AMBER = "#ffb020";
const VIOLET = "#b38cff";
const MUTED = "#7d8b9c";
const LINE = "#1b2532";

type Tf = "M5" | "M15";

export interface CrtChartProps {
  m5: Candle[];
  m15: Candle[];
  formingM5: Candle | null;
  formingM15: Candle | null;
  setups: CrtSetup[];
  watch: CrtWatch[];
  /** setup selected in the journal: the chart scrolls to it and draws it in full */
  focus: CrtSetup | null;
  /** setup the bot is acting on now (pending order / open trade) */
  live: CrtSetup | null;
  digits: number;
  lastPrice: number;
  showSkipped: boolean;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const two = (n: number) => String(n).padStart(2, "0");
const hhmm = (t: number) => {
  const d = new Date(t);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};
const dayLabel = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const TRADED = new Set(["WIN", "LOSS", "TIMEOUT", "OPEN", "PENDING"]);

function niceStep(range: number, target: number) {
  const raw = range / target;
  if (!(raw > 0)) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
}

function firstAtOrAfter(data: Candle[], t: number) {
  let lo = 0;
  let hi = data.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (data[m].time < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function CrtChart(p: CrtChartProps) {
  const [tf, setTf] = useState<Tf>("M5");
  const [count, setCount] = useState(144);
  const [offset, setOffset] = useState(0);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [width, setWidth] = useState(960);
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; off: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const clipId = useId().replace(/:/g, "");

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => setWidth(Math.max(320, Math.floor(entries[0].contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const tfMs = tf === "M5" ? M5 : M15;
  const { data, hasForming } = useMemo(() => {
    const closed = tf === "M5" ? p.m5 : p.m15;
    const forming = tf === "M5" ? p.formingM5 : p.formingM15;
    const add = forming && (!closed.length || forming.time > closed[closed.length - 1].time);
    return { data: add ? [...closed, forming] : closed, hasForming: Boolean(add) };
  }, [tf, p.m5, p.m15, p.formingM5, p.formingM15]);

  const total = data.length;
  const n = Math.max(1, Math.min(count, total));
  const maxOff = Math.max(0, total - n);

  // state adjusted while rendering when the selection changes, as React recommends:
  // a newly selected setup opens on M5 (the confirmation timeframe) if M5 history covers it, else M15...
  const focusId = p.focus?.id ?? "";
  const [seenId, setSeenId] = useState("");
  if (focusId !== seenId) {
    setSeenId(focusId);
    if (p.focus) {
      const want: Tf = p.m5.length && p.focus.rangeTime >= p.m5[0].time ? "M5" : "M15";
      if (want !== tf) setTf(want);
    }
  }
  // ...and the chart zooms and scrolls to it (again whenever the timeframe is switched)
  const focusKey = p.focus ? `${p.focus.id}:${tf}:${total > 0}` : "";
  const [seenFocus, setSeenFocus] = useState("");
  if (focusKey !== seenFocus) {
    setSeenFocus(focusKey);
    if (p.focus && total) {
      const zoom = tf === "M15" ? 56 : 96;
      const zn = Math.max(1, Math.min(zoom, total));
      const idx = firstAtOrAfter(data, p.focus.rangeTime);
      setCount(zoom);
      if (idx < total) setOffset(clamp(total - (idx - Math.round(zn * 0.25)) - zn, 0, Math.max(0, total - zn)));
    }
  }

  const off = Math.min(offset, maxOff);
  const end = total - off;
  const start = Math.max(0, end - n);
  const future = off === 0 ? Math.max(4, Math.round(n * 0.12)) : 0;
  const slots = Math.max(1, end - start + future);
  const plotW = width - AXIS_R - PAD_L;
  const plotR = PAD_L + plotW;
  const plotB = H - PAD_B;
  const slotW = plotW / slots;
  const lastTime = total ? data[total - 1].time : 0;

  /** x of a timestamp: left edge of its candle plus the fraction elapsed (extrapolated past the data) */
  const xt = (t: number) => {
    if (!total) return PAD_L;
    let lo = 0;
    let hi = total - 1;
    let i = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (data[m].time <= t) {
        i = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    const f = i < 0 ? (t - data[0].time) / tfMs : (t - data[i].time) / tfMs;
    const pos = i < 0 ? f : i + (i < total - 1 ? Math.min(1, f) : f);
    return PAD_L + (pos - start) * slotW;
  };
  const xi = (i: number) => PAD_L + (i - start + 0.5) * slotW;

  const viewT0 = total ? data[start].time : 0;
  const viewT1 = total ? data[end - 1].time + tfMs * (future + 1) : 0;
  const spanEnd = (s: CrtSetup) =>
    s.exitTime ??
    (s.status === "OPEN" || s.status === "PENDING"
      ? Math.max(lastTime + 4 * tfMs, s.expiresTime ?? 0)
      : (s.expiresTime ?? s.readyTime));
  const inView = (s: CrtSetup) => s.rangeTime <= viewT1 && spanEnd(s) >= viewT0;

  const shown = p.setups.filter(
    (s) => inView(s) && (TRADED.has(s.status) || s.id === p.focus?.id || (p.showSkipped && s.entry > 0)),
  );
  const detailed = [p.focus, p.live].filter((s): s is CrtSetup => Boolean(s && inView(s)));

  // ---- y scale
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = start; i < end; i++) {
    lo = Math.min(lo, data[i].low);
    hi = Math.max(hi, data[i].high);
  }
  for (const s of detailed) {
    if (s.entry > 0) {
      lo = Math.min(lo, s.sl, s.tp);
      hi = Math.max(hi, s.sl, s.tp);
    }
  }
  for (const w of p.watch) {
    lo = Math.min(lo, w.rangeLow, w.sweepExtreme ?? Infinity);
    hi = Math.max(hi, w.rangeHigh, w.sweepExtreme ?? -Infinity);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  const pad = (hi - lo) * 0.07 || Math.abs(hi) * 0.001 || 1;
  lo -= pad;
  hi += pad;
  const y = (v: number) => PAD_T + ((hi - v) / (hi - lo)) * (plotB - PAD_T);
  const yInv = (py: number) => hi - ((py - PAD_T) / (plotB - PAD_T)) * (hi - lo);
  const fmt = (v: number) => v.toFixed(p.digits);

  const step = niceStep(hi - lo, 7);
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);

  // ---- time labels, day separators, session shading
  const labelEvery = [15, 30, 60, 120, 180, 240, 360, 720, 1440]
    .map((m) => m * 60_000)
    .find((ms) => (ms / tfMs) * slotW >= 64) ?? 1440 * 60_000;
  const timeLabels: { x: number; text: string }[] = [];
  const daySeps: { x: number; text: string }[] = [];
  const sessions: { x1: number; x2: number; name: string }[] = [];
  for (let i = start; i < end; i++) {
    const t = data[i].time;
    const tzOff = new Date(t).getTimezoneOffset() * 60_000;
    if ((t - tzOff) % labelEvery === 0) timeLabels.push({ x: xi(i), text: hhmm(t) });
    if (i > start && new Date(t).getDate() !== new Date(data[i - 1].time).getDate())
      daySeps.push({ x: xi(i) - slotW / 2, text: dayLabel(t) });
    const name = crtSession(t);
    const last = sessions[sessions.length - 1];
    if (name !== "Off-session") {
      if (last && last.name === name && Math.abs(last.x2 - (xi(i) - slotW / 2)) < 1) last.x2 = xi(i) + slotW / 2;
      else sessions.push({ x1: xi(i) - slotW / 2, x2: xi(i) + slotW / 2, name });
    }
  }

  // ---- interaction
  const local = (e: ReactPointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    drag.current = { x: local(e).x, off };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const pt = local(e);
    if (drag.current) setOffset(clamp(drag.current.off + Math.round((pt.x - drag.current.x) / slotW), 0, maxOff));
    else setHover(pt);
  };
  const onUp = () => {
    drag.current = null;
    setDragging(false);
  };
  const hoverIdx = hover ? start + Math.floor((hover.x - PAD_L) / slotW) : -1;
  const hc = hoverIdx >= start && hoverIdx < end ? data[hoverIdx] : null;
  const readout = hc ?? (total ? data[total - 1] : null);

  // ---- overlays
  const setupOverlay = (s: CrtSetup) => {
    const full = detailed.some((d) => d.id === s.id);
    const traded = TRADED.has(s.status);
    const buy = s.direction === "BUY";
    const xr1 = xt(s.rangeTime);
    const xr2 = xt(s.rangeTime + M15);
    const xEnd = Math.max(xt(s.sweepTime + M15), xt(spanEnd(s)));
    const yH = y(s.rangeHigh);
    const yL = y(s.rangeLow);
    const xs = xt(s.sweepExtremeTime) + (tf === "M5" ? slotW / 2 : 0);
    const ys = y(s.sweepExtreme);
    const tri = buy ? `${xs},${ys + 3} ${xs - 5},${ys + 12} ${xs + 5},${ys + 12}` : `${xs},${ys - 3} ${xs - 5},${ys - 12} ${xs + 5},${ys - 12}`;
    const pending = s.status === "PENDING";
    const boxOpacity = traded ? (pending ? 0.1 : 0.2) : 0.07;
    const xa = xt(s.fillTime ?? s.readyTime);
    const xb = Math.max(xa + 8, xt(spanEnd(s)));
    const won = (s.r ?? 0) > 0;
    return (
      <g key={s.id} opacity={full || traded ? 1 : 0.55}>
        {/* CRT range candle + its high / low carried forward */}
        <rect
          x={xr1}
          y={yH}
          width={Math.max(1, xr2 - xr1)}
          height={Math.max(1, yL - yH)}
          fill={CYAN}
          fillOpacity={full ? 0.14 : 0.07}
          stroke={CYAN}
          strokeOpacity={0.7}
        />
        <line x1={xr2} x2={xEnd} y1={yH} y2={yH} stroke={CYAN} strokeOpacity={0.55} strokeDasharray="5 4" />
        <line x1={xr2} x2={xEnd} y1={yL} y2={yL} stroke={CYAN} strokeOpacity={0.55} strokeDasharray="5 4" />
        {full && (
          <>
            <text x={xr1 - 4} y={yH + 3} fill={CYAN} fontSize={10} textAnchor="end" className="font-mono">
              CRT H {fmt(s.rangeHigh)}
            </text>
            <text x={xr1 - 4} y={yL + 3} fill={CYAN} fontSize={10} textAnchor="end" className="font-mono">
              CRT L {fmt(s.rangeLow)}
            </text>
          </>
        )}
        {/* liquidity sweep */}
        <polygon points={tri} fill={AMBER} />
        {full && (
          <text x={xs + 7} y={buy ? ys + 12 : ys - 5} fill={AMBER} fontSize={10}>
            sweep {fmt(s.sweepExtreme)}
          </text>
        )}
        {/* MSS / CISD levels and the confirmation candle */}
        {full && s.confirmTime > 0 && (
          <>
            {s.mssLevel !== null && (
              <>
                <line
                  x1={xt(s.sweepExtremeTime - 6 * M5)}
                  x2={xt(s.confirmTime + M5)}
                  y1={y(s.mssLevel)}
                  y2={y(s.mssLevel)}
                  stroke={AMBER}
                  strokeWidth={1.4}
                  strokeDasharray="2 3"
                />
                <text x={xt(s.sweepExtremeTime - 6 * M5)} y={y(s.mssLevel) - 3} fill={AMBER} fontSize={9.5}>
                  MSS
                </text>
              </>
            )}
            {s.cisdLevel !== null && (
              <>
                <line
                  x1={xt(s.sweepExtremeTime - 3 * M5)}
                  x2={xt(s.confirmTime + M5)}
                  y1={y(s.cisdLevel)}
                  y2={y(s.cisdLevel)}
                  stroke={VIOLET}
                  strokeWidth={1.4}
                  strokeDasharray="2 3"
                />
                <text x={xt(s.sweepExtremeTime - 3 * M5)} y={y(s.cisdLevel) + 11} fill={VIOLET} fontSize={9.5}>
                  CISD
                </text>
              </>
            )}
          </>
        )}
        {/* position: reward (green) and risk (red) zones from the entry */}
        {s.entry > 0 && (traded || full) && (
          <>
            <rect
              x={xa}
              y={Math.min(y(s.entry), y(s.tp))}
              width={xb - xa}
              height={Math.abs(y(s.tp) - y(s.entry))}
              fill={GREEN}
              fillOpacity={boxOpacity}
              stroke={traded ? "none" : GREEN}
              strokeOpacity={0.4}
              strokeDasharray="3 3"
            />
            <rect
              x={xa}
              y={Math.min(y(s.entry), y(s.sl))}
              width={xb - xa}
              height={Math.abs(y(s.sl) - y(s.entry))}
              fill={RED}
              fillOpacity={boxOpacity}
              stroke={traded ? "none" : RED}
              strokeOpacity={0.4}
              strokeDasharray="3 3"
            />
            <line x1={xa} x2={xb} y1={y(s.entry)} y2={y(s.entry)} stroke="#e6edf3" strokeWidth={1.2} strokeDasharray={pending ? "4 3" : undefined} />
            {s.fillTime !== undefined && (
              <polygon
                points={
                  buy
                    ? `${xa},${y(s.entry) - 1} ${xa - 6},${y(s.entry) + 9} ${xa + 6},${y(s.entry) + 9}`
                    : `${xa},${y(s.entry) + 1} ${xa - 6},${y(s.entry) - 9} ${xa + 6},${y(s.entry) - 9}`
                }
                fill={buy ? GREEN : RED}
              />
            )}
            {full && (
              <>
                <text x={xa + 4} y={buy ? y(s.tp) + 12 : y(s.tp) - 4} fill={GREEN} fontSize={10} className="font-mono">
                  TP {fmt(s.tp)} · {s.rr.toFixed(2)}R · {s.tpLabel}
                </text>
                <text x={xa + 4} y={buy ? y(s.sl) - 4 : y(s.sl) + 12} fill={RED} fontSize={10} className="font-mono">
                  SL {fmt(s.sl)}
                </text>
                <text x={xa + 4} y={buy ? y(s.entry) - 4 : y(s.entry) + 12} fill="#e6edf3" fontSize={10} className="font-mono">
                  {pending ? "LIMIT " : ""}
                  {s.direction} {fmt(s.entry)}
                </text>
              </>
            )}
          </>
        )}
        {s.exitTime !== undefined && s.exitPrice !== undefined && (
          <>
            <circle cx={xt(s.exitTime) - 2} cy={y(s.exitPrice)} r={4.5} fill={won ? GREEN : s.status === "TIMEOUT" ? AMBER : RED} stroke="#04060a" />
            {(full || slotW > 5) && (
              <text
                x={xt(s.exitTime) + 5}
                y={y(s.exitPrice) + 3}
                fill={won ? GREEN : s.status === "TIMEOUT" ? AMBER : RED}
                fontSize={10}
                fontWeight={700}
                className="font-mono"
              >
                {s.r !== undefined ? `${s.r > 0 ? "+" : ""}${s.r.toFixed(2)}R` : ""}
              </text>
            )}
          </>
        )}
      </g>
    );
  };

  const watchOverlay = (w: CrtWatch, k: number) => {
    const xr1 = xt(w.rangeTime);
    const xr2 = xt(w.rangeTime + M15);
    const yH = y(w.rangeHigh);
    const yL = y(w.rangeLow);
    const buy = w.direction === "BUY";
    return (
      <g key={`w${k}`}>
        <rect x={xr1} y={yH} width={Math.max(1, xr2 - xr1)} height={Math.max(1, yL - yH)} fill={AMBER} fillOpacity={0.12} stroke={AMBER} />
        <line x1={xr2} x2={plotR} y1={yH} y2={yH} stroke={AMBER} strokeDasharray="6 4" />
        <line x1={xr2} x2={plotR} y1={yL} y2={yL} stroke={AMBER} strokeDasharray="6 4" />
        <text x={xr1 + 2} y={yH - 4} fill={AMBER} fontSize={10} className="font-mono">
          {w.stage === "SWEPT" ? `SWEPT → ${w.direction}?` : "CRT RANGE"}
        </text>
        {w.sweepTime !== undefined && w.sweepExtreme !== undefined && (
          <polygon
            points={(() => {
              const xs = xt(w.sweepTime + M15 / 2);
              const ys = y(w.sweepExtreme);
              return buy
                ? `${xs},${ys + 3} ${xs - 5},${ys + 12} ${xs + 5},${ys + 12}`
                : `${xs},${ys - 3} ${xs - 5},${ys - 12} ${xs + 5},${ys - 12}`;
            })()}
            fill={AMBER}
          />
        )}
      </g>
    );
  };

  const axisTag = (v: number, color: string, text: string, key: string) =>
    v >= lo && v <= hi ? (
      <g key={key}>
        <rect x={plotR + 2} y={y(v) - 8} width={AXIS_R - 4} height={16} rx={3} fill={color} />
        <text x={plotR + 6} y={y(v) + 4} fill="#04060a" fontSize={10.5} fontWeight={700} className="font-mono">
          {text}
        </text>
      </g>
    ) : null;

  const lastC = total ? data[total - 1] : null;
  const priceColor = lastC && lastC.close >= lastC.open ? GREEN : RED;
  const focusOutside = p.focus && total > 0 && p.focus.rangeTime < data[0].time;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="flex rounded-lg border border-zinc-800 overflow-hidden">
          {(["M5", "M15"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTf(t)}
              className={`px-3 py-1.5 font-bold ${tf === t ? "bg-sky-500/15 text-sky-400" : "text-zinc-400 hover:text-zinc-100"}`}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="flex rounded-lg border border-zinc-800 overflow-hidden">
          <button className="px-3 py-1.5 text-zinc-400 hover:text-zinc-100" onClick={() => setCount((c) => clamp(Math.round(c * 1.4), 30, 600))} title="Zoom out">
            −
          </button>
          <button className="px-3 py-1.5 text-zinc-400 hover:text-zinc-100" onClick={() => setCount((c) => clamp(Math.round(c / 1.4), 30, 600))} title="Zoom in">
            +
          </button>
        </div>
        <button
          className={`rounded-lg border border-zinc-800 px-3 py-1.5 ${off ? "text-sky-400" : "text-zinc-400"} hover:text-zinc-100`}
          onClick={() => setOffset(0)}
        >
          Latest ›
        </button>
        {readout && (
          <span className="font-mono tabular-nums text-zinc-400 ml-auto">
            {dayLabel(readout.time)} {hhmm(readout.time)} · O <span className="text-zinc-100">{fmt(readout.open)}</span> H{" "}
            <span className="text-zinc-100">{fmt(readout.high)}</span> L <span className="text-zinc-100">{fmt(readout.low)}</span> C{" "}
            <span className={readout.close >= readout.open ? "text-emerald-400" : "text-red-400"}>{fmt(readout.close)}</span>
          </span>
        )}
      </div>
      {focusOutside && (
        <div className="text-xs text-amber-400">
          This setup is older than the {tf} history loaded here{tf === "M5" ? ". Switch to M15 to see it." : "."}
        </div>
      )}
      <div ref={wrap} className="w-full select-none">
        {total === 0 ? (
          <div className="h-[480px] flex items-center justify-center text-zinc-400 text-sm">No candles yet</div>
        ) : (
          <svg
            width={width}
            height={H}
            className="block touch-none cursor-crosshair"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerLeave={() => setHover(null)}
          >
            <defs>
              <clipPath id={clipId}>
                <rect x={PAD_L} y={0} width={plotW} height={plotB} />
              </clipPath>
            </defs>
            {/* grid */}
            {ticks.map((v) => (
              <line key={`g${v}`} x1={PAD_L} x2={plotR} y1={y(v)} y2={y(v)} stroke={LINE} strokeOpacity={0.7} />
            ))}
            <g clipPath={`url(#${clipId})`}>
              {sessions.map((s, k) => (
                <g key={`s${k}`}>
                  <rect
                    x={s.x1}
                    y={PAD_T - 14}
                    width={s.x2 - s.x1}
                    height={plotB - PAD_T + 14}
                    fill={s.name === "London" ? CYAN : AMBER}
                    fillOpacity={0.035}
                  />
                  <text x={s.x1 + 3} y={PAD_T - 4} fill={s.name === "London" ? CYAN : AMBER} fillOpacity={0.7} fontSize={9} letterSpacing={1}>
                    {s.name === "London" ? "LONDON" : "NEW YORK"}
                  </text>
                </g>
              ))}
              {daySeps.map((d) => (
                <line key={`d${d.x}`} x1={d.x} x2={d.x} y1={PAD_T - 14} y2={plotB} stroke={MUTED} strokeOpacity={0.35} strokeDasharray="2 4" />
              ))}
              {/* candles */}
              {data.slice(start, end).map((c, k) => {
                const i = start + k;
                const x = xi(i);
                const up = c.close >= c.open;
                const col = up ? GREEN : RED;
                const bw = Math.max(1, slotW * 0.68);
                const y1 = y(Math.max(c.open, c.close));
                const y2 = y(Math.min(c.open, c.close));
                const forming = hasForming && i === total - 1;
                return (
                  <g key={c.time} opacity={forming ? 0.6 : 1}>
                    <line x1={x} x2={x} y1={y(c.high)} y2={y(c.low)} stroke={col} strokeOpacity={0.85} />
                    <rect x={x - bw / 2} y={y1} width={bw} height={Math.max(1, y2 - y1)} fill={col} fillOpacity={up ? 0.85 : 0.9} />
                  </g>
                );
              })}
              {shown.map(setupOverlay)}
              {p.watch.map(watchOverlay)}
              {/* last price */}
              {lastC && (
                <line x1={PAD_L} x2={plotR} y1={y(p.lastPrice || lastC.close)} y2={y(p.lastPrice || lastC.close)} stroke={priceColor} strokeOpacity={0.6} strokeDasharray="2 3" />
              )}
              {/* crosshair */}
              {hover && !dragging && hover.y > PAD_T && hover.y < plotB && hover.x < plotR && (
                <>
                  <line x1={hover.x} x2={hover.x} y1={PAD_T - 14} y2={plotB} stroke={MUTED} strokeOpacity={0.5} strokeDasharray="3 3" />
                  <line x1={PAD_L} x2={plotR} y1={hover.y} y2={hover.y} stroke={MUTED} strokeOpacity={0.5} strokeDasharray="3 3" />
                </>
              )}
            </g>
            {/* price axis */}
            <line x1={plotR} x2={plotR} y1={0} y2={plotB} stroke={LINE} />
            {ticks.map((v) => (
              <text key={`t${v}`} x={plotR + 6} y={y(v) + 3.5} fill={MUTED} fontSize={10.5} className="font-mono">
                {fmt(v)}
              </text>
            ))}
            {detailed.flatMap((s) =>
              s.entry > 0
                ? [
                    axisTag(s.tp, GREEN, `TP ${fmt(s.tp)}`, `tp${s.id}`),
                    axisTag(s.sl, RED, `SL ${fmt(s.sl)}`, `sl${s.id}`),
                    axisTag(s.entry, "#e6edf3", fmt(s.entry), `en${s.id}`),
                  ]
                : [],
            )}
            {lastC && axisTag(p.lastPrice || lastC.close, priceColor, fmt(p.lastPrice || lastC.close), "last")}
            {hover && hover.y > PAD_T && hover.y < plotB && axisTag(yInv(hover.y), MUTED, fmt(yInv(hover.y)), "hover")}
            {/* time axis */}
            <line x1={PAD_L} x2={plotR} y1={plotB} y2={plotB} stroke={LINE} />
            {timeLabels.map((l) => (
              <text key={`x${l.x}`} x={l.x} y={plotB + 16} fill={MUTED} fontSize={10} textAnchor="middle" className="font-mono">
                {l.text}
              </text>
            ))}
            {daySeps.map((d) => (
              <text key={`dl${d.x}`} x={d.x + 3} y={plotB - 4} fill={MUTED} fontSize={9.5}>
                {d.text}
              </text>
            ))}
          </svg>
        )}
      </div>
      <input
        type="range"
        min={0}
        max={maxOff}
        value={maxOff - off}
        onChange={(e) => setOffset(maxOff - Number(e.target.value))}
        className="w-full"
        aria-label="Scroll chart history"
      />
    </div>
  );
}

// the dashboard re-renders on every poll: only redraw when the chart inputs change
export default memo(CrtChart);
