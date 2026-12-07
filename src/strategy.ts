// BTC Ledger bot: per-asset trend following with EMA crossover entries,
// trailing-stop exits, and balance-aware sizing.
//
// The bot is long-only versus BTC (it can only buy an asset with BTC and sell
// it back). It answers one candle line at a time, in lockstep, with no balance
// feed — so it tracks its own ledger: BTC balance, positions, pending orders,
// latest closes, and total holdings E, mirroring the house engine's rules
// (fills at the next candle's open, 0.3% fee, E = balance + positions at
// latest close, a pending buy's BTC still counts until it fills).
//
// Strategy, per asset:
//   - EMA(fast) vs EMA(slow) on closes. Enter long on a fresh crossover
//     (fast crosses above slow) while the close sits above the slow EMA.
//   - Exit on a fresh cross-down, on a close 1% under the slow EMA (trend
//     broken), or on a trailing stop: close below the peak close since entry
//     by `trailPct`.
//   - Buy `buyPct`% of total holdings; if the free BTC cannot cover it, shrink
//     the order to what the balance allows (never below 20%, the minimum).
//   - Sell the whole position (100%) on exit.
// All decisions are deterministic functions of the candle stream: no clock,
// no randomness, no network, no floats that differ run to run (the same
// inputs always give the same comparisons).

export const STEP_MS = 15 * 60 * 1000;
export const PBTC_PER_BTC = 10n ** 12n;
export const QTY_PER_UNIT = 10n ** 12n;
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;

export interface StrategyParams {
  emaFast: number;
  emaSlow: number;
  buyPct: number;
  trailPct: number; // e.g. 0.03 = 3% trailing stop
  crossSep: number; // entry needs fast > slow * (1 + crossSep)
  exitUnderSlow: number; // exit when close < slow * (1 - exitUnderSlow)
  strongEntry: number; // 0 = off; else enter when close > slow * (1 + strongEntry) even without a fresh cross
}

export const DEFAULT_PARAMS: StrategyParams = {
  emaFast: 12,
  emaSlow: 26,
  buyPct: 35,
  trailPct: 0.05,
  crossSep: 0.005,
  exitUnderSlow: 0.01,
  strongEntry: 0,
};

export interface AssetState {
  closes: number[];
  emaFast: number | null;
  emaSlow: number | null;
  prevFastAboveSlow: boolean | null;
  qty: bigint;
  latestClose: bigint;
  peakClose: number;
  entryClose: number;
  pending: { side: 'buy' | 'sell'; amount: bigint; t: number } | null;
  pendingSellQty: bigint;
}

export interface BotState {
  balance: bigint; // pBTC
  assets: Map<string, AssetState>;
  params: StrategyParams;
}

export function createState(params: StrategyParams = DEFAULT_PARAMS): BotState {
  return { balance: PBTC_PER_BTC, assets: new Map(), params };
}

function assetState(s: BotState, asset: string): AssetState {
  let a = s.assets.get(asset);
  if (!a) {
    a = {
      closes: [], emaFast: null, emaSlow: null, prevFastAboveSlow: null,
      qty: 0n, latestClose: 0n, peakClose: 0, entryClose: 0,
      pending: null, pendingSellQty: 0n,
    };
    s.assets.set(asset, a);
  }
  return a;
}

const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;
const valueOf = (qty: bigint, price: bigint): bigint => (qty * price) / QTY_PER_UNIT;

function totalHoldings(s: BotState): bigint {
  let e = s.balance;
  for (const a of s.assets.values()) {
    if (a.qty > 0n && a.latestClose > 0n) e += valueOf(a.qty, a.latestClose);
  }
  return e;
}

function pendingBuySpend(s: BotState): bigint {
  let sum = 0n;
  for (const a of s.assets.values()) {
    if (a.pending && a.pending.side === 'buy') sum += a.pending.amount;
  }
  return sum;
}

/** Settle the asset's pending order against this line's open (fill price). */
function settle(a: AssetState, s: BotState, t: number, open: bigint): void {
  if (!a.pending) return;
  if (t !== a.pending.t + STEP_MS) {
    // The asset had no candle at the next step: the order was rejected.
    a.pending = null;
    a.pendingSellQty = 0n;
    return;
  }
  if (a.pending.side === 'buy') {
    const spend = a.pending.amount;
    const q = (afterFee(spend) * QTY_PER_UNIT) / open;
    if (q > 0n) {
      s.balance -= spend;
      a.qty += q;
    }
    // q == 0: rejected at the fill, takes no BTC.
  } else {
    const q = a.pendingSellQty;
    if (q > 0n) {
      const gross = valueOf(q, open);
      const btc = afterFee(gross);
      s.balance += btc;
      a.qty -= q;
    }
  }
  a.pending = null;
  a.pendingSellQty = 0n;
}

export type Decision = { action: 'hold' } | { action: 'buy'; pct: number } | { action: 'sell'; pct: number };

export interface CandleIn {
  asset: string;
  t: number;
  open: string;
  high: string;
  low: string;
  close: string;
}

export function decide(s: BotState, line: CandleIn): Decision {
  const p = s.params;
  const a = assetState(s, line.asset);
  const open = BigInt(line.open);
  const close = BigInt(line.close);
  const closeF = Number(close);
  // 1. Latest close updates first (the engine marks the position at it).
  a.latestClose = close;
  // 2. Settle any pending order for this asset at this line's open.
  settle(a, s, line.t, open);
  // 3. Update indicators.
  a.closes.push(closeF);
  const kf = 2 / (p.emaFast + 1);
  const ks = 2 / (p.emaSlow + 1);
  a.emaFast = a.emaFast === null ? closeF : closeF * kf + a.emaFast * (1 - kf);
  a.emaSlow = a.emaSlow === null ? closeF : closeF * ks + a.emaSlow * (1 - ks);
  const fastAbove = a.emaFast > a.emaSlow * (1 + p.crossSep);
  const crossedUp = a.prevFastAboveSlow === false && fastAbove;
  const crossedDown = a.prevFastAboveSlow === true && !fastAbove;
  a.prevFastAboveSlow = fastAbove;
  const held = a.qty > 0n;
  if (held && closeF > a.peakClose) a.peakClose = closeF;

  const e = totalHoldings(s);

  if (held) {
    const stopHit = closeF < a.peakClose * (1 - p.trailPct);
    const trendBroken = closeF < (a.emaSlow ?? closeF) * (1 - p.exitUnderSlow);
    if (crossedDown || stopHit || trendBroken) {
      a.pending = { side: 'sell', amount: 0n, t: line.t };
      // Sell the whole position: qty computed at decision time like the engine.
      const want = (e * 100n) / 100n; // 100% of E
      let q = (want * QTY_PER_UNIT) / close;
      if (q >= a.qty) q = a.qty;
      a.pendingSellQty = q;
      a.peakClose = 0;
      return { action: 'sell', pct: 100 };
    }
    return { action: 'hold' };
  }

  // Flat: enter on a fresh crossover with the close above the slow EMA,
  // or on a strong-trend entry when enabled.
  const upTrend = closeF > (a.emaSlow ?? 0);
  const strong = p.strongEntry > 0 && fastAbove && closeF > (a.emaSlow ?? 0) * (1 + p.strongEntry);
  if ((crossedUp && upTrend) || strong) {
    const free = s.balance - pendingBuySpend(s);
    if (free <= 0n) return { action: 'hold' };
    let pct = p.buyPct;
    const maxPct = Number((free * 100n) / e);
    if (maxPct < pct) pct = Math.floor(maxPct);
    if (pct < 20) return { action: 'hold' };
    const spend = (e * BigInt(pct)) / 100n;
    a.pending = { side: 'buy', amount: spend, t: line.t };
    a.entryClose = closeF;
    a.peakClose = closeF;
    return { action: 'buy', pct };
  }
  return { action: 'hold' };
}
