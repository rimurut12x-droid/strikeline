/** Make a burner keypair for scripted demos: writes the base58 secret to the given file, prints the pubkey. */
import fs from "node:fs";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

const file = process.argv[2] ?? "data/video-burner.txt";
const kp = Keypair.generate();
fs.writeFileSync(file, bs58.encode(kp.secretKey));
console.log(kp.publicKey.toBase58());
