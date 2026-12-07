import { capitalPhi, phiInv } from "@pm-amm/sdk/math";

export const YEAR_SECS = 365 * 24 * 3600;

/**
 * Fair probability that the price ends ABOVE `strike` after `secsLeft`.
 *
 * This is exactly the pm-AMM's own modelling assumption (Moallemi & Robinson, 2024):
 * the outcome is "a Gaussian score ends above zero". For a strike market the score is
 * ln(S_T / K), a random walk with variance sigma^2 * tau, so
 *     P(YES) = Phi( ln(S/K) / (sigma * sqrt(tau)) )
 * (zero drift; over minutes to hours the drift term is noise).
 */
export function fairYes(spot: number, strike: number, annualVol: number, secsLeft: number): number {
  if (secsLeft <= 0) return spot > strike ? 1 : 0;
  const sd = annualVol * Math.sqrt(secsLeft / YEAR_SECS);
  if (sd <= 0) return spot > strike ? 1 : 0;
  return capitalPhi(Math.log(spot / strike) / sd);
}

/** The strike whose fair YES probability is `prob` (inverse of fairYes). */
export function strikeForProb(spot: number, prob: number, annualVol: number, secsLeft: number): number {
  const sd = annualVol * Math.sqrt(secsLeft / YEAR_SECS);
  return spot * Math.exp(-phiInv(prob) * sd);
}

export function roundToTick(x: number, tick: number): number {
  return Math.round(x / tick) * tick;
}

/** Fair probability as the pm-AMM's initialPriceBps (on-chain range 100..9900). */
export function toBps(p: number): number {
  return Math.max(100, Math.min(9900, Math.round(p * 10_000)));
}

/**
 * Strike ladder around spot: one strike per target probability, rounded to the
 * asset tick and de-duplicated. Default targets give an in/at/out-of-the-money trio.
 */
export function ladder(
  spot: number,
  annualVol: number,
  secsLeft: number,
  tick: number,
  targets: number[] = [0.75, 0.5, 0.25],
): number[] {
  const ks = targets.map((p) => roundToTick(strikeForProb(spot, p, annualVol, secsLeft), tick));
  return [...new Set(ks.map((k) => +k.toFixed(8)))].sort((a, b) => a - b);
}

/**
 * Realised volatility from (time, price) samples, annualised.
 * Uses log returns scaled by their own time step, so uneven sampling is fine.
 * Returns null until there are enough samples to say anything.
 */
export function realisedVol(samples: { t: number; p: number }[], minSamples = 30): number | null {
  if (samples.length < minSamples) return null;
  let sumSq = 0;
  let sumDt = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    if (dt <= 0) continue;
    const r = Math.log(samples[i].p / samples[i - 1].p);
    sumSq += r * r;
    sumDt += dt;
  }
  if (sumDt <= 0) return null;
  return Math.sqrt((sumSq / sumDt) * YEAR_SECS);
}

/**
 * Blend the sampled vol with the default until the sample covers an hour,
 * and keep it inside sane bounds so one bad print cannot price a market at 1%.
 */
export function blendedVol(sampled: number | null, defaultVol: number, sampleSecs: number): number {
  if (sampled == null) return defaultVol;
  const w = Math.min(1, sampleSecs / 3600);
  const v = w * sampled + (1 - w) * defaultVol;
  return Math.max(0.15, Math.min(2.5, v));
}
