/**
 * Strikeline keeper (devnet only).
 *
 *   npm run keeper          # loop forever
 *   npm run keeper -- --once  # one pass (list / nudge / resolve / recycle) and exit
 *
 * Every pass:
 *   1. reads the Pyth SOL/BTC/ETH PriceUpdateV2 accounts on devnet (one RPC call)
 *      and keeps a rolling sample for realised volatility
 *   2. LIST: for the next expiry, opens a strike ladder on the pm-AMM, each market
 *      seeded at its model-fair odds Phi(ln(S/K) / sigma*sqrt(tau)), with a listing
 *      memo (spot, vol, fair odds, Pyth slot) in the same transaction
 *   3. NUDGE (optional): if a pool drifts more than NUDGE_EDGE from fair, trades a
 *      small size back toward fair
 *   4. RESOLVE: after expiry, waits for the first Pyth price with publish_time >= endTs,
 *      resolves the market and writes the settlement receipt as a memo in the same tx
 *   5. RECYCLE: claims LP residuals and winnings from settled markets
 */
import fs from "node:fs";
import path from "node:path";
import { randomInt } from "node:crypto";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { AnchorProvider, BN, Wallet } from "@anchor-lang/core";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PmAmmClient, type MarketAccount } from "@pm-amm/sdk";
import { ASSETS, type Asset, DEVNET_RPC, MEMO_PROGRAM_ID, PM_AMM_APP, PROGRAM_ID, USDC_MINT } from "../shared/config";
import { readPyth, type PythPrice } from "../shared/pyth";
import { blendedVol, fairYes, ladder, realisedVol, toBps } from "../shared/model";
import { decodeName, marketName, parseName } from "../shared/names";
import { encodeReceipt, settle, type Receipt } from "../shared/receipt";
import { marketState, minOutput, priceAfterBuy, quoteSwap } from "../shared/pm-amm-helpers";

// ---- config (env) --------------------------------------------------------------

const env = (k: string, d: string) => process.env[k] ?? d;
const RPC = env("RPC_URL", DEVNET_RPC);
if (/mainnet/i.test(RPC)) throw new Error("Strikeline keeper is devnet-only. Refusing a mainnet RPC.");
const WALLET_FILE = env("WALLET", path.resolve("devnet-wallet.json"));
const STATE_FILE = env("STATE", path.resolve("data/keeper-state.json"));
/** e.g. "SOL:3,BTC:1,ETH:1" = 3 SOL strikes, 1 BTC, 1 ETH per expiry */
const LADDERS = env("LADDERS", "SOL:3,BTC:1")
  .split(",")
  .map((s) => s.split(":"))
  .map(([a, n]) => ({ asset: a as Asset, n: Number(n) }))
  .filter((l) => ASSETS[l.asset] && l.n > 0);
const ROUND_MINS = Number(env("ROUND_MINS", "60")); // expiries on this UTC grid
const LEAD_MINS = Number(env("LEAD_MINS", "45")); // list when the next expiry is at least this far
const DEPOSIT = Number(env("DEPOSIT_USDC", "80")); // liquidity per market, human mUSDC
const NUDGE_EDGE = Number(env("NUDGE_EDGE", "0.04")); // 4 points; the 2% fee needs more than 2
const NUDGE_MAX = Number(env("NUDGE_MAX_USDC", "20"));
const NUDGE = env("NUDGE", "1") === "1";
const LOOP_SECS = Number(env("LOOP_SECS", "15"));
const ONCE = process.argv.includes("--once");
/** Collateral: devnet mUSDC by default. COLLATERAL_MINT lets you rehearse with your own 6-dp test mint. */
const COLLATERAL = new PublicKey(env("COLLATERAL_MINT", USDC_MINT.toBase58()));
const IS_MUSDC = COLLATERAL.equals(USDC_MINT);
const UNIT = IS_MUSDC ? "mUSDC" : "tUSD";
const MIN_SECS = Number(env("MIN_SECS", "0")); // rehearsal: list markets this many seconds out instead of on the grid

const TARGETS: Record<number, number[]> = { 1: [0.5], 2: [0.65, 0.35], 3: [0.75, 0.5, 0.25], 4: [0.8, 0.6, 0.4, 0.2], 5: [0.85, 0.67, 0.5, 0.33, 0.15] };

// ---- state -------------------------------------------------------------------

interface TrackedMarket {
  pda: string;
  id: number;
  asset: Asset;
  strike: number;
  endTs: number;
  listed: { spot: number; vol: number; fair: number; pt: number; slot: number; sig: string; ts: number };
  nudges: { ts: number; dir: string; usdc: number; from: number; to: number; fair: number; sig: string }[];
  resolved?: Receipt & { sig: string };
  recycled?: boolean;
}
interface State {
  samples: Partial<Record<Asset, { t: number; p: number }[]>>;
  markets: TrackedMarket[];
}

function loadState(): State {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return { samples: {}, markets: [] };
  }
}
function saveState(s: State) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1));
}

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19) + "Z", ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);

function loadWallet(): Keypair {
  if (!fs.existsSync(WALLET_FILE)) {
    const kp = Keypair.generate();
    fs.writeFileSync(WALLET_FILE, JSON.stringify(Array.from(kp.secretKey)));
    log(`created ${WALLET_FILE} (devnet only)`);
    return kp;
  }
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(WALLET_FILE, "utf8"))));
}

const memoIx = (signer: PublicKey, text: string) =>
  new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [{ pubkey: signer, isSigner: true, isWritable: false }], data: Buffer.from(text, "utf8") });

// ---- keeper --------------------------------------------------------------------

class Keeper {
  conn = new Connection(RPC, "confirmed");
  kp = loadWallet();
  client = PmAmmClient.fromProvider(new AnchorProvider(this.conn, new Wallet(this.kp), { commitment: "confirmed" }), PROGRAM_ID, COLLATERAL);
  state = loadState();
  prices: Partial<Record<Asset, PythPrice>> = {};

  get me() {
    return this.kp.publicKey;
  }

  async balances() {
    const lamports = await this.conn.getBalance(this.me);
    const usdc = await this.conn
      .getTokenAccountBalance(getAssociatedTokenAddressSync(COLLATERAL, this.me))
      .then((b) => Number(b.value.uiAmount ?? 0))
      .catch(() => 0);
    return { sol: lamports / LAMPORTS_PER_SOL, usdc };
  }

  lastFaucet = 0;
  async tryFaucet() {
    if (!IS_MUSDC) return;
    if (Date.now() - this.lastFaucet < 10 * 60_000) return; // 1 claim / wallet / hour; ask at most every 10 min
    this.lastFaucet = Date.now();
    try {
      const res = await fetch(`${PM_AMM_APP}/api/faucet`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: this.me.toBase58() }),
      });
      const body = (await res.json()) as { error?: string; amount?: number; sol?: number };
      log(res.ok ? `faucet: +${body.amount} mUSDC, +${body.sol ?? 0} SOL` : `faucet: ${body.error}`);
    } catch (e) {
      log("faucet unreachable", (e as Error).message);
    }
  }

  async sample() {
    this.prices = await readPyth(this.conn, Object.values(ASSETS));
    const t = now();
    for (const [a, p] of Object.entries(this.prices) as [Asset, PythPrice][]) {
      const arr = (this.state.samples[a] ??= []);
      if (!arr.length || arr[arr.length - 1].t !== p.publishTime) arr.push({ t: p.publishTime, p: p.price });
      // keep 3 hours
      while (arr.length && arr[0].t < t - 3 * 3600) arr.shift();
    }
  }

  vol(a: Asset): number {
    const s = this.state.samples[a] ?? [];
    const span = s.length > 1 ? s[s.length - 1].t - s[0].t : 0;
    return blendedVol(realisedVol(s), ASSETS[a].defaultVol, span);
  }

  nextExpiry(): number {
    if (MIN_SECS > 0) {
      // rehearsal mode: one expiry at a time, MIN_SECS out (rounded to the minute)
      const open = this.state.markets.find((m) => !m.resolved && m.endTs > now());
      return open ? open.endTs : Math.ceil((now() + MIN_SECS) / 60) * 60;
    }
    const grid = ROUND_MINS * 60;
    let e = Math.ceil(now() / grid) * grid;
    while (e - now() < LEAD_MINS * 60) e += grid;
    return e;
  }

  // ---- 2. list ----
  async list() {
    const endTs = this.nextExpiry();
    for (const { asset, n } of LADDERS) {
      if (this.state.markets.some((m) => m.asset === asset && m.endTs === endTs)) continue;
      const p = this.prices[asset];
      if (!p || now() - p.publishTime > 120) {
        log(`skip ${asset}: Pyth price stale or missing`);
        continue;
      }
      const bal = await this.balances();
      if (bal.sol < 0.06 || bal.usdc < DEPOSIT) {
        log(`skip listing ${asset}: low funds (${bal.sol.toFixed(3)} SOL, ${bal.usdc} ${UNIT})`);
        if (bal.usdc < DEPOSIT) await this.tryFaucet();
        return;
      }
      const vol = this.vol(asset);
      const tau = endTs - now();
      const strikes = ladder(p.price, vol, tau, ASSETS[asset].tick, TARGETS[n] ?? TARGETS[3]);
      for (const strike of strikes) {
        const fair = fairYes(p.price, strike, vol, tau);
        try {
          await this.listOne(asset, strike, endTs, p, vol, fair);
        } catch (e) {
          log(`list ${asset} ${strike} failed:`, (e as Error).message);
        }
      }
    }
  }

  async listOne(asset: Asset, strike: number, endTs: number, p: PythPrice, vol: number, fair: number) {
    const id = randomInt(0, 2 ** 48);
    const market = this.client.marketPda(id);
    const name = marketName({ asset, strike, endTs });
    const listing = {
      v: "strikeline-list/1",
      a: asset,
      k: strike,
      end: endTs,
      spot: +p.price.toFixed(6),
      vol: +vol.toFixed(4),
      fair: +fair.toFixed(4),
      pt: p.publishTime,
      slot: p.postedSlot,
      feed: p.account,
    };
    const ixs = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      await this.client.ix.initializeMarket({ authority: this.me, marketId: id, endTs, name, initialPriceBps: toBps(fair) }),
      createAssociatedTokenAccountIdempotentInstruction(this.me, getAssociatedTokenAddressSync(COLLATERAL, this.me), this.me, COLLATERAL),
      await this.client.ix.depositLiquidity({ signer: this.me, market, amount: new BN(Math.round(DEPOSIT * 1e6)) }),
      memoIx(this.me, JSON.stringify(listing)),
    ];
    const sig = await this.client.sendIxs(ixs);
    this.state.markets.push({
      pda: market.toBase58(),
      id,
      asset,
      strike,
      endTs,
      listed: { spot: p.price, vol, fair, pt: p.publishTime, slot: p.postedSlot, sig, ts: now() },
      nudges: [],
    });
    saveState(this.state);
    log(`LISTED ${name}  fair ${(fair * 100).toFixed(1)}%  σ ${(vol * 100).toFixed(0)}%  ${market.toBase58()}  ${sig}`);
  }

  // ---- 3. nudge ----
  async nudge(open: TrackedMarket[], accounts: Map<string, MarketAccount>) {
    for (const t of open) {
      const m = accounts.get(t.pda);
      const p = this.prices[t.asset];
      if (!m || !p || m.resolved) continue;
      const s = marketState(m);
      if (s.secondsLeft < 300) continue; // leave the last 5 minutes to traders
      const fair = fairYes(p.price, t.strike, this.vol(t.asset), s.secondsLeft);
      const gap = fair - s.price;
      if (Math.abs(gap) < NUDGE_EDGE) continue;
      const dir = gap > 0 ? "usdcToYes" : "usdcToNo";
      // move halfway to fair, at most NUDGE_MAX
      const target = s.price + gap / 2;
      let lo = 0, hi = NUDGE_MAX * 1e6;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        const after = priceAfterBuy(m, dir, mid);
        if (dir === "usdcToYes" ? after < target : after > target) lo = mid;
        else hi = mid;
      }
      const amount = Math.floor(lo);
      if (amount < 1e6) continue;
      try {
        const q = quoteSwap(m, dir, amount);
        const sig = await this.client.send.swap(new PublicKey(t.pda), dir, amount, minOutput(q, 150));
        const to = priceAfterBuy(m, dir, amount);
        t.nudges.push({ ts: now(), dir, usdc: amount / 1e6, from: s.price, to, fair, sig });
        saveState(this.state);
        log(`NUDGE ${t.asset}>${t.strike}: pool ${(s.price * 100).toFixed(1)}% → ${(to * 100).toFixed(1)}% (fair ${(fair * 100).toFixed(1)}%) with ${(amount / 1e6).toFixed(2)} ${UNIT}`);
      } catch (e) {
        log(`nudge ${t.pda} failed:`, (e as Error).message);
      }
    }
  }

  // ---- 4. resolve ----
  async resolve(due: TrackedMarket[], accounts: Map<string, MarketAccount>) {
    for (const t of due) {
      const m = accounts.get(t.pda);
      if (!m) continue;
      if (m.resolved) {
        if (!t.resolved) log(`${t.pda} already resolved on-chain (side ${m.winningSide})`);
        continue;
      }
      const p = this.prices[t.asset];
      if (!p || p.publishTime < t.endTs) continue; // wait for the first post-expiry Pyth price
      const side = settle(p.price, t.strike);
      const receipt: Receipt = {
        v: "strikeline/1",
        m: t.pda,
        a: t.asset,
        k: t.strike,
        end: t.endTs,
        px: +p.price.toFixed(8),
        conf: +p.conf.toFixed(8),
        pt: p.publishTime,
        slot: p.postedSlot,
        feed: p.account,
        side,
        late: p.publishTime - t.endTs > 60,
      };
      try {
        const sig = await this.client.sendIxs([
          await this.client.ix.resolveMarket({ signer: this.me, market: new PublicKey(t.pda), side }),
          memoIx(this.me, encodeReceipt(receipt)),
        ]);
        t.resolved = { ...receipt, sig };
        saveState(this.state);
        log(`RESOLVED ${t.asset} > ${t.strike}: Pyth ${p.price.toFixed(4)} @ ${new Date(p.publishTime * 1000).toISOString()} → ${side.toUpperCase()}  ${sig}`);
      } catch (e) {
        log(`resolve ${t.pda} failed:`, (e as Error).message);
      }
    }
  }

  // ---- 5. recycle (post-resolution LP path: claim_lp_residuals -> claim_winnings) ----
  async recycle(done: TrackedMarket[]) {
    for (const t of done) {
      const market = new PublicKey(t.pda);
      // withdraw_liquidity is rejected after resolution. L_eff = L0*sqrt(T-t) is ~0 at expiry, so the
      // pool has already paid its value out as LP residuals: claim them, then redeem the winning side.
      try {
        await this.client.send.claimLpResiduals(market);
      } catch {
        /* nothing to claim */
      }
      try {
        await this.client.send.claimWinnings(market);
      } catch {
        /* no winning tokens */
      }
      t.recycled = true;
      saveState(this.state);
      log(`recycled ${t.asset} > ${t.strike}`);
    }
  }

  async pass() {
    await this.sample();
    const ts = now();
    const pdas = this.state.markets.filter((m) => !m.recycled).map((m) => new PublicKey(m.pda));
    const ns = this.client.program.account as unknown as { market: { fetchMultiple(a: PublicKey[]): Promise<(MarketAccount | null)[]> } };
    const accs = pdas.length ? await ns.market.fetchMultiple(pdas) : [];
    const byPda = new Map<string, MarketAccount>();
    accs.forEach((a, i) => a && byPda.set(pdas[i].toBase58(), a));

    const live = this.state.markets.filter((m) => !m.recycled);
    await this.resolve(live.filter((m) => m.endTs <= ts && !m.resolved), byPda);
    await this.recycle(live.filter((m) => m.resolved && !m.recycled));
    if (NUDGE) await this.nudge(live.filter((m) => m.endTs > ts), byPda);
    await this.list();
    saveState(this.state);
  }

  async run() {
    log(`keeper ${this.me.toBase58()} on ${RPC}`);
    const b = await this.balances();
    log(`balance ${b.sol.toFixed(3)} SOL · ${b.usdc} ${UNIT} · ladders ${LADDERS.map((l) => `${l.asset}x${l.n}`).join(" ")} · expiry grid ${ROUND_MINS} min`);
    if (b.usdc < DEPOSIT) await this.tryFaucet();
    for (;;) {
      try {
        await this.pass();
      } catch (e) {
        log("pass failed:", (e as Error).message);
      }
      if (ONCE) break;
      // poll faster around expiries so settlement uses the first post-expiry price
      const soon = this.state.markets.some((m) => !m.resolved && Math.abs(m.endTs - now()) < 90);
      await sleep((soon ? 3 : LOOP_SECS) * 1000);
    }
  }
}

// rebuild tracked markets from chain if the state file was lost
export async function adopt(k: Keeper) {
  const all = await k.client.program.account.market.all([{ memcmp: { offset: 8, bytes: k.me.toBase58() } }]);
  for (const { publicKey, account } of all) {
    const a = account as unknown as MarketAccount;
    const spec = parseName(decodeName(a.name as unknown as number[]), a.endTs.toNumber());
    if (!spec || k.state.markets.some((m) => m.pda === publicKey.toBase58())) continue;
    k.state.markets.push({
      pda: publicKey.toBase58(),
      id: a.marketId.toNumber(),
      asset: spec.asset,
      strike: spec.strike,
      endTs: spec.endTs,
      listed: { spot: 0, vol: 0, fair: a.initialPriceBps / 10_000, pt: 0, slot: 0, sig: "", ts: a.startTs.toNumber() },
      nudges: [],
    });
  }
}

if (require.main === module) {
  const k = new Keeper();
  void (process.argv.includes("--adopt") ? adopt(k).then(() => saveState(k.state)) : Promise.resolve()).then(() => k.run());
}
