# BTC Ledger Bot — Trade 3 Assets, Keep the Most BTC

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/iamberro/btc-ledger-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/iamberro/btc-ledger-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trend-following trading bot for make.fun's [BTC Ledger bounty](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4): it starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute candles, scored on the BTC it finishes with times (1 − worst drawdown).

## How it trades

- **Enter:** fast EMA (12) crosses above slow EMA (26) by ≥0.5% with the close above the slow EMA. Buy 35% of total holdings.
- **Exit:** fast EMA crosses back below, close 1% under the slow EMA, or a 5% trailing stop from the peak close since entry. Sell the whole position.
- **Discipline:** no trade without a confirmed crossover; own-ledger tracking of balance, positions and pending fills (fills land at the next candle's open, 0.3% fee); sizing shrinks to the free balance, never below the 20% minimum.

Practice-window backtest on the kit's own data (exact house ledger): **score 1.0265 BTC, final 1.0468 BTC, worst drawdown 1.94%, 10 trades** — vs 0.621 for the naive momentum baseline (440 trades). Full reasoning in [STRATEGY.md](STRATEGY.md).

## Run it

```sh
node main.ts   # reads candle lines on stdin, answers one decision line per candle on stdout
node --test src/strategy.test.ts   # unit tests (9 passing)
```

Node 22+ (erasable TypeScript, no build step, no dependencies). See the bounty kit's `RULES.txt` for the line protocol.
