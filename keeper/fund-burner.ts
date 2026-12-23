/** Rehearsal only: send a burner wallet test collateral (minted by the keeper) and a little devnet SOL. */
import fs from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { DEVNET_RPC } from "../shared/config";

(async () => {
  const [to, mintArg] = process.argv.slice(2);
  const mint = new PublicKey(mintArg ?? process.env.COLLATERAL_MINT!);
  const conn = new Connection(DEVNET_RPC, "confirmed");
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync("devnet-wallet.json", "utf8"))));
  const dest = new PublicKey(to);
  const ata = await getOrCreateAssociatedTokenAccount(conn, kp, mint, dest);
  await mintTo(conn, kp, mint, ata.address, kp, 1_000n * 1_000_000n);
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: dest, lamports: 0.05 * LAMPORTS_PER_SOL })), [kp]);
  console.log(`sent 1000 test collateral + 0.05 SOL to ${to}`);
})().catch(console.error);
