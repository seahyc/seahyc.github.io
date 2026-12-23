import { getCurrentPolicyYear, resolveCpfYear } from "./cpf-years.js";
import { CPF_LIFE_PLANS, isReceivingCpfLife, premiumBehindReceivedPayout } from "./cpf-life-plans.js";
import type { ConstraintSet, PlanData, ProfileData, ValidationResult } from "../types.js";

export function getCpfConstraints(profile: ProfileData, plan: PlanData, year = profile.cpfCohortYear || getCurrentPolicyYear()): ConstraintSet {
  const policy = resolveCpfYear(year);
  const normalizedRa = Math.max(0, profile.ra);
  const normalizedMa = Math.max(0, profile.ma);
  // For a member already receiving payouts, the premium paid counts against the
  // Enhanced Retirement Sum (ERS) as well as what sits in the RA today.
  const totalTopupRoom = Math.max(0, policy.ers - retirementSavingsSetAside(profile, normalizedRa));
  const topupCashCap = Math.max(0, Math.min(profile.bankCash, totalTopupRoom));
  // A one-off top-up may also be a transfer from the Ordinary Account (OA), unless the
  // plan says cash only.
  const topupFundingCap = plan.topupSource === "cash"
    ? topupCashCap
    : Math.max(0, Math.min(Math.max(0, profile.bankCash) + Math.max(0, profile.oa), totalTopupRoom));
  const maOverflow = Math.max(0, normalizedMa - policy.bhs);
  return {
    year,
    policySourceIds: (policy.sources ?? []).map((source) => source.id),
    policyNote: policy.note ?? `Resolved CPF policy for ${year}.`,
    remainingErsRoom: totalTopupRoom,
    totalTopupRoom,
    topupCashCap,
    topupFundingCap,
    maOverflow,
    brs: policy.brs,
    bhs: policy.bhs,
    ers: policy.ers,
    frs: policy.frs,
    payoutAgeValid: plan.payoutStartAge >= 65 && plan.payoutStartAge <= 70,
  };
}

export function validatePlan(profile: ProfileData, plan: PlanData, year = profile.cpfCohortYear || getCurrentPolicyYear()): ValidationResult {
  const constraints = getCpfConstraints(profile, plan, year);
  const issues: string[] = [];
  const allocationTotal = (plan.fixedIncomeAllocationPct || 0) + (plan.equityAllocationPct || 0);
  const recurringRequested = Math.max(0, plan.recurringTopupAnnual || 0);
  const oneOffRequested = Math.max(0, plan.oneOffTopup || 0);
  if (!constraints.payoutAgeValid) issues.push("Payout age must be between 65 and 70.");
  if (profile.oa < 0 || profile.sa < 0 || profile.ra < 0 || profile.ma < 0 || profile.bankCash < 0) issues.push("CPF and cash balances cannot be negative.");
  if (oneOffRequested > constraints.remainingErsRoom) issues.push("One-off top-up exceeds remaining ERS room.");
  if (oneOffRequested > constraints.topupFundingCap) issues.push(plan.topupSource === "cash" ? "One-off cash top-up exceeds available cash or remaining ERS room." : "One-off top-up exceeds OA savings plus cash, or remaining ERS room.");
  if (recurringRequested > Math.max(constraints.remainingErsRoom, constraints.topupCashCap)) issues.push("Recurring top-up assumption exceeds current plausible annual room.");
  if (allocationTotal > 100) issues.push("Fixed income and equity allocation cannot exceed 100%.");
  if (profile.observedCpfPayout > 0 && profile.observedCpfPlan && profile.observedCpfPlan !== plan.cpfPlan) issues.push("Observed CPF payout anchor does not match the selected CPF LIFE plan.");
  if (constraints.maOverflow > 0) issues.push("MA exceeds BHS and will be normalized through overflow routing.");
  if (profile.propertyPledge && oneOffRequested > 0) issues.push("Property pledge is present; CPF top-up room should be reviewed against the pledged-property rules for this cohort year.");
  return { constraints, issues };
}

export function normalizePlanToConstraints(profile: ProfileData, plan: PlanData, year = profile.cpfCohortYear || getCurrentPolicyYear()): { profile: ProfileData; plan: PlanData; constraints: ConstraintSet } {
  const constraints = getCpfConstraints(profile, plan, year);
  const normalizedProfile: ProfileData = {
    ...profile,
    bankCash: Math.max(0, profile.bankCash),
    oa: Math.max(0, profile.oa),
    sa: Math.max(0, profile.sa),
    ra: Math.max(0, profile.ra),
    ma: Math.max(0, profile.ma),
  };
  const normalizedPlan: PlanData = {
    ...plan,
    payoutStartAge: clamp(plan.payoutStartAge, 65, 70),
    oneOffTopup: clamp(plan.oneOffTopup, 0, constraints.topupFundingCap),
    recurringTopupAnnual: clamp(plan.recurringTopupAnnual, 0, Math.max(constraints.remainingErsRoom, constraints.topupCashCap)),
    fixedIncomeAllocationPct: clamp(plan.fixedIncomeAllocationPct, 0, 100),
    equityAllocationPct: clamp(plan.equityAllocationPct, 0, 100),
  };
  if ((normalizedPlan.fixedIncomeAllocationPct + normalizedPlan.equityAllocationPct) > 100) {
    normalizedPlan.equityAllocationPct = Math.max(0, 100 - normalizedPlan.fixedIncomeAllocationPct);
  }
  return {
    profile: normalizedProfile,
    plan: normalizedPlan,
    constraints: getCpfConstraints(normalizedProfile, normalizedPlan, year),
  };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, Number.isFinite(value) ? value : low));
}

// RA savings that count against the ERS: the balance, plus the CPF LIFE premium when
// payouts have begun (for the Basic plan most of the premium is still in the RA).
export function retirementSavingsSetAside(profile: ProfileData, ra = Math.max(0, profile.ra), now: Date = new Date()): number {
  const birth = new Date(profile.birthDate);
  const exactAge = Number.isNaN(birth.getTime()) ? 0 : (now.getTime() - birth.getTime()) / (365.2425 * 24 * 3600 * 1000);
  if (!isReceivingCpfLife(profile, exactAge)) return ra;
  const premium = premiumBehindReceivedPayout(profile);
  if ((profile.observedCpfPlan || "standard") === "basic") return Math.max(premium, ra + premium * (CPF_LIFE_PLANS.basic.annuityShare ?? 0.15));
  return ra + premium;
}
