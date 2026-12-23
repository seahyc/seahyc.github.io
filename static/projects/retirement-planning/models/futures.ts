import type { PlanData, PlanRunResult, ProfileData } from "../types.js";
import { hashSeed, lognormalMultiplier, mulberry32, normal, type Rng } from "./rng.js";

// Per-year conditional probability of dying before next row, from the cumulative
// survival column.
//
// RESOLVED (was KNOWN DIVERGENCE): the survival column and result.medianAge now come
// from ONE reconciled mortality model. cashflow.ts calibrates the baseline curve so its
// median matches the SingStat remaining-years table, applies riskMultiplier in hazard
// form (per-year qx·m, not survival**m), and derives medianAge/p75/p90/modalAge from
// that same adjusted column. So the survival-curve median and result.medianAge agree
// (within rounding), and the sampled futures median death tracks medianAge — the
// verify-futures cross-check enforces this. This engine still anchors on the survival
// column it samples from; that column is now consistent with medianAge by construction.
export function deriveHazards(rows: PlanRunResult["rows"]): number[] {
  return rows.map((row, i) => {
    if (i === rows.length - 1) return 1;
    const s0 = row.survival;
    const s1 = rows[i + 1]?.survival ?? 0;
    if (s0 <= 0) return 1;
    return Math.min(1, Math.max(0, 1 - s1 / s0));
  });
}

// Walks the hazard ladder; returns the age at the row in which death occurs.
export function sampleDeathAge(hazards: number[], rows: PlanRunResult["rows"], rng: Rng): number {
  const last = rows[rows.length - 1];
  for (let i = 0; i < hazards.length; i += 1) {
    if (rng() < (hazards[i] ?? 1)) return rows[i]?.age ?? last?.age ?? 0;
  }
  return last?.age ?? 0;
}

// Pinned seed: the same person always meets the same futures (spec §4). The seed
// depends on who she is, not on the choices being compared or the spending level, so
// two strategies differ only by what they do in each future: "82 of 100" against
// "75 of 100" is then a real difference, not two different sets of dice.
export function defaultSeed(profile: ProfileData, plan: PlanData): number {
  void plan;
  return hashSeed(JSON.stringify([profile.birthDate, profile.sex]));
}

export interface FuturesOptions {
  paths?: number;
  seed?: number;
}

export type RedCause = "medical" | "longevity" | "market";

export interface RedFuture {
  deathAge: number;
  breachAge: number;
  minLiquid: number;
  cause: RedCause;
}

export interface FutureBand {
  age: number;
  p10: number;
  p50: number;
  p90: number;
}

export interface SamplePath {
  deathAge: number;
  ok: boolean;
  points: Array<{ age: number; liquid: number }>;
}

export interface FuturesSummary {
  paths: number;
  seed: number;
  okCount: number;
  okOf100: number;
  medianDeathAge: number;
  redFutures: RedFuture[];
  bands: FutureBand[];
  samplePaths: SamplePath[];
}

// What we perturb (and what we never touch): CPF LIFE payouts are guaranteed and
// stay deterministic; uncertainty enters through lifespan, medical out-of-pocket,
// and market deviation around the ledger's baked-in 2% assumption (cashflow.ts:37).
const MARKET_MEAN = 0.02;
const MARKET_SD = 0.1;
const MEDICAL_SIGMA = 0.45;
const SHOCK_FLAG_MULTIPLIER = 2;
const MIN_BAND_PATHS = 20;
const MAX_SAMPLE_PATHS = 100;

export function simulateFutures(
  result: PlanRunResult,
  profile: ProfileData,
  plan: PlanData,
  options: FuturesOptions = {}
): FuturesSummary {
  const paths = options.paths ?? 1000;
  const seed = options.seed ?? defaultSeed(profile, plan);
  const rng = mulberry32(seed);
  const rows = result.rows;
  const hazards = deriveHazards(rows);
  const marketBase = (profile.marketAssets || 0) + (profile.cpfInvestments || 0);

  // Plain number columns: the per-path loop below runs paths x years times, and reading
  // the wide row objects there costs far more than the arithmetic.
  const n = rows.length;
  const ages = rows.map((row) => row.age);
  const medicalCash = rows.map((row) => row.medicalCash);
  const anchorLiquid = rows.map((row) => row.liquidAssets);
  const floor = rows.map((row) => row.emergencyMinimum);
  const lastAge = ages[n - 1] ?? 0;

  const liquidByYear: number[][] = rows.map(() => []);
  const redFutures: RedFuture[] = [];
  const samplePaths: SamplePath[] = [];
  const deathAges: number[] = [];
  let okCount = 0;

  for (let p = 0; p < paths; p += 1) {
    let deathAge = lastAge;
    for (let i = 0; i < n; i += 1) {
      if (rng() < (hazards[i] ?? 1)) {
        deathAge = ages[i] ?? lastAge;
        break;
      }
    }
    deathAges.push(deathAge);
    // Re-anchor on the deterministic, now-draining liquidAssets (cashflow.ts threads
    // net cashflow into each row). The income−spend drain therefore lives entirely in
    // rows[y].liquidAssets; here we add ONLY the stochastic deviations around it —
    // medical out-of-pocket above/below its expected cash, and market deviation
    // around the ledger's baked-in 2% — so consumption is never double-counted.
    let cumDelta = 0;
    let breachAge: number | null = null;
    let minLiquid = anchorLiquid[0] ?? 0;
    let medicalShockAtBreach = false;
    const keepPoints = samplePaths.length < MAX_SAMPLE_PATHS;
    const points: Array<{ age: number; liquid: number }> = [];

    for (let y = 0; y < n; y += 1) {
      const age = ages[y] as number;
      if (age > deathAge) break;
      const expectedMedical = medicalCash[y] as number;
      const medicalDraw = expectedMedical * lognormalMultiplier(rng, MEDICAL_SIGMA);
      const marketDelta = marketBase * (normal(rng, MARKET_MEAN, MARKET_SD) - MARKET_MEAN);
      // The anchor already drains the deterministic medicalCash (via netAnnual). The
      // stochastic adjustment REPLACES that with the actual medicalDraw:
      // contribution = −medicalDraw − (−medicalCash) = (medicalCash − medicalDraw). A
      // shock (medicalDraw > medicalCash) therefore lowers liquid, as it must — never
      // double-counting or inverting the drain.
      cumDelta += (expectedMedical - medicalDraw) + marketDelta;
      const liquid = (anchorLiquid[y] as number) + cumDelta;
      if (keepPoints) points.push({ age, liquid });
      (liquidByYear[y] as number[]).push(liquid);
      if (liquid < minLiquid) minLiquid = liquid;
      if (breachAge === null && liquid < (floor[y] as number)) {
        breachAge = age;
        medicalShockAtBreach = medicalDraw > expectedMedical * SHOCK_FLAG_MULTIPLIER;
      }
    }

    const ok = breachAge === null;
    if (ok) {
      okCount += 1;
    } else {
      const cause: RedCause = medicalShockAtBreach
        ? "medical"
        : deathAge > result.medianAge + 5
          ? "longevity"
          : "market";
      redFutures.push({ deathAge, breachAge: breachAge as number, minLiquid, cause });
    }
    if (keepPoints) samplePaths.push({ deathAge, ok, points });
  }

  const bands: FutureBand[] = [];
  for (let y = 0; y < rows.length; y += 1) {
    const alive = liquidByYear[y] ?? [];
    if (alive.length < MIN_BAND_PATHS) break;
    const sorted = [...alive].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
    bands.push({ age: rows[y]?.age ?? 0, p10: at(0.1), p50: at(0.5), p90: at(0.9) });
  }

  const sortedDeaths = [...deathAges].sort((a, b) => a - b);

  return {
    paths,
    seed,
    okCount,
    okOf100: Math.round((okCount / paths) * 100),
    medianDeathAge: sortedDeaths[Math.floor(sortedDeaths.length / 2)] ?? 0,
    redFutures,
    bands,
    samplePaths,
  };
}
