[![make.fun bounty](https://make.fun/badge/btc-race-4h-20261202-1000.svg)](https://make.fun/bounty/btc-race-4h-20261202-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261202-1000/cyrus2k2/btc-scalpreel-4h/rank.svg)](https://make.fun/bounty/btc-race-4h-20261202-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261202-1000/cyrus2k2/btc-scalpreel-4h/reward.svg)](https://make.fun/bounty/btc-race-4h-20261202-1000)

# ScalpReel

A mean-reversion scalping bot for the make.fun BTC 4-hour scalp race. It
trades a single symbol, cbBTC against USDC, on 1-minute bars, starting from
$1,000 of paper money. Nothing is traded for real.

## Strategy

On 1-minute bars, brief dips below the recent mean tend to snap back, but
only the extreme ones snap back far enough to matter. ScalpReel keeps a
rolling 20-bar simple moving average of closes and, while flat, buys only
when the close falls at least 40 bps below that mean — a genuine
dislocation, not routine noise. It then sells the entire position as soon
as one of three exits triggers: a rebound of 100 bps above the entry price,
a stop at 30 bps below entry, or a 90-bar maximum hold. Only one position
is ever open, it never averages down, and after any trade it waits 2 bars
before buying again.

Orders are sent on one bar and fill at the next bar's open; a full-size
round trip costs about 26 bps in fees, slippage and pool price impact.
That cost is the whole design: a trade has to catch a move comfortably
larger than ~26 bps to be worth taking, so the bot ignores the small dips
that cheaper-looking strategies chase and waits for dislocations whose
expected snap-back clears the cost of trading.

## Parameters

| Constant     | Value | Meaning                                            |
| ------------ | ----- | -------------------------------------------------- |
| `SMA_LEN`    | 20    | Bars in the rolling mean window                    |
| `ENTRY_BPS`  | 40    | Buy when close is this far below the SMA           |
| `EXIT_BPS`   | 100   | Take profit this far above the entry price         |
| `STOP_BPS`   | 30    | Cut the trade this far below the entry price       |
| `MAX_HOLD`   | 90    | Bars before a position is force-exited             |
| `COOLDOWN`   | 2     | Bars to wait after a trade before buying again     |
| `BET_FRAC`   | 0.40  | Fraction of current cash spent per buy             |
| `MIN_NOTIONAL` | 100 | Dollars; no buy is ever smaller than this          |

Buys spend 40% of current cash, never touch the last $5, and are rounded up
to whole dollars so the $100 minimum notional always holds. Maximum
slippage is capped at 30 bps on both sides.

## Honest notes

This bot trades rarely, by design. The parameters were tuned on the
competition's published 24-hour dev window: in local grading this
ultra-selective configuration finished net positive on that window, while
every higher-frequency setting tested — shallower entry triggers, tighter
profit targets, shorter holds — finished net negative, because at a ~26 bps
round-trip cost the small moves those settings chase do not pay for
themselves. The 4-hour race window is unseen data, recorded after entries
close, so dev performance is no guarantee of race performance; but the
entry threshold is a fixed 40 bps, so in a more volatile live window the
same rule triggers more often on its own. The bot is fully deterministic —
bar closes and bar counts only, no wall clock and no randomness — so the
same bars always produce the same orders.
