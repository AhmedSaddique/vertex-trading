"use client";

import dynamic from "next/dynamic";

// The CRT dashboard reads localStorage and the live clock, so it renders on the client only.
const CrtDashboard = dynamic(() => import("./crt-dashboard"), {
  ssr: false,
  loading: () => (
    <main className="min-h-screen bg-zinc-950 px-4 py-24 text-center text-sm text-zinc-500">Loading CRT bot…</main>
  ),
});

export function CrtLoader() {
  return <CrtDashboard />;
}
