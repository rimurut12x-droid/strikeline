# Strikeline

**Hourly crypto strike markets on Solana: priced by Pyth, kept honest by a keeper, settled by Pyth with an on-chain receipt. Built on the PREDICT pm-AMM.**

> "Will SOL be above $62.00 at 07:00 UTC?" is the most natural prediction market there is. It is also the one most AMMs get wrong: they open it at 50/50, let the first trader pick off the free edge, and then ask a human to type in the answer.

Strikeline fixes all three steps:

| Step | Usual prediction-market AMM | Strikeline |
|---|---|---|
| **List** | seeded at 50% (or a guess) | seeded at model-fair odds `Φ(ln(S/K) / σ√t)` from the live Pyth price, realised vol and time to expiry |
| **Trade** | pool drifts until an arbitrageur shows up | keeper re-prices every 15 s and trades half the gap back when a pool is more than 4 points off fair |
| **Settle** | the creator picks a winner | first Pyth price published at or after expiry decides; price, confidence, publish time and slot are written as a memo **in the same transaction** as `resolve_market` |

Live app (devnet, burner wallets, one-tap trading): https://rimurut12x-droid.github.io/strikeline/

Demo video: <!-- VIDEO -->(link added after upload)

Network: **Solana devnet only.** Play money (mUSDC from the pm-AMM faucet). No mainnet, no real funds.

## Why the pm-AMM is the right curve for this

The pm-AMM (Moallemi & Robinson, Paradigm 2024) assumes the outcome is "a Gaussian score ends above zero", and prices YES at `Φ(score / σ√(T−t))`. For a strike market the score is `ln(S_T / K)`: a random walk, which is exactly the case the paper calls optimal. Its liquidity also decays as `√(T−t)`, so LPs lose value at a constant rate instead of being wiped out at expiry. Strikeline adds the two things the engine leaves open: a **price** to start from and an **oracle** to finish with.

## What is in this repo (all built during the hackathon)

```
shared/            code used by both the keeper and the app
  pyth.ts          decoder for Pyth PriceUpdateV2 accounts (push oracle, read straight from devnet)
  model.ts         fair odds, inverse (strike for a target probability), strike ladder, realised vol
  names.ts         on-chain market names that carry asset/strike/expiry, so the board rebuilds from chain alone
  receipt.ts       settlement receipt format + the one settlement rule (YES iff price > strike)
  pm-amm-helpers.ts upstream PREDICT helpers (exact quotes) + priceAfterBuy() for sizing keeper trades
keeper/
  keeper.ts        list -> nudge -> resolve-with-receipt -> recycle loop
  test-mint.ts     rehearsal: make a 6-dp test collateral mint when the mUSDC faucet is capped
  fund-burner.ts   rehearsal: send a browser burner some of that test collateral
web/               React + Vite app with burner wallets (one-tap trading, no extension)
test/              unit tests (model, names, receipts, real Pyth account bytes)
```

Open-source components used: `@pm-amm/sdk` and the PREDICT burner-wallet kit and quote helpers (MIT), copied in `web/src/burner.ts`, `web/src/useBurnerWallet.ts`, `shared/pm-amm-helpers.ts`.

## How settlement works (and how to check it)

1. A market's `endTs` passes.
2. The keeper polls the Pyth `PriceUpdateV2` account every 3 s around expiry and waits for the first update with `publish_time >= endTs`.
3. It sends ONE transaction with two instructions: pm-AMM `resolve_market(side)` and an SPL Memo:

```json
strikeline/1 {"v":"strikeline/1","m":"<market>","a":"SOL","k":62,"end":1765090800,
 "px":62.0431,"conf":0.0123,"pt":1765090802,"slot":530361234,
 "feed":"7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE","side":"yes","late":false}
```

4. The app reads every resolve transaction, decodes the memo, and shows `✓ matches chain` only if the memo's side equals the market's on-chain `winningSide`.

To verify a settlement yourself, open the receipt transaction, take `feed` and `slot`, and read the Pyth account history at that slot: the price is there, signed by Wormhole guardians (`verification_level = Full`).

Listings work the same way: the `initialize_market` transaction carries a `strikeline-list/1` memo with the spot, vol and fair odds used.

## Run it

Requires Node 20+.

```bash
npm install
npm test                      # 9 unit tests
```

Keeper (devnet). It creates `devnet-wallet.json` on first run (devnet only, git-ignored), then claims mUSDC from the pm-AMM faucet. It needs ~0.05 devnet SOL per market (https://faucet.solana.com).

```bash
npm run keeper
```

| env | default | meaning |
|---|---|---|
| `LADDERS` | `SOL:3,BTC:1` | strikes per asset per expiry (`ETH:1` also works) |
| `ROUND_MINS` / `LEAD_MINS` | `60` / `45` | expiry grid (UTC) and how early to list |
| `DEPOSIT_USDC` | `80` | liquidity per market |
| `NUDGE` / `NUDGE_EDGE` / `NUDGE_MAX_USDC` | `1` / `0.04` / `20` | re-pricing trades |
| `COLLATERAL_MINT` | devnet mUSDC | use a rehearsal mint instead |
| `MIN_SECS` | `0` | rehearsal: list one ladder this many seconds out instead of on the grid |

The keeper refuses any RPC URL containing `mainnet`.

App:

```bash
npm run dev                   # http://localhost:5188
npm run build                 # static site in web/dist
./scripts/publish-pages.sh    # push web/dist to the gh-pages branch
```

Every visitor gets a burner wallet funded by the pm-AMM faucet (1,000 mUSDC + a little SOL). `VITE_KEEPER` points the app at another keeper wallet.

## Rehearsal mode (when the mUSDC faucet is capped)

The pm-AMM program takes the collateral mint per market, so the full cycle can be rehearsed with a private 6-dp mint:

```bash
npx tsx keeper/test-mint.ts                                   # prints MINT
COLLATERAL_MINT=<MINT> MIN_SECS=360 STATE=data/rehearsal-state.json LADDERS=SOL:2,BTC:1 npm run keeper
VITE_COLLATERAL=<MINT> npm run dev
npx tsx keeper/fund-burner.ts <burner pubkey> <MINT>
```

## Limits (honest list)

- **Trust:** the keeper key is still the market authority, because the pm-AMM program has no oracle hook. The receipt makes every settlement checkable after the fact; it does not make a wrong one impossible. A program-level Pyth check is the obvious next step.
- **Feed cadence:** devnet's sponsored Pyth feeds update every few seconds for SOL but every 1-3 minutes for BTC/ETH, so those settle on a price published up to a few minutes after expiry (`late: true` in the receipt when the gap is over 60 s).
- **Volatility:** realised vol from the keeper's own Pyth samples, blended with a default for the first hour and clamped to 15%-250%.
- **Nudging costs the keeper fees** (2% per trade, half of it back to itself as market creator). That is the price of a pool that tracks spot.

## License

MIT
