import { PublicKey } from "@solana/web3.js";

/** Solana devnet. The pm-AMM program has the same id on mainnet: never point this at mainnet. */
export const DEVNET_RPC = "https://api.devnet.solana.com";
export const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
export const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"); // devnet mUSDC, 6 dp
export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const PM_AMM_APP = "https://pm-amm-devnet.vercel.app";

export type Asset = "SOL" | "BTC" | "ETH";

export interface AssetConfig {
  asset: Asset;
  /** Pyth sponsored PriceUpdateV2 account (push oracle). Same address on devnet and mainnet. */
  pythAccount: PublicKey;
  /** Pyth price feed id (hex). */
  feedId: string;
  /** Annualised volatility used until the keeper has sampled enough prices itself. */
  defaultVol: number;
  /** Strikes are rounded to this tick. */
  tick: number;
  /** Decimals shown in market names. */
  dp: number;
}

export const ASSETS: Record<Asset, AssetConfig> = {
  SOL: {
    asset: "SOL",
    pythAccount: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    defaultVol: 0.7,
    tick: 0.25,
    dp: 2,
  },
  BTC: {
    asset: "BTC",
    pythAccount: new PublicKey("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo"),
    feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    defaultVol: 0.5,
    tick: 50,
    dp: 0,
  },
  ETH: {
    asset: "ETH",
    pythAccount: new PublicKey("42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC"),
    feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    defaultVol: 0.65,
    tick: 5,
    dp: 0,
  },
};

export const ASSET_LIST = Object.values(ASSETS);
