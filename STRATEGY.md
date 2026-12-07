# STRATEGY.md — BTC Ledger bot

## The idea in one paragraph

A long-only trend follower, one independent state machine per asset
(ETH, SOL, RAY, each quoted in BTC). It buys an asset when its fast EMA
(12 candles, 3h) crosses above its slow EMA (26 candles, 6.5h) by at least
0.5% while the close sits above the slow EMA, and it sells the whole
position when the fast EMA crosses back below, when the close falls 1%
under the slow EMA, or when a 5% trailing stop from the peak close since
entry is hit. It buys 35% of total holdings per entry, shrinking the order
to what the free BTC balance allows (never below the 20% minimum), so at
most two or three positions are held at once. It never trades in a flat
market: no crossover, no trade.

## Why this shape

The score is final BTC times (1 − worst drawdown), so a trade that gains
2% and then gives back 4% is worse than not trading at all. The naive
momentum baseline (buy every up candle, sell every down candle) scores
0.62 on the practice window: 440 trades of fee churn and whipsaw. This bot
trades rarely (10 fills on the practice window) and only on confirmed
trend changes, which is what keeps its drawdown near 2% while still
catching the trend.

The practice window (1–4 Dec 2026) is two regimes in one: ~2.4 days of
choppy sideways ratios, then a ~15-hour rally in all three alt/BTC ratios.
Backtests on the exact house ledger:

| variant | practice score | final BTC | worst DD | trades |
|---|---|---|---|---|
| naive momentum baseline | 0.621 | 0.788 | 21.2% | 440 |
| EMA(12,26), sep 0.5%, trail 5%, buy 35% (this bot) | **1.0265** | 1.0468 | 1.94% | 10 |

Robustness was checked, not just the headline: the same parameters on
the choppy first half score 0.990 (lose ~1%), on the rally second half
1.031, and on a geometrically mirrored window (alts falling vs BTC)
0.991 — the bot stays mostly flat when there is no uptrend to ride, so
its worst regime costs about 1%, while a real uptrend pays 3–5%.

## The mechanics the bot tracks itself

The bot gets no balance feed — it reconstructs the ledger from the
candle stream, mirroring the house engine:

- **Fills.** An order decided on a line fills at the next candle's open,
  and only if that candle exists (a gap means the order was rejected).
  The bot settles each pending order when the asset's next line arrives,
  at that line's open, with the 0.3% fee.
- **Total holdings E.** BTC balance plus every position valued at its
  latest close, with a pending buy's BTC still counted as BTC until it
  fills.
- **Sizing.** A buy of N% spends floor(E × N / 100). It is only sent when
  the spend fits the free balance (balance minus pending buy spends);
  otherwise the percentage shrinks to fit, or the buy is skipped.

## What it never does

No shorting (the protocol cannot sell what it does not hold), no
leverage, no martingale, no trading on high/low or volume (volume is
always 0 in this feed; high/low are information only), no clock, no
randomness, no network, no external data. Every decision is a
deterministic function of the candle stream: the two grading runs always
agree.
