// Unit tests for src/strategy.ts. Run: node --test src/strategy.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createState, decide, DEFAULT_PARAMS, type CandleIn } from './strategy.ts';

const T0 = 1796084100000; // a 15-minute boundary
const STEP = 15 * 60 * 1000;
const BASE = 28_000_000_000n; // ~0.028 BTC per ETH

function line(asset: string, k: number, closePbtc: bigint, openPbtc?: bigint): CandleIn {
  const o = openPbtc ?? closePbtc;
  return { asset, t: T0 + k * STEP, open: o.toString(), high: '0', low: '0', close: closePbtc.toString() };
}

// close series: start at BASE, each step multiplies by (1 + r)
function series(rates: number[]): bigint[] {
  let p = Number(BASE);
  const out: bigint[] = [BASE];
  for (const r of rates) {
    p *= 1 + r;
    out.push(BigInt(Math.round(p)));
  }
  return out;
}

describe('flat market', () => {
  it('holds every line and never trades', () => {
    const s = createState();
    const closes = series(Array(60).fill(0));
    const decisions = closes.map((c, k) => decide(s, line('ETH', k, c)));
    assert.ok(decisions.every((d) => d.action === 'hold'));
    assert.equal(s.balance, 10n ** 12n);
  });
});

describe('steady uptrend', () => {
  it('enters on the crossover and stays in', () => {
    const s = createState();
    const closes = series(Array(60).fill(0.002)); // +0.2% per candle
    const decisions = closes.map((c, k) => decide(s, line('ETH', k, c)));
    const buys = decisions.filter((d) => d.action === 'buy');
    assert.equal(buys.length, 1);
    assert.equal(buys[0].pct, 35);
    assert.ok(decisions.every((d) => d.action !== 'sell'));
    // After the fill (next line's open) the position exists.
    const a = s.assets.get('ETH')!;
    assert.ok(a.qty > 0n);
    assert.ok(s.balance < 10n ** 12n && s.balance > 600_000_000_000n);
  });
});

describe('trailing stop', () => {
  it('sells 100% after a 6% drop from the peak', () => {
    const s = createState();
    const up = series(Array(40).fill(0.002));
    const decisions = up.map((c, k) => decide(s, line('ETH', k, c)));
    assert.ok(decisions.some((d) => d.action === 'buy'));
    const peak = up[up.length - 1];
    const drop = (peak * 94n) / 100n; // -6% in one candle
    const d = decide(s, line('ETH', 40, drop, up[up.length - 1]));
    assert.deepEqual(d, { action: 'sell', pct: 100 });
  });

  it('does not exit on a 2% pullback (inside the 5% trail)', () => {
    const s = createState();
    const up = series(Array(40).fill(0.002));
    up.map((c, k) => decide(s, line('ETH', k, c)));
    const peak = up[up.length - 1];
    const dip = (peak * 98n) / 100n; // -2%
    const d = decide(s, line('ETH', 40, dip, up[up.length - 1]));
    assert.deepEqual(d, { action: 'hold' });
  });
});

describe('cross-down exit', () => {
  it('sells when the fast EMA crosses back below the slow EMA', () => {
    const s = createState();
    const up = series(Array(40).fill(0.003));
    up.map((c, k) => decide(s, line('ETH', k, c)));
    const down = series(Array(30).fill(-0.004));
    // continue from the last up price
    let p = Number(up[up.length - 1]);
    const decisions: unknown[] = [];
    for (let k = 0; k < 30; k++) {
      p *= 0.996;
      decisions.push(decide(s, line('ETH', 40 + k, BigInt(Math.round(p)))));
    }
    assert.ok(decisions.some((d: any) => d.action === 'sell'));
  });
});

describe('gap handling', () => {
  it('a pending buy is dropped (not filled) when the next candle is not the next step', () => {
    const s = createState();
    // Feed a rising SOL series one line at a time and stop the moment a buy
    // is decided, so the order is still pending.
    let p = Number(BASE);
    let buyK = -1;
    for (let k = 0; k < 60; k++) {
      p *= 1.003;
      const d = decide(s, line('SOL', k, BigInt(Math.round(p))));
      if (d.action === 'buy') { buyK = k; break; }
    }
    assert.ok(buyK >= 0, 'expected a buy decision');
    assert.equal(s.balance, 10n ** 12n);
    assert.equal(s.assets.get('SOL')!.qty, 0n);
    // The next SOL line arrives 30 minutes later (a gap): pending is rejected.
    p *= 1.003;
    decide(s, line('SOL', buyK + 2, BigInt(Math.round(p))));
    assert.equal(s.balance, 10n ** 12n);
    assert.equal(s.assets.get('SOL')!.qty, 0n);
    // And the following normal line fills nothing from the dropped order.
    p *= 1.003;
    decide(s, line('SOL', buyK + 3, BigInt(Math.round(p))));
    assert.equal(s.balance, 10n ** 12n);
    assert.equal(s.assets.get('SOL')!.qty, 0n);
  });
});

describe('determinism', () => {
  it('the same stream gives the same decisions twice', () => {
    const mk = () => {
      const s = createState();
      const closes = series([...Array(40).fill(0.002), ...Array(20).fill(-0.003), ...Array(40).fill(0.002)]);
      return closes.map((c, k) => decide(s, line('ETH', k, c)));
    };
    assert.deepEqual(mk(), mk());
  });
});

describe('sizing', () => {
  it('never asks for more than the free balance (pct shrinks, never below 20)', () => {
    const s = createState();
    // Buy ETH 35%, then SOL 35% in the same step: the second buy must shrink
    // to what the balance allows (65% left -> 35% of E is fine) and a third
    // asset's buy must shrink to 30% (only 30% of E left in BTC).
    const mk = (asset: string) => series(Array(40).fill(0.002)).map((c, k) => ({ asset, k, c }));
    const eth = mk('ETH');
    const sol = mk('SOL');
    const ray = mk('RAY');
    const decisions: Record<string, unknown[]> = { ETH: [], SOL: [], RAY: [] };
    for (let k = 0; k < 40; k++) {
      decisions.ETH.push(decide(s, line('ETH', k, eth[k].c)));
      decisions.SOL.push(decide(s, line('SOL', k, sol[k].c)));
      decisions.RAY.push(decide(s, line('RAY', k, ray[k].c)));
    }
    const buys = (Object.values(decisions).flat() as { action: string; pct?: number }[]).filter((d) => d.action === 'buy');
    assert.ok(buys.length >= 2);
    for (const b of buys) assert.ok(b.pct! >= 20 && b.pct! <= 35);
  });
});

describe('params', () => {
  it('defaults are the backtested finalists', () => {
    assert.deepEqual(DEFAULT_PARAMS, {
      emaFast: 12, emaSlow: 26, buyPct: 35, trailPct: 0.05,
      crossSep: 0.005, exitUnderSlow: 0.01, strongEntry: 0,
    });
  });
});
