# ScalpReel

A mean-reversion scalping bot for the make.fun BTC 4-hour scalp race. It
trades a single symbol, cbBTC against USDC, on 1-minute bars, starting from
$1,000 of paper money. Nothing is traded for real.

## Strategy

On 1-minute bars, brief dips below the recent mean tend to snap back within a
few bars. ScalpReel keeps a rolling 20-bar simple moving average of closes
and, while flat, buys when the close falls at least 14 bps below that mean.
It then sells the entire position as soon as one of three exits triggers: a
rebound of 12 bps above the entry price, a stop at 70 bps below entry, or a
25-bar maximum hold. Only one position is ever open, it never averages down,
and after any trade it waits 3 bars before buying again.

Orders are sent on one bar and fill at the next bar's open; a round trip
costs roughly 6 bps in fees and slippage plus pool price impact, which is
why the profit target (12 bps over entry, on top of entering 14 bps under
the mean) is sized to clear those costs rather than chase sub-cost moves.

## Parameters

| Constant     | Value | Meaning                                            |
| ------------ | ----- | -------------------------------------------------- |
| `SMA_LEN`    | 20    | Bars in the rolling mean window                    |
| `ENTRY_BPS`  | 14    | Buy when close is this far below the SMA           |
| `EXIT_BPS`   | 12    | Take profit this far above the entry price         |
| `STOP_BPS`   | 70    | Cut the trade this far below the entry price       |
| `MAX_HOLD`   | 25    | Bars before a position is force-exited             |
| `COOLDOWN`   | 3     | Bars to wait after a trade before buying again     |
| `BET_FRAC`   | 0.40  | Fraction of current cash spent per buy             |
| `MIN_NOTIONAL` | 100 | Dollars; no buy is ever smaller than this          |

Buys spend 40% of current cash, never touch the last $5, and are rounded up
to whole dollars so the $100 minimum notional always holds. Maximum
slippage is capped at 30 bps on both sides.

## Honest notes

The parameters were tuned on the competition's published 24-hour dev window;
the 4-hour race window is unseen data, recorded after entries close, so dev
performance is no guarantee of race performance. The shallow entry trigger
and short maximum hold are deliberate: the race only ranks bots that make at
least 20 trades inside the 4 hours and keep maximum drawdown at or under
25%, so the bot favours frequent, small, tightly-stopped trades over rare
large ones. The bot is fully deterministic — bar closes and bar counts only,
no wall clock and no randomness — so the same bars always produce the same
orders.
