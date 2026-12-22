/** Devnet only: create a 6-dp test collateral mint owned by the keeper wallet and mint to it.
 *  Used to rehearse the full keeper cycle when the mUSDC faucet is capped. */
import fs from "node:fs";
import { Connection, Keypair } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { DEVNET_RPC } from "../shared/config";

(async () => {
  const conn = new Connection(DEVNET_RPC, "confirmed");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync("devnet-wallet.json", "utf8"))));
  const mint = await createMint(conn, kp, kp.publicKey, null, 6);
  const ata = await getOrCreateAssociatedTokenAccount(conn, kp, mint, kp.publicKey);
  await mintTo(conn, kp, mint, ata.address, kp, 10_000n * 1_000_000n);
  console.log(mint.toBase58());
})().catch(console.error);
