import { buildBaselineSurvival, type BaselineSurvivalPoint } from "./mortality-baseline.js";
import { computeRiskMultiplier } from "./mortality-risk.js";
import { inferFrailty } from "./frailty.js";
import { summarizeInterventions } from "./interventions.js";
import { estimateMedicalCosts } from "./medical-costs.js";
import { estimateEmergencyBuffer } from "./emergency-buffer.js";
import { buildLifestyleEquivalents } from "./lifestyle-equivalents.js";
import { buildCpfLedger } from "./cpf-ledger.js";
import { getCpfConstraints } from "../policy/cpf-validation.js";
import { cohortFullRetirementSum } from "../policy/cpf-years.js";
import { normalizeFamilyTopups } from "./family-topups.js";
import { CPF_INTEREST } from "../policy/cpf-interest.js";
import type { PlanData, PlanRunResult, ProfileData } from "../types.js";

// Planning assumptions, shown in the interface wherever a result depends on them.
export const SPENDING_INFLATION = 0.03;
export const CASH_YIELD = 0.02;

// Build the baseline curve out to ~age 113 so even low-risk (long-lived) profiles
// have their p90 landmark captured before the ledger horizon truncates it.
const MORTALITY_HORIZON = 50;

// Apply the risk multiplier in hazard form: each year's mortality probability is
// scaled (qx·m), then survival is the running product Π(1 − min(0.99, qx·m)). This is
// the correct hazard semantics — unlike survival**m it does not compound the penalty
// non-physically across the horizon. Index 0 is currentAge with survival 1.
function buildAdjustedSurvival(points: BaselineSurvivalPoint[], multiplier: number): number[] {
  const out: number[] = [];
  let survival = 1;
  points.forEach((point, index) => {
    if (index > 0) survival *= Math.max(0, 1 - Math.min(0.99, point.qx * multiplier));
    out.push(survival);
  });
  return out;
}

// First age at which cumulative survival has dropped to/below the threshold:
// 0.5 → median death age, 0.25 → p75, 0.10 → p90.
function survivalQuantileAge(ages: number[], survival: number[], threshold: number): number {
  for (let i = 0; i < survival.length; i += 1) {
    if ((survival[i] ?? 1) <= threshold) return ages[i] ?? ages[ages.length - 1] ?? 0;
  }
  return ages[ages.length - 1] ?? 0;
}

// Modal death age = the age with the highest single-year death probability
// (largest drop survival[i-1] − survival[i]).
function modalDeathAge(ages: number[], survival: number[]): number {
  let bestDrop = -1;
  let bestAge = ages[0] ?? 0;
  for (let i = 1; i < survival.length; i += 1) {
    const drop = (survival[i - 1] ?? 0) - (survival[i] ?? 0);
    if (drop > bestDrop) {
      bestDrop = drop;
      bestAge = ages[i] ?? bestAge;
    }
  }
  return bestAge;
}

export type MedicalEstimate = ReturnType<typeof estimateMedicalCosts>;

export interface RunPlanOptions {
  // Medical cost by age, reused across runs that differ only in CPF or spending
  // choices (the strategy search runs hundreds of those). The caller owns the map and
  // must not share it between profiles with different health or insurance inputs.
  medicalCache?: Map<number, MedicalEstimate>;
  // Scales the mortality risk multiplier, for "what if she lives shorter or longer
  // than expected" checks. 1 leaves the profile's own estimate alone.
  riskScale?: number;
}

export function runPlan(profile: ProfileData, plan: PlanData, options: RunPlanOptions = {}): PlanRunResult {
  const currentAge = getAge(profile.birthDate);
  const frailty = inferFrailty(profile);
  // ONE reconciled mortality model (resolves the prior survival-column vs medianAge
  // divergence). The baseline curve is calibrated so its median matches the SingStat
  // remaining-years table; we then adjust it by riskMultiplier in HAZARD form (per-year
  // qx·m, NOT survival**m which compounds the penalty non-physically across the
  // horizon), and read every mortality landmark off this single adjusted column.
  const riskMultiplier = computeRiskMultiplier(profile, plan) * frailty.annualMortalityMultiplier * (options.riskScale ?? 1);
  const baseSurvival = buildBaselineSurvival(currentAge, profile.sex, MORTALITY_HORIZON);
  const survivalAges = baseSurvival.points.map((point) => point.age);
  const adjustedSurvival = buildAdjustedSurvival(baseSurvival.points, riskMultiplier);
  const medianAge = survivalQuantileAge(survivalAges, adjustedSurvival, 0.5);
  const p75Age = survivalQuantileAge(survivalAges, adjustedSurvival, 0.25);
  const p90Age = survivalQuantileAge(survivalAges, adjustedSurvival, 0.1);
  const modalAge = modalDeathAge(survivalAges, adjustedSurvival);
  const remainingYears = Math.max(4, medianAge - currentAge);
  const constraints = getCpfConstraints(profile, plan);
  const familyTopups = normalizeFamilyTopups(profile, plan, constraints.remainingErsRoom);
  const horizon = Math.ceil(remainingYears + 12);
  const interventions = summarizeInterventions(plan);
  const medicalByAge = options.medicalCache ?? new Map<number, MedicalEstimate>();
  // From 55 a member who has set aside their cohort's retirement sum (half of it with a
  // property pledge) can withdraw OA savings at any time. A member already receiving
  // payouts has done so by definition.
  const birthYear = new Date(profile.birthDate).getFullYear();
  const setAside = cohortFullRetirementSum(birthYear) * (profile.propertyPledge ? 0.5 : 1);

  const build = (ownTopupsStopAtRow: number) => {
    const cpfLedger = buildCpfLedger(profile, plan, horizon, familyTopups, new Date(), ownTopupsStopAtRow);
    // OA savings that must stay put: the gap between the RA and the retirement sum to
    // set aside. An OA transfer into the RA closes the gap by the same amount.
    const oaLocked = cpfLedger.alreadyReceiving ? 0 : Math.max(0, setAside - Math.max(0, profile.ra) - (cpfLedger.rows[0]?.oaTransfer ?? 0));

    // Cash drains with consumption, and the Ordinary Account (OA) backs it up. From 55,
    // OA savings beyond what the retirement sum still needs can be withdrawn at any time,
    // so that part is spendable money, not locked money: it is drawn when cash runs out
    // and counts toward liquid assets. Cash earns CASH_YIELD (fixed deposits, Singapore
    // Savings Bonds) so that keeping money out of the RA is not compared at 0%.
    // The futures engine anchors on this draining liquidAssets and adds only the
    // stochastic deltas (see futures.ts), so consumption is never double-counted.
    let cash = profile.bankCash;
    // OA already spent in earlier rows, carried at the OA rate so it stays comparable
    // with the ledger's own OA column (which does not know about spending).
    let oaDrawn = 0;
    const rows = cpfLedger.rows.map((cpfRow, index) => {
      const age = cpfRow.age;
      const oaIsLiquid = age >= 55;
      let medical = medicalByAge.get(age);
      if (!medical) {
        medical = estimateMedicalCosts({ age, profile, frailty });
        medicalByAge.set(age, medical);
      }
      const emergency = estimateEmergencyBuffer({ profile, medical });
      const inflation = Math.pow(1 + SPENDING_INFLATION, index);
      const basicSpendAnnual = profile.basicSpendMonthly * 12 * inflation;
      const discretionaryAnnual = profile.discretionarySpendAnnual * inflation;
      const supportAnnual = (plan.monthlySupport || 0) * 12;
      const investmentIncome = (profile.marketIncomeAnnual || 0) * Math.pow(1.02, index);
      const grossIncomeAnnual = cpfRow.payoutAnnual + supportAnnual + investmentIncome;
      const totalSpendAnnual = basicSpendAnnual + discretionaryAnnual + medical.cashOutOfPocket;
      const netAnnual = grossIncomeAnnual - totalSpendAnnual;
      // Opening position of the row: this year's cash top-up has left the bank, prior
      // years' net cashflow has been applied. Not clamped: a negative figure is a real
      // shortfall once the OA is also exhausted.
      cash -= cpfRow.ownTopup - (cpfRow.oaTransfer || 0);
      oaDrawn *= 1 + CPF_INTEREST.oa;
      let oa = cpfRow.oa - oaDrawn;
      let oaFree = oaIsLiquid ? Math.max(0, oa - oaLocked) : 0;
      if (cash < 0 && oaFree > 0) {
        const draw = Math.min(-cash, oaFree);
        cash += draw;
        oaDrawn += draw;
        oa -= draw;
        oaFree -= draw;
      }
      const bank = cash;
      const liquidAssets = bank + profile.marketAssets + cpfRow.cpfInvestments + oaFree;
      const estateEquivalent = bank + profile.marketAssets + cpfRow.cpfInvestments + oa + cpfRow.ma + cpfRow.premiumEquivalent;
      cash += netAnnual + Math.max(0, cash) * CASH_YIELD;
      return {
        yearOffset: index,
        survival: adjustedSurvival[Math.min(adjustedSurvival.length - 1, index)] ?? 0,
        mortalityState: frailty.state,
        ...cpfRow,
        oa,
        bank,
        cpfPayoutAnnual: cpfRow.payoutAnnual,
        basicSpendAnnual,
        discretionaryAnnual,
        medicalGross: medical.gross,
        insurerPaid: medical.insurerPaid,
        medisavePaid: medical.medisavePaid,
        medicalCash: medical.cashOutOfPocket,
        emergencyExpected: medical.expectedEmergency,
        emergencyMinimum: emergency.minimum,
        emergencyBalanced: emergency.balanced,
        emergencyConservative: emergency.conservative,
        totalSpendAnnual,
        grossIncomeAnnual,
        netAnnual,
        liquidAssets,
        estateEquivalent,
        taxSavingsAnnual: familyTopups.reduce((sum, row) => sum + row.modeledTaxSaved, 0),
        basicCoverage: grossIncomeAnnual >= basicSpendAnnual,
        totalCoverage: grossIncomeAnnual >= totalSpendAnnual,
      };
    });

    return { cpfLedger, rows };
  };

  // The ledger does not see spending, so on its own it would go on making the yearly
  // top-up from cash that has run out. Run once, find the first year with no cash
  // left, and run again with the top-ups stopping there.
  let built = build(Number.POSITIVE_INFINITY);
  if ((plan.recurringTopupAnnual || 0) > 0) {
    const dry = built.rows.findIndex((row, index) => index > 0 && row.bank <= 0);
    if (dry > 0) built = build(dry);
  }
  const { cpfLedger, rows } = built;

  const lifestyle = buildLifestyleEquivalents(profile.discretionarySpendAnnual);
  const latestEmergency = rows[0]?.emergencyBalanced || 0;
  const emergencyGap = latestEmergency - (rows[0]?.liquidAssets || 0);
  // Age at which payouts received add up to the premium paid in.
  const principalCrossoverAge = rows.find((row) => row.cpfLifePremium > 0 && row.cumulativePayouts >= row.cpfLifePremium)?.age || null;

  return {
    currentAge,
    frailty,
    constraints,
    familyTopups,
    interventions,
    remainingYears,
    modalAge,
    medianAge,
    p75Age,
    p90Age,
    cpfInitialPayout: cpfLedger.initialPayout,
    cpfPremiumAtStart: cpfLedger.premiumAtStart,
    cpfCalibration: cpfLedger.calibration,
    cpfAlreadyReceiving: cpfLedger.alreadyReceiving,
    policyTrace: cpfLedger.policyTrace,
    principalCrossoverAge,
    rows,
    lifestyle,
    emergencyGap,
    confidence: computeConfidence(profile),
  };
}

function getAge(birthDate: string): number {
  const now = new Date();
  const birth = new Date(birthDate);
  let age = now.getFullYear() - birth.getFullYear();
  const monthDiff = now.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) age -= 1;
  return age;
}

function computeConfidence(profile: ProfileData): string {
  const fields = [
    profile.heightCm,
    profile.weightKg,
    profile.selfRatedHealth,
    profile.medications,
    profile.insurance?.shieldProvider,
    profile.familyContributors?.length,
  ];
  const score = fields.filter(Boolean).length / fields.length;
  return score >= 0.83 ? "High" : score >= 0.58 ? "Medium" : "Low";
}
