// POST /api/crt/notify { text } — forwards a CRT bot alert to Telegram (or the server
// console when TELEGRAM_TOKEN / TELEGRAM_CHAT_ID are not set).
import { sendText } from "@/lib/telegram";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const { text } = (await request.json().catch(() => ({}))) as { text?: string };
  if (!text || typeof text !== "string") return Response.json({ sent: false, reason: "empty" }, { status: 400 });
  const sent = await sendText(text.slice(0, 1500));
  return Response.json({ sent });
}
