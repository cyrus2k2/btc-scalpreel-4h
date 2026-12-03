// ScalpReel — a mean-reversion scalping bot for the make.fun cbBTC 4-hour race.
//
// The bot watches the latest close against a short simple moving average.
// When price dips far enough below the average it buys a fixed fraction of
// available cash (subject to the race's max-weight cap and minimum
// notional); when price recovers above the entry, falls to the stop, or the
// position has been held too long, it sells the whole position. Orders fill
// at the next bar's open, so every signal is acted on one bar later and the
// thresholds are sized to clear the ~6 bps round-trip cost.
//
// Race guardrails shape the tuning: ranking requires at least 20 trades on
// the 4-hour window and a maximum drawdown of 25%, so the bot is built for
// pace and survival rather than for a few perfect calls. The 14 bps entry
// dip and 25-bar maximum hold keep trades frequent on 1-minute bars, the
// 40%-of-cash bet (further limited by the position weight cap) means no
// single stop-out can approach the drawdown limit, and the 70 bps stop cuts
// a losing position long before it can compound. The bot only ever holds
// one position in the race's single symbol and never adds to it.

import { runBars, type BarsState, type OrderInput } from "./vendor/makefun-bars.ts";

// Tunables (basis points are 1/100 of a percent).
const SMA_LEN = 20;          // closes in the moving average
const ENTRY_BPS = 14;        // buy when close <= SMA * (1 - ENTRY_BPS/10000)
const EXIT_BPS = 12;         // take profit at entry * (1 + EXIT_BPS/10000)
const STOP_BPS = 70;         // stop out at entry * (1 - STOP_BPS/10000)
const MAX_HOLD = 25;         // bars; exit regardless after this long
const COOLDOWN = 3;          // bars between orders
const BET_FRAC_BPS = 4000;   // 40% of cash per entry, before caps
const MIN_NOTIONAL_USD = 100;

// Module state. Everything is derived from the bar stream alone, so two
// runs over the same data produce the same orders.
let SYM = "";
let maxWeightBps = 10000;
let minNotionalUnits = 100_000_000n; // $100 in micro-USDC until hello says otherwise
const closes: number[] = [];
let entryPrice: number | null = null;
let entrySeq = -1;
let exitPending = false;
let lastOrderSeq = -1_000_000;

function sma(): number | null {
  if (closes.length < SMA_LEN) return null;
  let sum = 0;
  for (let i = closes.length - SMA_LEN; i < closes.length; i++) sum += closes[i];
  return sum / SMA_LEN;
}

await runBars({
  onHello(state: BarsState) {
    const first = state.hello.symbols[0];
    if (first) SYM = first.symbol;
    maxWeightBps = state.hello.caps.max_weight_bps;
    minNotionalUnits = BigInt(state.hello.fees.min_notional_quote_units);
  },

  onBatch(state: BarsState, batch: { seq: number }): OrderInput[] {
    if (!SYM) return [];
    const c = state.close(SYM);
    if (c === null) return [];
    const close = Number(c);
    closes.push(close);
    if (closes.length > 400) closes.shift();
    const seq = batch.seq;

    // Track the open position, if any.
    const pos = state.positions.get(SYM);
    const holding = !!pos && pos.qty > 0n;
    if (holding && entryPrice === null) {
      entryPrice = close;
      entrySeq = seq;
    }
    if (!holding && entryPrice !== null) {
      entryPrice = null;
      entrySeq = -1;
      exitPending = false;
    }

    // Entry: flat, cooled down, average ready, price dipped below it.
    if (!holding && !exitPending && seq - lastOrderSeq >= COOLDOWN) {
      const avg = sma();
      if (avg !== null && close <= avg * (1 - ENTRY_BPS / 10000)) {
        let notional = (state.cash * BigInt(BET_FRAC_BPS)) / 10000n;
        const cap = (state.equity * BigInt(maxWeightBps)) / 10000n;
        if (cap < notional) notional = cap;
        // Round up to a whole dollar so the order never slips under the
        // minimum notional after conversion.
        notional = ((notional + 999_999n) / 1_000_000n) * 1_000_000n;
        const floorUnits =
          minNotionalUnits > BigInt(MIN_NOTIONAL_USD) * 1_000_000n
            ? minNotionalUnits
            : BigInt(MIN_NOTIONAL_USD) * 1_000_000n;
        if (notional >= floorUnits && notional <= state.cash) {
          lastOrderSeq = seq;
          return [
            {
              side: "buy",
              symbol: SYM,
              notional_quote_units: notional,
              max_slippage_bps: 30,
            },
          ];
        }
      }
    }

    // Exit: while holding, sell the whole position on a take-profit, a
    // stop-out, or when the hold runs past MAX_HOLD bars. If a sell was
    // already sent but the position is still open on a later bar, send it
    // again — a missed fill must not strand the position.
    if (holding && pos) {
      const shouldExit =
        exitPending ||
        (entryPrice !== null &&
          (close >= entryPrice * (1 + EXIT_BPS / 10000) ||
            close <= entryPrice * (1 - STOP_BPS / 10000) ||
            seq - entrySeq >= MAX_HOLD));
      if (shouldExit) {
        exitPending = true;
        lastOrderSeq = seq;
        return [
          {
            side: "sell",
            symbol: SYM,
            qty: pos.qty,
            max_slippage_bps: 30,
          },
        ];
      }
    }

    return [];
  },
});
