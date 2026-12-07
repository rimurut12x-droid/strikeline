import type { Asset } from "./config";

/**
 * Settlement receipt, written as an SPL Memo in the SAME transaction as the
 * pm-AMM `resolve_market` instruction. Anyone can re-check it: read the Pyth
 * account's history at `slot`, compare `px` with the strike, compare `side`
 * with the market's `winningSide`.
 */
export interface Receipt {
  v: "strikeline/1";
  /** market PDA */
  m: string;
  a: Asset;
  /** strike */
  k: number;
  /** market endTs (unix s) */
  end: number;
  /** Pyth price used */
  px: number;
  /** Pyth confidence interval */
  conf: number;
  /** Pyth publish_time of that price (first one at or after `end`) */
  pt: number;
  /** slot at which that price was posted on Solana */
  slot: number;
  /** Pyth PriceUpdateV2 account read */
  feed: string;
  side: "yes" | "no";
  /** true if the keeper only saw the first post-expiry price more than 60 s late */
  late: boolean;
}

export const RECEIPT_PREFIX = "strikeline/1 ";

export function encodeReceipt(r: Receipt): string {
  return RECEIPT_PREFIX + JSON.stringify(r);
}

export function decodeReceipt(memo: string): Receipt | null {
  // getTransaction's log line looks like: Program log: Memo (len 123): "strikeline/1 {...}"
  const i = memo.indexOf(RECEIPT_PREFIX);
  if (i < 0) return null;
  let body = memo.slice(i + RECEIPT_PREFIX.length);
  body = body.replace(/"$/, "").replace(/\\"/g, '"');
  try {
    const r = JSON.parse(body) as Receipt;
    return r.v === "strikeline/1" ? r : null;
  } catch {
    return null;
  }
}

/** The settlement rule, in one place: YES iff the Pyth price is strictly above the strike. */
export function settle(px: number, strike: number): "yes" | "no" {
  return px > strike ? "yes" : "no";
}
