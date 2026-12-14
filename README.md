# Signals Bot (Next.js 16) — SMC + ICT + CRT + Candlestick/Chart Patterns

Gold (XAU/USD), BTC/USDT aur ETH/USDT ko monitor karta hai. Har timeframe ka
apna bias upar wale timeframe se aata hai (market structure + CRT), aur entry
timeframe par confluence setup banta hai — liquidity sweeps, order blocks, FVG,
BOS/CHoCH, engulfing/pin bar/star, double top/bottom, ICT premium/discount +
OTE. Jab score threshold cross kare aur kam az kam **2 trigger events** hon to
signal banta hai: entry, stop loss, TP1, TP2.

Chaar cheezein milti hain:
- **Live dashboard** — har pair ka bias, score, reasons aur signal
- **Multi-timeframe trade table** — 1m, 5m, 15m, 1h, 4h ka alag alag trade + ek
  "flow" verdict ke market kis taraf ja raha hai
- **Auto-drawn chart** — bot khud lines lagata hai (liquidity, BOS/CHoCH, order
  blocks, FVG, trendlines) aur aage ka projected flow path draw karta hai
- **Screenshot analysis** — apna chart ka screenshot upload karein, AI usko
  SMC/ICT/CRT ke hisab se parh kar up/down bata deta hai (Gemini free ya Claude)
- **Telegram alerts** — server har 15m candle close par khud scan kar ke bhejta hai

Market data FREE hai, koi key nahi chahiye: Binance public API (crypto), Yahoo
Finance (gold OHLC), TradingView scanner (live spot price). Screenshot analysis
ke liye ek vision API key chahiye — Google Gemini ki free key kaafi hai
(card nahi chahiye), ya Anthropic Claude (paid).

---

## ⚠️ Gold price ka masla — kyun 4478 aa raha tha jab chart 4429 dikha raha tha

Yahoo par XAU/USD **spot** ka koi kaam karne wala symbol nahi hai. Pehle bot
`GC=F` parh raha tha — woh COMEX gold **futures** hai, jo cost-of-carry ki wajah
se spot se taqreeban **$40–60 upar** trade karta hai. Is liye bot 4478.5 bolta
tha jab OANDA:XAUUSD chart 4429.7 dikha raha tha. Math theek tha, feed ghalat.

Ab `lib/data.ts` yeh karta hai:

1. OHLC candles ab bhi `GC=F` se aati hain (history achi hai, 24h sessions saaf hain)
2. Har fetch par **live spot** OANDA:XAUUSD se liya jata hai (wohi feed jo chart
   widget dikhata hai), fallback `api.gold-api.com`
3. `basis = spot − futures` nikal kar **har candle** ko us se shift kiya jata hai

Nateeja: bot ke levels wohi hain jo aapke chart par hain (verify kiya gaya —
last candle close aur live spot ka farq 0.00 tha).

Agar spot feed kabhi down ho jaye to aakhri kaam karne wala basis (6 ghante tak)
use hota hai — futures ki raw price kabhi wapas nahi dikhayi jati, aur
`priceSource` mein saaf likha aata hai ke feed down hai.

> Note: basis aahista badalta hai, is liye bohat purani candles par ~$2–5 ka
> farq reh sakta hai. Jo levels abhi trade ho rahe hain woh exact hain.

---

## 1) Chalana (local ya VPS)

Node.js 20+ chahiye.

```bash
npm install
```

```bash
cp .env.example .env.local
```

```bash
npm run dev
```

Production (24/7 ke liye):

```bash
npm run build && npm run start
```

Server start hote hi background scanner chal parta hai — har 15m candle
close ke ~20 second baad sab pairs scan hote hain aur naya signal Telegram
par jata hai (cooldown: same pair+direction 2 ghante mein sirf ek dafa).

24/7 ke liye VPS par `pm2` use karein:

```bash
npm install -g pm2 && pm2 start npm --name signals-bot -- start && pm2 save
```

## 2) Telegram setup (5 minute)

1. Telegram mein **@BotFather** → `/newbot` → naam rakhein → **token** milega.
2. Apne naye bot ko Telegram par kholein aur **Start** dabain (zaroori hai).
3. Browser mein `https://api.telegram.org/bot<TOKEN>/getUpdates` kholein —
   `"chat":{"id": 123456789}` mein se apna **chat_id** lein.
4. `.env.local` mein daalein:
   ```
   TELEGRAM_TOKEN=1234567:ABC-xyz...
   TELEGRAM_CHAT_ID=123456789
   ```
5. Server restart karein — "bot started" ka message Telegram par aayega.

Token khaali ho to signals server console par print hote hain.

## 3) Screenshot analysis on karna

Do providers support hain. **Key na ho to uploader grey rehta hai — baqi poori
app (MTF table, auto-chart, Telegram alerts) bilkul normal chalti hai.**

### Option A — Google Gemini (FREE, card ki zaroorat nahi) ← recommended

1. https://aistudio.google.com/apikey kholein → Google account se sign in →
   **Create API key**. Card nahi maanga jata.
2. `.env.local` mein daalein:
   ```
   GEMINI_API_KEY=AIza...
   ```
3. Server restart karein.

Free tier par rate limits hain (per-minute aur per-day). Limit lagne par
`429` ka saaf message aata hai — thori dair baad phir chal jata hai.

### Option B — Anthropic Claude (paid)

1. Key: https://console.anthropic.com/settings/keys
2. `.env.local` mein `ANTHROPIC_API_KEY=sk-ant-...`

> ⚠️ **claude.ai ka Pro/Max subscription API mein kaam nahi karta.** Woh chat
> app ke liye hai; API ki billing bilkul alag hai aur credits alag se khareedne
> parte hain. Taqreeban $0.08–0.10 per analysis (Opus 5), yani $5 mein ~50-60.

Dono keys mojood hon to **Gemini** chalta hai (free). Anthropic zabardasti
chalana ho to `VISION_PROVIDER=anthropic` set kar dein.

### Kaam kaise karta hai

`/gold`, `/btc` ya `/eth` par "Upload a chart" section — image drop karein,
file pick karein, ya screenshot lene ke baad seedha **Ctrl+V** dabain. Model
chart parh kar structure, SMC, ICT, CRT, candle patterns, key levels aur ek
trade plan (entry/SL/TP/invalidation) return karta hai, saath mein confidence
0–10 aur caveats.

Dono providers ek hi prompt aur ek hi JSON schema use karte hain
([lib/vision/prompt.ts](lib/vision/prompt.ts)), is liye output ka shape same
rehta hai. Jawab normalise bhi hota hai — koi provider schema thora sa miss
kare to UI crash nahi hota, defaults bhar jate hain.

**Quality ka farq:** chart parhna mushkil vision task hai (price axis ke chhote
numbers, wicks, structure). Claude aam taur par mushkil/cluttered charts par
behtar hai; Gemini Flash saaf charts par kaafi acha kaam kar leta hai. Free se
shuru karein, zaroorat pare to switch kar lein.

Upload manual rakha gaya hai (auto nahi) taake rate limit aur cost control
mein rahe.

## 4) Multi-timeframe ladder

`lib/config.ts` mein `TF_LADDER` yeh define karta hai ke kaun sa entry timeframe
kis bias timeframe se gate hoga:

| Entry | Bias | Min score | Flow weight |
|-------|------|-----------|-------------|
| 1m    | 15m  | 6.5       | 0.5         |
| 5m    | 1h   | 7.0       | 1.0         |
| 15m   | 4h   | 7.5       | 1.5         |
| 1h    | 4h   | 7.5       | 2.0         |
| 4h    | 1d   | 7.5       | 2.5         |

Chhote timeframes ka weight kam hai kyunke woh bar bar flip hote hain. "Strong
flow" tabhi bolta hai jab weighted agreement 75%+ ho **aur** 1h/4h dono agree
karein — sirf 1m/5m ke agree karne se strong call nahi banti.

Har row ka entry live price par re-quote hota hai (stale candle close par nahi),
stop structural jagah par rehta hai, aur R:R usi hisab se dobara nikala jata hai.
Agar price stop se aage nikal chuka ho to setup dead maan kar hata diya jata hai.

## 5) Vercel par deploy karna ho to

Vercel serverless hai — hamesha chalne wala loop nahi rakh sakta. Is liye:

1. `.env` variables Vercel dashboard mein set karein, aur `ENABLE_SCANNER=false`.
2. `vercel.json` mein cron add karein jo har 15 min `/api/scan` ko hit kare:
   ```json
   { "crons": [{ "path": "/api/scan", "schedule": "*/15 * * * *" }] }
   ```
   (Vercel ke free Hobby plan par cron sirf din mein 1 dafa chal sakta hai —
   har-15-min cron ke liye paid plan ya koi free external cron
   jaise cron-job.org use karein jo `https://aapki-site.vercel.app/api/scan`
   ko call kare.)

Asaan tareeqa: VPS/apna PC + `npm run start` — built-in scanner sab sambhal leta hai.

## 6) Settings

`lib/config.ts` mein pairs add/remove karein (koi bhi Binance symbol ya Yahoo
symbol jaise `SI=F` silver, `EURUSD=X`). Agar naya symbol futures hai to uska
`spotSymbol` bhi dein warna wohi premium wala masla dobara aayega.
`.env.local` mein `MIN_SCORE` kam karein (6.5) to zyada signals, barhayein (8.5)
to sirf strongest.

## 7) Tests

```bash
npm run test:logic
```

53 checks: engulfing/pin bar, FVG zones, CRT (bull+bear), structure/bias,
liquidity sweep, multi-timeframe flow read (aligned / conflicting / mixed /
errored timeframes), chart drawings (levels sorted + finite, boxes valid,
trendlines ka touch count, projection ka direction), aur ~900 synthetic-market
windows par no-crash + selectivity + SL/TP levels ki sanity, aur vision layer ka
reply-parsing (fenced/prose-wrapped JSON), result normalising aur Gemini schema
conversion.

## 8) CRT Bot (`/crt`) — Gold & Forex

Dashboard par **🎯 CRT Bot** button. Yeh "CRT M15 Gold Trading Guide" wala bot hai
(M15 range + M5 confirmation), har step guide ke mutabiq:

1. Complete M15 candle = range (wick high / wick low). Bohat chhoti ya bohat bari
   range (M15 ATR ke 0.5× se kam ya 3× se zyada) skip.
2. Agle 3 M15 candles mein ek side ka sweep, aur wohi M15 candle wapas range ke andar
   close (reclaim). Baad mein M15 close bahar ho gaya to setup cancel.
3. M5 par displacement (body ≥ 1.5× average) + MSS (sweep se pehle wale M5 swing ke
   paar close) ya CISD (sweep tak le jaane wali candles ke open ke paar close).
4. Entry broken level ke retest par (limit, 30 min valid) ya market; SL sweep extreme
   ke paar + spread + 0.05 ATR; TP qareeb tareen liquidity jo minimum RR de (range ki
   doosri side, M15 swing, previous day high/low).
5. Skip: RR kam, SL 2.5 ATR se bara, London/New York (local 07:00–12:00) se bahar,
   daily loss limit, pehle se trade chal raha ho.
6. Score /10 → grade A/B/C. Chart, checklist, lot size, backtest, journal (CSV),
   sound + Telegram alerts (`POST /api/crt/notify`).

**Next trade plan:** price range tak pohanchne se pehle hi page batata hai: "range high
X sweep ho kar M15 wapas andar close ho to SELL, range low Y sweep ho to BUY", har side
ka approx entry / SL / TP / RR, price kitna door hai (ATR mein), aur kaunsa step baqi hai
(sweep → M15 reclaim → M5 MSS/CISD → retest entry). Heads-up alert jab price range ke
qareeb aaye, sweep kare, ya M5 confirmation ka intezar ho. Page Gold/BTC/ETH wale layout
mein hai, upar TradingView chart (M5/M15), neeche bot ka apna chart levels ke sath.
Har 15 second halka update (`/api/crt?view=live`, candles ke baghair); poore candles
sirf naya M5 candle close hone par dobara aate hain.

**Data:** Gold ke liye `.env.local` mein `TWELVEDATA_API_KEY` ho to real-time
XAU/USD (free plan kaafi hai, ~300 credits/din). Key na ho to GC=F futures (Yahoo par
~10 minute delay) spot par anchor karke — setups late aayenge. Forex Yahoo se
real-time, key nahi chahiye. Bot sirf alert deta hai, order khud nahi lagata, aur
news calendar nahi dekhta — high-impact USD news khud check karein.

## API endpoints

| Route | Kya deta hai |
|-------|--------------|
| `GET /api/crt?symbol=XAUUSD` | CRT bot: M5/M15 candles, setups, live state, trade plan, backtest (`&view=live`: bina candles) |
| `POST /api/crt/notify` | CRT alert Telegram par (ya console) |
| `GET /api/signals` | sab pairs ka scan (dashboard) |
| `GET /api/scan` | scan + Telegram alerts (cron-friendly) |
| `GET /api/market/[asset]` | live snapshot + TradingView ratings |
| `GET /api/mtf/[asset]` | 1m/5m/15m/1h/4h trades + flow verdict |
| `GET /api/chart/[asset]?tf=15m` | candles + bot ki drawn lines/boxes/trendlines |
| `GET /api/vision` | konsa vision provider active hai |
| `POST /api/vision` | screenshot upload → SMC/ICT/CRT analysis |

## Structure

```
app/page.tsx                  — live dashboard (60s auto-refresh)
app/components/market-page.tsx— per-market page (gold/btc/eth)
app/components/mtf-panel.tsx  — 1m→4h trade table + flow verdict
app/components/auto-chart.tsx — SVG chart jispar bot khud lines lagata hai
app/components/chart-upload.tsx— screenshot uploader + AI result
app/api/mtf/[asset]/route.ts  — multi-timeframe scan
app/api/chart/[asset]/route.ts— chart plan (candles + drawings)
app/api/vision/route.ts       — screenshot analysis
instrumentation.ts            — built-in 15m background scanner
lib/config.ts                 — pairs, TF ladder, thresholds
lib/data.ts                   — Binance + Yahoo fetchers + SPOT ANCHORING
lib/mtf.ts                    — per-timeframe scan + flow read
lib/levels.ts                 — chart drawings + flow projection
lib/vision/prompt.ts          — SMC/ICT/CRT prompt + JSON schema + normaliser
lib/vision/gemini.ts          — Google Gemini adapter (free tier)
lib/vision/anthropic.ts       — Anthropic Claude adapter
lib/vision/index.ts           — provider selection
lib/structure.ts              — swings, BOS/CHoCH, bias, ATR
lib/smc.ts                    — order blocks, FVG, liquidity, premium/discount, OTE
lib/crt.ts                    — Candle Range Theory (4H, scanner ke liye)
lib/crt-bot.ts                — CRT bot engine: M15 range, sweep+reclaim, M5 MSS/CISD, backtest
lib/crt-feed.ts               — CRT ke M5 candles (Twelve Data gold / Yahoo forex)
app/crt/page.tsx              — CRT bot page
app/components/crt-dashboard.tsx — bot status, checklist, backtest, journal, settings
app/components/crt-chart.tsx  — SVG chart: range box, sweep, MSS/CISD, position box
app/components/tradingview-chart.tsx — TradingView widget (market pages + CRT)
lib/candles.ts                — candlestick patterns
lib/patterns.ts               — double top/bottom
lib/signals.ts                — confluence engine + entry/SL/TP
lib/telegram.ts               — Telegram sender
lib/scanner.ts                — scan-all + cooldown
scripts/test-logic.ts         — logic tests
```

⚠️ **Zaroori:** yeh educational tool hai — SMC/ICT concepts ki mechanical
definitions use karta hai aur koi bot profit guarantee nahi karta. Projected
flow path bhi structure ka reading hai, prediction nahi. Screenshot analysis ek
AI ka opinion hai, uske levels khud verify karein. Pehle demo par test karein,
har trade par account ka 1–2% se zyada risk na karein.
