# Submission: Strikeline

Hackathon: **Perps and Prediction Markets** (Solana Foundation), hackathons.solana.com
Submissions close: **Tuesday 2026-12-08, 4:00pm ET (21:00 UTC)**. Edits allowed until then.
Main track ($50,000) + sponsor bounty **"Best use of the pm-AMM by PREDICT"** ($1,000).

The submit form needs a sign-in, so the exact field list could not be read in advance. The public rules ask for: project name, description (say what was built during the hackathon), at least one link (GitHub, live demo or video), optional teammates. Fields below cover those plus the usual extras.

---

**Project name**
Strikeline

**One-liner / tagline**
Hourly crypto strike markets on Solana, priced by Pyth, kept honest by a keeper, settled by Pyth with an on-chain receipt. Built on the PREDICT pm-AMM.

**Track / bounties**
Main track (Perps and Prediction Markets). Bounty: Best use of the pm-AMM by PREDICT.

**Links**
- GitHub: https://github.com/rimurut12x-droid/strikeline
- Live demo (devnet, burner wallets, one-tap trading): https://rimurut12x-droid.github.io/strikeline/
- Video: <!-- VIDEO -->

**X / Twitter**
@0xmaxzz

**Description**

"Will SOL be above $62 at 07:00 UTC?" is the most natural prediction market there is, and a short-dated binary option any perps trader understands. Prediction-market AMMs handle it badly in three places: they open it at 50/50 (the first trader takes the free edge), the pool drifts while spot moves, and a human types in the result.

Strikeline closes all three gaps on top of the PREDICT pm-AMM:

1. **Priced at listing.** A keeper reads the Pyth SOL/BTC price straight from its on-chain PriceUpdateV2 account, estimates realised volatility from its own samples, and opens a ladder of strikes (in, at and out of the money) for the next hourly expiry. Each market is seeded at `Φ(ln(S/K) / σ√t)`, which is the pm-AMM's own model: the outcome is a Gaussian score (here `ln(S_T/K)`) ending above zero. A strike market is the case the pm-AMM paper calls optimal. A listing memo (spot, vol, fair odds, Pyth slot) goes in the same transaction.
2. **Kept honest while trading.** Every 15 s the keeper recomputes fair odds. If a pool is more than 4 points off fair (more than the 2% swap fee), it trades half the gap back, sized with an exact port of the pm-AMM curve.
3. **Settled with a receipt.** After expiry the keeper waits for the first Pyth price published at or after the deadline, then sends one transaction with `resolve_market` and a memo holding the price, confidence, publish time, slot and feed account. The app shows every settlement and marks it `✓ matches chain` only when the memo agrees with the market's on-chain winning side. Anyone can re-check the price against the Pyth account at that slot.

The web app rebuilds the whole board from chain data alone (market names encode asset, strike and expiry). Visitors get a burner wallet funded by the PREDICT faucet and trade YES/NO in one tap, see live Pyth prices, fair odds vs pool odds, their positions, and claim winnings after settlement.

**What was built during the hackathon**
Everything in the repo: the Pyth PriceUpdateV2 decoder, the pricing model and strike ladder, the keeper (list / nudge / resolve-with-receipt / recycle), the receipt format, the web app, tests, and the rehearsal tooling. Open-source components used as-is: `@pm-amm/sdk`, and PREDICT's burner-wallet kit and quote helpers (MIT).

**Why Solana**
Settlement needs a cheap, fast chain where the oracle lives on-chain: Pyth posts verified prices to Solana accounts every few seconds, so the keeper reads and resolves on the same cluster with one RPC call and one transaction, for fractions of a cent. Hourly markets only make sense when listing and settling cost nothing.

**Who is the user**
- Perps traders who want a defined-risk view on the next hour ("SOL above $62 at 07:00") without margin or liquidation.
- LPs who want prediction-market fees without being picked off at listing or wiped out at expiry (pm-AMM liquidity decays as √(T−t)).
- Market creators on the pm-AMM, who get a reusable oracle-settlement pattern and pricing code instead of manual resolution.

**How the pm-AMM is used (bounty)**
The pm-AMM is the core: every Strikeline market is a pm-AMM binary market (`initialize_market` with a model-fair `initialPriceBps`, `deposit_liquidity`, `swap`, `resolve_market`, `withdraw_liquidity`, `claim_winnings`). The pricing model is the pm-AMM's own Gaussian-score assumption applied to `ln(S_T/K)`, and the keeper's re-pricing trades are sized with the pm-AMM curve (`priceAfterBuy`, added to the upstream helpers). It tackles two items from PREDICT's open-problem list: oracle resolution (Pyth) and market-making tooling.

**Tech stack**
TypeScript, `@pm-amm/sdk`, `@solana/web3.js`, `@anchor-lang/core`, SPL Memo, Pyth PriceUpdateV2 accounts (push oracle), React + Vite, PREDICT burner wallets. Solana devnet.

**Proof it works (devnet)**
- Keeper wallet: `356ok8L7rUR96RP4qWtp579XQfvVnEJqYbW5MTnTQx77` (https://solscan.io/account/356ok8L7rUR96RP4qWtp579XQfvVnEJqYbW5MTnTQx77?cluster=devnet)
- pm-AMM program: `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`
- Example listing, nudge and settlement transactions: see `docs/evidence.md`.

**Limits (stated in the README)**
The keeper key is still the market authority, because the pm-AMM program has no oracle hook; the receipt makes each settlement checkable, not impossible to fake. Devnet BTC/ETH Pyth feeds update every 1-3 minutes, so those settle on a price published shortly after expiry (flagged `late` if over 60 s).

**Team**
Solo.

**Network / funds**
Devnet only. Play money (mUSDC). No mainnet transactions.
