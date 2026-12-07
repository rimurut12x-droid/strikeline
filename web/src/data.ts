import { Connection, PublicKey } from "@solana/web3.js";
import { PmAmmClient, type MarketAccount } from "@pm-amm/sdk";
import { ASSETS, ASSET_LIST, type Asset, PROGRAM_ID, USDC_MINT } from "../../shared/config";
import { readPyth, type PythPrice } from "../../shared/pyth";
import { decodeName, parseName } from "../../shared/names";
import { decodeReceipt, type Receipt } from "../../shared/receipt";
import { marketState, type MarketState } from "../../shared/pm-amm-helpers";

/** The keeper wallet that lists and settles every Strikeline market. */
/** Collateral the burner holds: devnet mUSDC, or a rehearsal mint via VITE_COLLATERAL. */
export const COLLATERAL = new PublicKey(import.meta.env.VITE_COLLATERAL ?? USDC_MINT.toBase58());

export const KEEPER = new PublicKey(import.meta.env.VITE_KEEPER ?? "356ok8L7rUR96RP4qWtp579XQfvVnEJqYbW5MTnTQx77");

export interface Listing {
  spot: number;
  vol: number;
  fair: number;
  pt: number;
  slot: number;
  sig: string;
}

export interface BoardMarket {
  pda: PublicKey;
  key: string;
  account: MarketAccount;
  asset: Asset;
  strike: number;
  endTs: number;
  name: string;
  state: MarketState;
  tradable: boolean; // collateral is devnet mUSDC (burners hold mUSDC)
  receipt?: Receipt & { sig: string };
  listing?: Listing;
}

export async function fetchBoard(client: PmAmmClient): Promise<BoardMarket[]> {
  const all = await client.program.account.market.all([{ memcmp: { offset: 8, bytes: KEEPER.toBase58() } }]);
  const out: BoardMarket[] = [];
  for (const { publicKey, account } of all) {
    const a = account as unknown as MarketAccount;
    const name = decodeName(a.name as unknown as number[]);
    const spec = parseName(name, a.endTs.toNumber());
    if (!spec) continue;
    out.push({
      pda: publicKey,
      key: publicKey.toBase58(),
      account: a,
      asset: spec.asset,
      strike: spec.strike,
      endTs: spec.endTs,
      name,
      state: marketState(a),
      tradable: a.collateralMint.equals(COLLATERAL),
    });
  }
  return out.sort((x, y) => x.endTs - y.endTs || x.asset.localeCompare(y.asset) || x.strike - y.strike);
}

export async function fetchPyth(connection: Connection): Promise<Partial<Record<Asset, PythPrice>>> {
  return readPyth(connection, ASSET_LIST);
}

// ---- memos (listing + settlement receipts), cached forever: they never change ----

const CACHE = "strikeline-memos-v1";
type MemoCache = Record<string, { receipt?: Receipt & { sig: string }; listing?: Listing; scannedResolved?: boolean }>;
const loadCache = (): MemoCache => {
  try {
    return JSON.parse(localStorage.getItem(CACHE) ?? "{}");
  } catch {
    return {};
  }
};
const saveCache = (c: MemoCache) => localStorage.setItem(CACHE, JSON.stringify(c));

function memoFromLogs(logs: string[] | null | undefined): string[] {
  return (logs ?? []).filter((l) => l.startsWith("Program log: Memo")).map((l) => l.replace(/^Program log: Memo \(len \d+\): /, ""));
}

function parseListing(memo: string, sig: string): Listing | null {
  try {
    const j = JSON.parse(JSON.parse(memo)); // log line is a JSON-quoted string
    if (j.v !== "strikeline-list/1") return null;
    return { spot: j.spot, vol: j.vol, fair: j.fair, pt: j.pt, slot: j.slot, sig };
  } catch {
    return null;
  }
}

/**
 * Attach listing memos and settlement receipts by reading each market's transactions.
 * Only markets we have not scanned yet hit the RPC; results are cached in localStorage.
 */
export async function attachMemos(connection: Connection, markets: BoardMarket[], max = 16): Promise<void> {
  const cache = loadCache();
  // only what the page shows: open markets + the 12 most recent settlements
  const resolvedRecent = new Set(markets.filter((m) => m.state.resolved).sort((a, b) => b.endTs - a.endTs).slice(0, 12).map((m) => m.key));
  const todo = markets
    .filter((m) => !m.state.resolved || resolvedRecent.has(m.key))
    .filter((m) => {
      const c = cache[m.key];
      if (!c) return true;
      if (m.state.resolved && !c.scannedResolved) return true;
      return false;
    })
    .sort((a, b) => Number(a.state.resolved) - Number(b.state.resolved) || b.endTs - a.endTs)
    .slice(0, max);
  for (const m of todo) {
    if (max === 0) break;
    try {
      const sigs = (await connection.getSignaturesForAddress(m.pda, { limit: 100 })).filter((s) => !s.err);
      // newest first: the listing is the oldest signature, the resolve tx is at/after endTs.
      // Skip the nudges and trades in between.
      const pick = new Set<string>();
      const entry0 = cache[m.key];
      if (!entry0?.listing && sigs.length) pick.add(sigs[sigs.length - 1].signature);
      if (m.state.resolved) sigs.filter((s) => (s.blockTime ?? 0) >= m.endTs).slice(-4).forEach((s) => pick.add(s.signature));
      const ok = [...pick];
      const txs = await connection.getTransactions(ok, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
      const entry = (cache[m.key] ??= {});
      txs.forEach((tx, i) => {
        for (const memo of memoFromLogs(tx?.meta?.logMessages)) {
          const r = decodeReceipt(memo);
          if (r) entry.receipt = { ...r, sig: ok[i] };
          const l = parseListing(memo, ok[i]);
          if (l) entry.listing = l;
        }
      });
      if (m.state.resolved) entry.scannedResolved = true;
      saveCache(cache);
    } catch {
      // rate-limited: back off a little, the next poll retries this market
      await new Promise((r) => setTimeout(r, 1500));
    }
    await new Promise((r) => setTimeout(r, 250)); // stay under the public devnet RPC limit
  }
  for (const m of markets) {
    const c = cache[m.key];
    if (c?.receipt) m.receipt = c.receipt;
    if (c?.listing) m.listing = c.listing;
  }
}

export const assetCfg = (a: Asset) => ASSETS[a];
export const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`;
export const solscanAcc = (a: string) => `https://solscan.io/account/${a}?cluster=devnet`;
export { PROGRAM_ID };
