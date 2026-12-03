// ============================================================================
// ScalpReel — mean-reversion scalper for the make.fun BTC 4h scalp race.
// ============================================================================
// Market: cbBTC against USDC, one 1-minute bar per batch, $1,000 paper start.
// Orders sent on one bar fill at the NEXT bar's open, and a round trip costs
// roughly 6 bps in fees and slippage plus pool impact, so every exit target
// in the constants below is set to clear that cost before it counts as profit.
//
// Idea: on 1-minute bars, short dips below the rolling 20-bar mean tend to
// snap back within a handful of bars. ScalpReel buys a dip of at least
// ENTRY_BPS below the SMA with a fixed fraction of cash, then sells the whole
// position on a rebound of EXIT_BPS over entry, cuts it at STOP_BPS under
// entry, or force-exits after MAX_HOLD bars so capital is never parked.
//
// How it respects the race guardrails:
//  - Trade pace (>= 20 trades on the 4-hour race window): the entry trigger
//    is a shallow 14 bps dip against a short 20-bar mean, which fires often
//    on minute bars; the 25-bar maximum hold and 3-bar cooldown recycle
//    capital quickly instead of waiting for rare deep dislocations.
//  - Drawdown control (must stay <= 25% on the race window): each buy risks
//    only BET_FRAC (40%) of current cash, the 70 bps stop is tight relative
//    to the position size, and the bot never averages down or adds to a
//    losing position — one position at a time, always sold in full.
//  - Minimum size: every buy is at least $100 notional, rounded UP to whole
//    dollars, so conversion into quote units can never slip under the floor.
//  - Determinism: decisions depend only on bar closes and bar counts — no
//    wall clock, no randomness — so the same bars always give the same orders.
// ============================================================================

import { runBars } from "./vendor/makefun-bars.ts";

// ---------------------------------------------------------------------------
// Tunables (edit these without touching the logic below)
// ---------------------------------------------------------------------------
const SMA_LEN = 20; // bars in the rolling mean window
const ENTRY_BPS = 14; // buy when close is at least this far below the SMA
const EXIT_BPS = 12; // take profit when close is this far above entry
const STOP_BPS = 70; // cut the trade when close is this far below entry
const MAX_HOLD = 25; // bars; force-exit a position held this long
const COOLDOWN = 3; // bars to wait after any trade before buying again
const BET_FRAC = 0.4; // fraction of current cash spent per buy
const MIN_NOTIONAL = 100; // dollars; every buy must be at least this large

const SYMBOL = "cbBTC";
const SLIPPAGE_BPS = 30; // max slippage accepted on both sides
const CASH_RESERVE = 5; // dollars of cash always left untouched

// ---------------------------------------------------------------------------
// Mutable strategy state (bar counting only — fully deterministic)
// ---------------------------------------------------------------------------
const closes: number[] = []; // rolling window of the last SMA_LEN closes, in dollars
let barsSeen = 0;
let lastTradeBar = -1_000_000; // barsSeen value at the last order we sent
let entryPrice: number | null = null; // dollars; set when a position first appears
let entryBar = 0; // barsSeen when the current position first appeared
let exitPending = false; // a sell has been sent but the position is still on the books

/** Floating-point dollar price from a bar's scaled BigInt close. */
function closeDollars(bar: any): number {
  const scale = Number(bar?.price_scale ?? bar?.scale ?? 6);
  return Number(bar.c) / 10 ** scale;
}

/** Current cbBTC position from the runner state, or null when flat. */
function currentPosition(state: any): { qty: bigint } | null {
  const pos = state?.positions?.get?.(SYMBOL);
  if (pos && typeof pos.qty === "bigint" && pos.qty > 0n) return pos;
  return null;
}

async function onBatch(state: any, batch: any): Promise<any[]> {
  const orders: any[] = [];

  // Use the last cbBTC bar of the batch as the current bar (normally exactly one).
  const bars: any[] = Array.isArray(batch?.bars) ? batch.bars : [];
  let bar: any = null;
  for (const b of bars) {
    if (b && b.symbol === SYMBOL) bar = b;
  }
  if (!bar) return orders; // nothing for our symbol this minute

  barsSeen += 1;
  const close = closeDollars(bar);
  if (!Number.isFinite(close) || close <= 0) return orders;

  closes.push(close);
  if (closes.length > SMA_LEN) closes.shift();

  const pos = currentPosition(state);
  const holding = pos !== null;

  // A position that appeared since our last look (our buy filled at this bar's
  // open) gets its entry marked at this bar's close — unless an exit is
  // already pending for it, in which case it must not be re-marked.
  if (holding && entryPrice === null && !exitPending) {
    entryPrice = close;
    entryBar = barsSeen;
  }
  if (!holding) {
    entryPrice = null;
    exitPending = false;
  }

  if (holding && pos) {
    // A sell was sent but has not filled yet: keep sending it, in full,
    // rather than starting the exit clock over.
    if (exitPending) {
      orders.push({
        side: "sell",
        symbol: SYMBOL,
        qty: pos.qty,
        max_slippage_bps: SLIPPAGE_BPS,
      });
      lastTradeBar = barsSeen;
      return orders;
    }
    if (entryPrice === null) return orders; // entry was only just marked above

    // ---- Exit logic: profit target, stop loss, or time stop ----
    const takeProfit = close >= entryPrice * (1 + EXIT_BPS / 10_000);
    const stopLoss = close <= entryPrice * (1 - STOP_BPS / 10_000);
    const timeStop = barsSeen - entryBar >= MAX_HOLD;
    if (takeProfit || stopLoss || timeStop) {
      orders.push({
        side: "sell",
        symbol: SYMBOL,
        qty: pos.qty, // always the full position
        max_slippage_bps: SLIPPAGE_BPS,
      });
      lastTradeBar = barsSeen;
      entryPrice = null;
      exitPending = true;
    }
    return orders;
  }

  // ---- Entry logic: flat, cooled down, window full, price dipped ----
  if (!holding) {
    if (closes.length < SMA_LEN) return orders;
    if (barsSeen - lastTradeBar < COOLDOWN) return orders;

    const sma = closes.reduce((a, b) => a + b, 0) / closes.length;
    const dipped = close <= sma * (1 - ENTRY_BPS / 10_000);
    if (!dipped) return orders;

    const cashDollars = Number(state.cash) / 1_000_000;
    if (cashDollars < MIN_NOTIONAL + CASH_RESERVE) return orders;

    let notional = Math.max(MIN_NOTIONAL, Math.floor(cashDollars * BET_FRAC));
    notional = Math.min(notional, cashDollars - CASH_RESERVE);
    if (notional < MIN_NOTIONAL) return orders;
    // Round UP to whole dollars so conversion can never dip below the minimum.
    notional = Math.ceil(notional);

    orders.push({
      side: "buy",
      symbol: SYMBOL,
      notional_quote_units: BigInt(Math.round(notional * 1_000_000)),
      max_slippage_bps: SLIPPAGE_BPS,
    });
    lastTradeBar = barsSeen;
  }

  return orders;
}

await runBars({ onBatch });
