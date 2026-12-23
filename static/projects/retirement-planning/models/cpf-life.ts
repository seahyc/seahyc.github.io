import { CPF_LIFE_PLANS, estimatePlanPayout, payoutRatePerDollar } from "../policy/cpf-life-plans.js";
import { CPF_INTEREST, computeExtraInterest } from "../policy/cpf-interest.js";
import type { CpfPlanType, ProfileData, Sex } from "../types.js";

export const CPF_LIFE_MIN_START_AGE = 65;
export const CPF_LIFE_MAX_START_AGE = 70;

// Age in years with the fraction kept (63.94, not 63). Payout timing needs the exact
// distance to the 65th birthday: a whole year of interest is worth about 4% of payout.
export function getExactAge(birthDate: string, now: Date = new Date()): number {
  const birth = new Date(birthDate);
  if (Number.isNaN(birth.getTime())) return 0;
  return (now.getTime() - birth.getTime()) / (365.2425 * 24 * 3600 * 1000);
}

// RA balance after `years` of CPF interest with no top-ups: 4% a year plus the extra
// interest on the first $60,000 of combined balances (paid into the RA).
export function projectRaBalance(ra: number, oa: number, ma: number, years: number): number {
  let balance = Math.max(0, ra);
  let remaining = Math.max(0, years);
  while (remaining > 0) {
    const step = Math.min(1, remaining);
    const extra = computeExtraInterest({ oa, ra: balance, ma }).totalExtra;
    balance += (balance * CPF_INTEREST.ra + extra) * step;
    remaining -= step;
  }
  return balance;
}

// How far the member's own CPF figure sits from the model. The member reads one number
// off the CPF app (the estimated monthly payout from 65 for one plan, with today's
// balances and no further top-ups). Every plan and start age is then scaled by the same
// ratio, so the comparison between options stays the model's and the level is CPF's.
export function calibrationFactor(profile: ProfileData, now: Date = new Date()): number {
  const raw = rawCalibrationRatio(profile, now);
  if (raw === null) return 1;
  // A ratio far from 1 means the number typed in is not the figure described above
  // (an old statement, or a payout already being received), so it is not trusted fully.
  return Math.min(CALIBRATION_MAX, Math.max(CALIBRATION_MIN, raw));
}

export const CALIBRATION_MIN = 0.75;
export const CALIBRATION_MAX = 1.25;

// The member's CPF figure over the model's figure for the same thing, before any
// limit is applied. null when no figure was entered.
export function rawCalibrationRatio(profile: ProfileData, now: Date = new Date()): number | null {
  if (!(profile.observedCpfPayout > 0) || !profile.observedCpfPlan) return null;
  const exactAge = getExactAge(profile.birthDate, now);
  const yearsToStart = Math.max(0, CPF_LIFE_MIN_START_AGE - exactAge);
  const premium = projectRaBalance(profile.ra, profile.oa, profile.ma, yearsToStart);
  const modelled = estimatePlanPayout(profile.observedCpfPlan, premium, Math.max(CPF_LIFE_MIN_START_AGE, Math.min(CPF_LIFE_MAX_START_AGE, exactAge)), profile.sex);
  if (!(modelled > 0)) return null;
  return profile.observedCpfPayout / modelled;
}

export function cpfLifeStartPayout(planType: CpfPlanType, premium: number, startAge: number, sex: Sex, calibration = 1): number {
  return Math.max(0, estimatePlanPayout(planType, premium, startAge, sex) * calibration);
}

// Extra monthly payout bought by money that reaches the RA after payouts have begun.
export function payoutFromLateInflow(planType: CpfPlanType, amount: number, age: number, sex: Sex, calibration = 1): number {
  const plan = CPF_LIFE_PLANS[planType];
  const sexFactor = sex === "female" ? plan.femaleFactor : 1;
  return Math.max(0, amount) * payoutRatePerDollar(age) * plan.startFactor * sexFactor * calibration;
}

// Basic plan: the payout holds level until combined CPF balances fall under $60,000,
// then eases down by up to $75 a month in total (CPF Board). That happens in the late
// 80s for a typical balance, so the drop is spread over ages 85 to 90.
const BASIC_DROP_MAX = 75;

export function payoutForYear(initialMonthly: number, planType: CpfPlanType, yearsFromStart: number, startAge = CPF_LIFE_MIN_START_AGE): number {
  if (yearsFromStart < 0) return 0;
  if (planType === "escalating") return initialMonthly * Math.pow(1 + (CPF_LIFE_PLANS.escalating.growth ?? 0.02), yearsFromStart);
  if (planType === "basic") {
    const age = startAge + yearsFromStart;
    const progress = Math.min(1, Math.max(0, (age - 85) / 5));
    const drop = Math.min(BASIC_DROP_MAX, initialMonthly * 0.08) * progress;
    return Math.max(0, initialMonthly - drop);
  }
  return initialMonthly;
}
