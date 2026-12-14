"use client";

import { useEffect, useRef } from "react";

/** TradingView advanced chart widget (free embed). Remount it with a new `key` to reload. */
export function TradingViewChart({
  symbol,
  interval = "15",
  heightClass = "h-[70vh] min-h-[480px]",
}: {
  symbol: string;
  /** TradingView interval: "1", "5", "15", "60", "240", "D" … */
  interval?: string;
  heightClass?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const widget = document.createElement("div");
    widget.className = "tradingview-widget-container__widget";
    widget.style.height = "100%";
    widget.style.width = "100%";
    const script = document.createElement("script");
    script.src = "https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js";
    script.async = true;
    script.innerHTML = JSON.stringify({
      autosize: true,
      symbol,
      interval,
      timezone: "Etc/UTC",
      theme: "dark",
      style: "1", // candles
      locale: "en",
      withdateranges: true,
      allow_symbol_change: true,
      hide_side_toolbar: false,
      details: true,
      support_host: "https://www.tradingview.com",
    });
    container.appendChild(widget);
    container.appendChild(script);
    return () => {
      container.replaceChildren();
    };
  }, [symbol, interval]);

  // Height lives on the outer div: TradingView's injected CSS targets
  // .tradingview-widget-container and would override Tailwind's layered utilities.
  return (
    <div className={`${heightClass} w-full`}>
      <div
        ref={ref}
        className="tradingview-widget-container"
        style={{ height: "100%", width: "100%" }}
      />
    </div>
  );
}
