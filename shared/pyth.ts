import { Connection, PublicKey } from "@solana/web3.js";
import { ASSET_LIST, type Asset, type AssetConfig } from "./config";

/** One decoded Pyth `PriceUpdateV2` account (pyth-solana-receiver). */
export interface PythPrice {
  asset: Asset;
  account: string;
  feedId: string;
  price: number;
  conf: number;
  /** Unix seconds at which Pyth publishers produced this price. */
  publishTime: number;
  /** Solana slot at which the update was posted. */
  postedSlot: number;
  /** "full" = Wormhole-verified by all guardians required. */
  verification: "full" | "partial";
}

/**
 * Layout: 8 discriminator · 32 write_authority · verification_level (enum: 0 Partial{u8}, 1 Full)
 * · PriceFeedMessage { feed_id[32], price i64, conf u64, exponent i32, publish_time i64,
 *   prev_publish_time i64, ema_price i64, ema_conf u64 } · posted_slot u64
 */
export function decodePriceUpdateV2(data: Uint8Array, asset: Asset, account: string): PythPrice {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8 + 32;
  const level = data[o];
  o += level === 0 ? 2 : 1;
  const feedId = Array.from(data.slice(o, o + 32), (b) => b.toString(16).padStart(2, "0")).join("");
  o += 32;
  const rawPrice = view.getBigInt64(o, true);
  o += 8;
  const rawConf = view.getBigUint64(o, true);
  o += 8;
  const expo = view.getInt32(o, true);
  o += 4;
  const publishTime = Number(view.getBigInt64(o, true));
  o += 8 + 8 + 8 + 8; // publish_time read; skip prev_publish_time, ema_price, ema_conf
  const postedSlot = Number(view.getBigUint64(o, true));
  const scale = 10 ** expo;
  return {
    asset,
    account,
    feedId,
    price: Number(rawPrice) * scale,
    conf: Number(rawConf) * scale,
    publishTime,
    postedSlot,
    verification: level === 1 ? "full" : "partial",
  };
}

/** Read every configured feed in ONE RPC call. Checks the feed id matches the config. */
export async function readPyth(
  connection: Connection,
  assets: AssetConfig[] = ASSET_LIST,
): Promise<Partial<Record<Asset, PythPrice>>> {
  const infos = await connection.getMultipleAccountsInfo(assets.map((a) => a.pythAccount));
  const out: Partial<Record<Asset, PythPrice>> = {};
  infos.forEach((info, i) => {
    const cfg = assets[i];
    if (!info) return;
    const p = decodePriceUpdateV2(info.data, cfg.asset, cfg.pythAccount.toBase58());
    if (p.feedId !== cfg.feedId) throw new Error(`feed id mismatch for ${cfg.asset}: ${p.feedId}`);
    out[cfg.asset] = p;
  });
  return out;
}

export const pythAccountKey = (cfg: AssetConfig) => new PublicKey(cfg.pythAccount);
