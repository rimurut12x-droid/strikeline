import type { Asset } from "./config";
import { ASSETS } from "./config";

/**
 * On-chain market names (1..64 bytes) carry everything a reader needs, so the
 * app can rebuild the whole board from the chain alone:
 *   "SOL above $61.50 at 06:30 UTC Dec 07 · Strikeline"
 */
export interface StrikeSpec {
  asset: Asset;
  strike: number;
  endTs: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const NAME_TAG = "Strikeline";

export function fmtStrike(asset: Asset, strike: number): string {
  const dp = ASSETS[asset].dp;
  return strike.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp, useGrouping: false });
}

export function fmtUtc(endTs: number): string {
  const d = new Date(endTs * 1000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm} UTC ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function marketName(s: StrikeSpec): string {
  const name = `${s.asset} above $${fmtStrike(s.asset, s.strike)} at ${fmtUtc(s.endTs)} · ${NAME_TAG}`;
  if (new TextEncoder().encode(name).length > 64) throw new Error(`name too long: ${name}`);
  return name;
}

const RE = /^(SOL|BTC|ETH) above \$([0-9.]+) at (\d{2}):(\d{2}) UTC [A-Z][a-z]{2} \d{2} · Strikeline$/;

/** Parse a market name; `endTs` comes from the market account (the name only shows it). */
export function parseName(name: string, endTs: number): StrikeSpec | null {
  const m = RE.exec(name);
  if (!m) return null;
  return { asset: m[1] as Asset, strike: Number(m[2]), endTs };
}

export function decodeName(bytes: number[] | Uint8Array): string {
  const arr = Uint8Array.from(bytes);
  let end = arr.indexOf(0);
  if (end < 0) end = arr.length;
  return new TextDecoder().decode(arr.slice(0, end));
}
