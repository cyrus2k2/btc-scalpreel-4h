// ScalpReel — a mean-reversion scalping bot for the make.fun cbBTC 4-hour race.
//
// The bot watches the latest close against a 20-bar simple moving average
// and buys only extreme dislocations: the close at least 40 bps below the
// SMA. The selectivity is forced by the race's economics — a full-size
// round trip costs about 26 bps in fees, slippage and price impact, so
// only outsized moves can clear costs, and ordinary dips are deliberately
// ignored. A position is sold in full at +100 bps take-profit, at a
// -30 bps stop, or after a 90-bar maximum hold, with a 2-bar cooldown
// between orders; orders fill at the next bar's open, so every signal is
// acted on one bar later. Sizing is 40% of available cash per entry
// (further limited by the race's max-weight cap) with a $100 minimum
// notional, and the bot only ever holds one position in the race's single
// symbol and never adds to it.
//
// MODE 0 (mean-reversion entries, as described above) is the mode actually
// used; MODE 1 (momentum entries above the SMA) was tested on the
// published dev window and lost. On that dev window this configuration
// graded net positive, while every higher-frequency variant tested —
// shallower entry thresholds, tighter exits, the momentum mode — was net
// negative after costs. The entry threshold is fixed in bps, so if the
// live race window turns out more volatile than the dev window, the same
// threshold will naturally trigger more often.

import { runBars, type BarsState, type OrderInput } from "./vendor/makefun-bars.ts";

// Tunables (basis points are 1/100 of a percent).
const MODE = 0;              // 0 = mean-reversion (buy dips below SMA), 1 = momentum (buy strength above SMA)
const SMA_LEN = 20;          // closes in the moving average
const ENTRY_BPS = 40;        // buy when close <= SMA * (1 - 40/10000): only extreme dislocations
const EXIT_BPS = 100;        // take profit at entry * (1 + 100/10000)
const STOP_BPS = 30;         // stop out at entry * (1 - 30/10000)
const MAX_HOLD = 90;         // bars; exit regardless after this long
const COOLDOWN = 2;          // bars between orders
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

    // Entry: flat, cooled down, average ready, and the MODE signal fires —
    // a dip below the average in mean-reversion mode, strength above it in
    // momentum mode.
    if (!holding && !exitPending && seq - lastOrderSeq >= COOLDOWN) {
      const avg = sma();
      const entrySignal =
        avg !== null &&
        (MODE === 1
          ? close >= avg * (1 + ENTRY_BPS / 10000)
          : close <= avg * (1 - ENTRY_BPS / 10000));
      if (entrySignal) {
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
