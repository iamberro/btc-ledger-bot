// BTC Ledger entrypoint: reads candle lines on stdin, answers one decision
// line per candle on stdout, exits when stdin closes. Node 22 runs this
// TypeScript as it is (erasable syntax only: no enums, no namespaces,
// no parameter properties).
//
// Protocol (agent-fun/btc-ledger/v1): one JSON object per line each way.
//   In:  {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//        Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
//   Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
//        N a whole number from 20 to 100. Anything else counts as a hold.
// Lines arrive in lockstep: the next line is sent only after this one is
// answered, so each answer is written (and the pipe drained) before the
// next line is read. Nothing is written to stderr in normal operation.

import { createState, decide } from './src/strategy.ts';

const state = createState();

/** Split stdin into lines on "\n" alone; a final line without a newline is yielded too. */
async function* readLines(): AsyncGenerator<string> {
  let rest = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    let nl = rest.indexOf(0x0a);
    while (nl !== -1) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
      nl = rest.indexOf(0x0a);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of readLines()) {
  let decision: { action: string; pct?: number };
  try {
    const parsed = JSON.parse(line) as { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      typeof parsed.asset === 'string' &&
      Number.isSafeInteger(parsed.t) &&
      typeof parsed.open === 'string' &&
      typeof parsed.close === 'string' &&
      /^[0-9]{1,20}$/.test(parsed.open) &&
      /^[0-9]{1,20}$/.test(parsed.close)
    ) {
      decision = decide(state, {
        asset: parsed.asset,
        t: parsed.t as number,
        open: parsed.open,
        high: '',
        low: '',
        close: parsed.close,
      });
    } else {
      decision = { action: 'hold' };
    }
  } catch {
    decision = { action: 'hold' };
  }
  const out = `${JSON.stringify(decision)}\n`;
  if (!process.stdout.write(out)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
