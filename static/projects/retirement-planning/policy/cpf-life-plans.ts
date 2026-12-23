import type { CpfPlanType, Sex, ProfileData } from "../types.js";

// CPF LIFE payout model, calibrated to the CPF Board's own published table.
//
// Source: "How much CPF payouts can I get every month?" (cpf.gov.sg, read 23 Dec 2026).
// The table is for a MALE member on the STANDARD plan and gives, for a Retirement
// Account (RA) balance at 55, the projected RA at 65 and the monthly payout from 65
// or from 70. What sets a payout is the premium at the moment payouts start, so each
// row is read here as (premium at start age -> monthly payout).
//
// The earlier model interpolated payouts against the balance at 55 and then scaled the
// result. That is only right for a 55-year-old: a 63-year-old with the same balance
// has two years of interest ahead of her, not ten, and gets a much smaller payout.
export interface CpfPayoutAnchor {
  raAt55: number;
  raAt65: number;
  payoutFrom65: number;
  payoutFrom70: number;
}

export const CPF_STANDARD_MALE_TABLE: CpfPayoutAnchor[] = [
  { raAt55: 50000, raAt65: 82400, payoutFrom65: 490, payoutFrom70: 670 },
  { raAt55: 110200, raAt65: 170100, payoutFrom65: 950, payoutFrom70: 1280 },
  { raAt55: 150000, raAt65: 227900, payoutFrom65: 1250, payoutFrom70: 1670 },
  { raAt55: 220400, raAt65: 330100, payoutFrom65: 1780, payoutFrom70: 2380 },
  { raAt55: 300000, raAt65: 445600, payoutFrom65: 2380, payoutFrom70: 3170 },
  { raAt55: 440800, raAt65: 650100, payoutFrom65: 3440, payoutFrom70: 4580 },
];

// Straight-line fit of the table: payout = flat + rate x premium.
// The flat part is the extra interest CPF pays on the first $60,000, which is worth
// the same dollars whatever the premium. The fit reproduces every row of the table to
// within $6 a month (checked in verify.mjs).
// For a start at 70 the premium is the RA at 65 plus five more years of interest
// (4% a year plus $900 a year of extra interest), which is how the 70 row was derived.
export const STANDARD_MALE_FIT = {
  from65: { rate: 0.005196, flat: 62 },
  from70: { rate: 0.005661, flat: 75 },
} as const;

const EXTRA_INTEREST_BASE = 60000;

export function standardMalePayout(premium: number, startAge: number): number {
  const age = Math.min(70, Math.max(65, startAge));
  const share = (age - 65) / 5;
  const { from65, from70 } = STANDARD_MALE_FIT;
  // The rate compounds with each year of deferral; the flat part moves in a line.
  const rate = from65.rate * Math.pow(from70.rate / from65.rate, share);
  const flat = from65.flat + (from70.flat - from65.flat) * share;
  const safePremium = Math.max(0, premium);
  return rate * safePremium + flat * Math.min(1, safePremium / EXTRA_INTEREST_BASE);
}

export function payoutRatePerDollar(startAge: number): number {
  const age = Math.min(70, Math.max(65, startAge));
  const { from65, from70 } = STANDARD_MALE_FIT;
  return from65.rate * Math.pow(from70.rate / from65.rate, (age - 65) / 5);
}

export interface CpfLifePlanConfig {
  label: string;
  type: "level" | "growth" | "basic";
  // First payout as a share of the Standard plan's payout for the same premium.
  startFactor: number;
  // Payouts for women as a share of payouts for men. Women live longer, so the same
  // premium is spread over more years.
  femaleFactor: number;
  growth?: number;
  // Basic plan only: share of RA that becomes the annuity premium on joining.
  annuityShare?: number;
  basis: string;
  sourceIds: string[];
}

// ESTIMATES. The CPF Board publishes exact figures only for men on the Standard plan.
// The factors below are the best public estimates and are labelled as such in the
// interface. A member's own figure from the CPF app (profile.observedCpfPayout)
// overrides them: see calibrationFactor() in models/cpf-life.ts.
export const CPF_LIFE_PLANS: Record<CpfPlanType, CpfLifePlanConfig> = {
  standard: {
    label: "Standard",
    type: "level",
    startFactor: 1,
    femaleFactor: 0.93,
    basis: "CPF Board table for men; women about 7% lower (estimate).",
    sourceIds: ["cpf-payout-table-2026", "cpf-life-2026"],
  },
  escalating: {
    label: "Escalating",
    type: "growth",
    growth: 0.02,
    startFactor: 0.8,
    femaleFactor: 0.905,
    basis: "CPF Board: starts about 20% lower than Standard, then rises 2% a year.",
    sourceIds: ["cpf-payout-table-2026", "cpf-life-2026"],
  },
  basic: {
    label: "Basic",
    type: "basic",
    startFactor: 0.91,
    femaleFactor: 0.93,
    annuityShare: 0.15,
    basis: "About 9% lower than Standard (estimate); 10% to 20% of RA becomes the premium.",
    sourceIds: ["cpf-payout-table-2026", "cpf-life-2026"],
  },
};

// Model payout before any calibration to the member's own CPF figure.
export function estimatePlanPayout(planType: CpfPlanType, premium: number, startAge: number, sex: Sex): number {
  const plan = CPF_LIFE_PLANS[planType];
  const sexFactor = sex === "female" ? plan.femaleFactor : 1;
  return standardMalePayout(premium, startAge) * plan.startFactor * sexFactor;
}

// Premium that buys `monthly` from `startAge`: estimatePlanPayout run backwards.
export function premiumForPayout(planType: CpfPlanType, monthly: number, startAge: number, sex: Sex): number {
  if (!(monthly > 0)) return 0;
  let low = 0;
  let high = 2_000_000;
  for (let step = 0; step < 40; step += 1) {
    const mid = (low + high) / 2;
    if (estimatePlanPayout(planType, mid, startAge, sex) < monthly) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

// A member past 65 whose own CPF figure is far above anything the Retirement Account
// (RA) balance could buy has already joined CPF LIFE: the premium has left the RA. The
// figure entered is then the payout being received. Members on the Basic plan keep
// most of their RA, so they cannot be told apart this way: they say so in the profile.
export function isReceivingCpfLife(profile: ProfileData, exactAge: number): boolean {
  if (exactAge < 65 || !(profile.observedCpfPayout > 0)) return false;
  if (profile.receivingCpfLife === true) return true;
  const plan = profile.observedCpfPlan || "standard";
  return estimatePlanPayout(plan, profile.ra, Math.min(70, exactAge), profile.sex) < profile.observedCpfPayout * 0.5;
}

// Rough premium behind a payout already being received, taking 65 as the start. CPF
// does not show this figure next to the payout, and it matters only for how much room
// is left under the Enhanced Retirement Sum (ERS).
export function premiumBehindReceivedPayout(profile: ProfileData): number {
  return premiumForPayout(profile.observedCpfPlan || "standard", profile.observedCpfPayout, 65, profile.sex);
}
