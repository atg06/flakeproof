// OZ-012 demo suite (node:test). Deterministic: FLAKEPROOF_RUN (1..N, set by `flakeproof hunt`)
// decides which runs fail. Without FLAKEPROOF_RUN every test passes.
// File name is *.demo.js on purpose: plain `node --test` in the repo root must not pick it up.
import { describe, test } from 'node:test';

const run = Number(process.env.FLAKEPROOF_RUN ?? 0);
// true only on the given runs of a cycle, e.g. failsOn(3, 0) -> runs 3, 6, 9, 12
const failsOn = (every, offset) => run > 0 && run % every === offset;

describe('checkout demo', () => {
  test('stable: order total adds up', () => {
    if (1 + 2 !== 3) throw new Error('arithmetic broke');
  });

  test('cart loads within the time budget', () => {
    if (failsOn(3, 0)) throw new Error('Timeout of 2000ms exceeded while loading cart');
  });

  test('cart shows all items', () => {
    if (failsOn(4, 2)) throw new Error('expected 3 items, got 2');
  });

  test('invoice date matches the server clock', () => {
    if (failsOn(5, 1)) throw new Error('Date mismatch near midnight: expected 2026-12-17, got 2026-12-16');
  });

  test('payment gateway call succeeds', () => {
    if (failsOn(6, 4)) throw new Error('request to payments API failed: read ECONNRESET');
  });
});
