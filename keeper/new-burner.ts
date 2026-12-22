/** Make a burner keypair for scripted demos: writes the base58 secret to the given file, prints the pubkey. */
import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

const fileArg = process.argv[2] ?? "data/video-burner.txt";
const resolved = path.resolve(fileArg);
const dataDir = path.resolve("data");
if (!resolved.startsWith(dataDir + path.sep) && resolved !== dataDir) {
  throw new Error(`Path "${fileArg}" resolves outside data/ directory`);
}
const file = resolved;
const kp = Keypair.generate();
fs.writeFileSync(file, bs58.encode(kp.secretKey));
console.log(kp.publicKey.toBase58());
