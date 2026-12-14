import type { Metadata } from "next";
import { CrtLoader } from "../components/crt-loader";

export const metadata: Metadata = {
  title: "CRT Bot — Gold & Forex | Signals Bot",
  description:
    "Candle Range Theory bot: M15 range, liquidity sweep and reclaim, M5 MSS/CISD confirmation, with chart, journal and backtest.",
};

export default function CrtPage() {
  return <CrtLoader />;
}
