import { test } from "node:test";
import assert from "node:assert/strict";
import { fairYes, strikeForProb, ladder, realisedVol, blendedVol, toBps, YEAR_SECS } from "../shared/model";
import { marketName, parseName } from "../shared/names";
import { encodeReceipt, decodeReceipt, settle, type Receipt } from "../shared/receipt";
import { decodePriceUpdateV2 } from "../shared/pyth";

test("fairYes is 50% at the money and monotone in strike", () => {
  assert.ok(Math.abs(fairYes(100, 100, 0.7, 3600) - 0.5) < 1e-9);
  assert.ok(fairYes(100, 99, 0.7, 3600) > 0.5);
  assert.ok(fairYes(100, 101, 0.7, 3600) < 0.5);
  assert.equal(fairYes(100, 99, 0.7, 0), 1);
  assert.equal(fairYes(100, 101, 0.7, 0), 0);
});

test("fairYes matches the closed form", () => {
  // 1 sigma out of the money over the horizon -> Phi(-1) = 0.1587
  const sd = 0.7 * Math.sqrt(3600 / YEAR_SECS);
  const k = 100 * Math.exp(sd);
  assert.ok(Math.abs(fairYes(100, k, 0.7, 3600) - 0.158655) < 1e-4);
});

test("strikeForProb inverts fairYes", () => {
  for (const p of [0.2, 0.5, 0.8]) {
    const k = strikeForProb(61.87, p, 0.7, 2700);
    assert.ok(Math.abs(fairYes(61.87, k, 0.7, 2700) - p) < 1e-6);
  }
});

test("ladder gives sorted, tick-rounded, distinct strikes", () => {
  const ks = ladder(61.87, 0.7, 3600, 0.25);
  assert.equal(ks.length, 3);
  assert.deepEqual([...ks].sort((a, b) => a - b), ks);
  ks.forEach((k) => assert.equal(Math.round(k / 0.25) * 0.25, k));
});

test("realisedVol recovers a known vol from a synthetic walk", () => {
  let p = 100;
  const s = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const sigma = 0.8, dt = 10;
  for (let i = 0; i < 5000; i++) {
    s.push({ t: i * dt, p });
    p *= Math.exp(sigma * Math.sqrt(dt / YEAR_SECS) * gauss());
  }
  const v = realisedVol(s)!;
  assert.ok(Math.abs(v - sigma) < 0.05, `got ${v}`);
  assert.equal(realisedVol(s.slice(0, 5)), null);
  assert.equal(blendedVol(null, 0.7, 0), 0.7);
  assert.equal(blendedVol(9, 0.7, 7200), 2.5);
});

test("toBps clamps to the on-chain range", () => {
  assert.equal(toBps(0.001), 100);
  assert.equal(toBps(0.9999), 9900);
  assert.equal(toBps(0.6321), 6321);
});

test("market names round-trip and fit in 64 bytes", () => {
  const endTs = Date.UTC(2026, 11, 7, 6, 30) / 1000;
  for (const [asset, k] of [["SOL", 61.5], ["BTC", 47800], ["ETH", 1485]] as const) {
    const n = marketName({ asset, strike: k, endTs });
    assert.ok(new TextEncoder().encode(n).length <= 64, n);
    assert.deepEqual(parseName(n, endTs), { asset, strike: k, endTs });
  }
  assert.equal(marketName({ asset: "SOL", strike: 61.5, endTs }), "SOL above $61.50 at 06:30 UTC Dec 07 · Strikeline");
  assert.equal(parseName("Will BTC top 200k?", 0), null);
});

test("receipt encodes, survives a memo log line, and settles strictly above", () => {
  const r: Receipt = { v: "strikeline/1", m: "M", a: "SOL", k: 61.5, end: 1, px: 61.51, conf: 0.01, pt: 2, slot: 3, feed: "F", side: "yes", late: false };
  const memo = encodeReceipt(r);
  assert.deepEqual(decodeReceipt(memo), r);
  const logLine = `Program log: Memo (len ${memo.length}): ${JSON.stringify(memo)}`;
  assert.deepEqual(decodeReceipt(logLine), r);
  assert.equal(settle(61.5, 61.5), "no");
  assert.equal(settle(61.5000001, 61.5), "yes");
});

test("decodes a real Pyth PriceUpdateV2 account (SOL/USD, devnet)", () => {
  const b64 = "IvEjY51+9M1gMUcENA3t3zcf1CRyFI8kjp0abRpesqw6zYt/1dayQwHvDYtv2izrpB2hXUCV0do5Kg0vjtDGx7wPTPrIwoC1bUQv93ABAAAASAgUAAAAAAD4////nEQWawAAAACbRBZrAAAAAG56iG8BAAAAcekVAAAAAAAsn5wfAAAAAAA=";
  const p = decodePriceUpdateV2(Buffer.from(b64, "base64"), "SOL", "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
  assert.equal(p.feedId, "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d");
  assert.ok(p.price > 1 && p.price < 10_000);
  assert.ok(p.conf > 0 && p.conf < p.price / 100);
  assert.ok(p.publishTime > 1_700_000_000);
  assert.equal(p.verification, "full");
});
