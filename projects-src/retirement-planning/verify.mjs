import assert from "node:assert/strict";
// The checks are written against the made-up retiree, whose figures never change.
import { SAMPLE_PROFILE as DEFAULT_PROFILE } from "../../static/projects/retirement-planning/constants.js";
import { getCurrentPolicyYear, resolveCpfYear } from "../../static/projects/retirement-planning/policy/cpf-years.js";
import { getCpfConstraints, normalizePlanToConstraints } from "../../static/projects/retirement-planning/policy/cpf-validation.js";
import { computeExtraInterest } from "../../static/projects/retirement-planning/policy/cpf-interest.js";
import { estimateMedicalCosts } from "../../static/projects/retirement-planning/models/medical-costs.js";
import { inferFrailty } from "../../static/projects/retirement-planning/models/frailty.js";
import { buildCpfLedger, computeCpfLifeInitial } from "../../static/projects/retirement-planning/models/cpf-ledger.js";

const profile = structuredClone(DEFAULT_PROFILE.profile);
const plan = {
  ...structuredClone(DEFAULT_PROFILE.plans[0]),
  id: "verify-plan",
  profileId: "verify-profile",
};

assert.equal(getCurrentPolicyYear(), new Date().getFullYear(), "policy year should default to the current browser/runtime year");

const constraints = getCpfConstraints(profile, plan);
assert.equal(constraints.year, profile.cpfCohortYear, "constraints should resolve against the active cohort/policy year");
assert.ok(constraints.remainingErsRoom >= 0, "ERS room should never be negative");

const normalized = normalizePlanToConstraints(profile, {
  ...plan,
  payoutStartAge: 72,
  oneOffTopup: 9_999_999,
});
assert.equal(normalized.plan.payoutStartAge, 70, "payout age should clamp at CPF maximum");
assert.equal(normalized.plan.oneOffTopup, normalized.constraints.topupFundingCap, "a one-off top-up should clamp to remaining room and to OA savings plus cash");
const normalizedCash = normalizePlanToConstraints(profile, { ...plan, topupSource: "cash", oneOffTopup: 9_999_999 });
assert.equal(normalizedCash.plan.oneOffTopup, normalizedCash.constraints.topupCashCap, "a cash-only top-up should clamp to remaining room and available cash");

const policy = resolveCpfYear(profile.cpfCohortYear);
const overflowProfile = { ...profile, ma: policy.bhs + 10_000 };
const overflowConstraints = getCpfConstraints(overflowProfile, plan);
assert.equal(overflowConstraints.maOverflow, 10_000, "MA overflow should be tracked against the active BHS");

const extraInterest = computeExtraInterest({ oa: 50_000, ra: 80_000, ma: 10_000 });
assert.equal(extraInterest.basis.oaEligible, 20_000, "OA should only count up to 20k for extra interest eligibility");
assert.ok(extraInterest.allocations.ra >= extraInterest.allocations.oa, "extra interest should be allocated to RA before OA");

const payoutAt65 = computeCpfLifeInitial(profile, { ...plan, payoutStartAge: 65, cpfPlan: "standard" });
const payoutAt70 = computeCpfLifeInitial(profile, { ...plan, payoutStartAge: 70, cpfPlan: "standard" });
assert.ok(payoutAt70 > payoutAt65, "deferring payout age should increase CPF LIFE payout");

const ledgerOverflow = buildCpfLedger({ ...profile, ma: policy.bhs + 12_000 }, plan, 1);
assert.ok(ledgerOverflow.rows[0].maOverflow >= 12_000, "ledger should preserve and grow MA overflow after interest crediting");
assert.equal(ledgerOverflow.rows[0].maOverflowToOa, ledgerOverflow.rows[0].maOverflow, "for retirement-age profiles, MA overflow should route to OA");
assert.equal(ledgerOverflow.rows[0].maOverflowToSa, 0, "retirement-age MA overflow should not route to SA");

const frailty = inferFrailty(profile);
const baseMedical = estimateMedicalCosts({ age: 68, profile, frailty });
const cancerMedical = estimateMedicalCosts({
  age: 68,
  profile: { ...profile, priorSeriousConditions: ["breast-cancer"] },
  frailty,
});
assert.ok(cancerMedical.gross > baseMedical.gross, "prior breast cancer should increase projected medical burden");
assert.ok(cancerMedical.expectedEmergency > baseMedical.expectedEmergency, "prior breast cancer should raise emergency reserve expectations");

const privateProfile = {
  ...profile,
  insurance: {
    ...profile.insurance,
    carePreference: "private",
    shieldProvider: "Income",
    shieldPlan: "Enhanced IncomeShield Preferred",
    rider: true,
  },
};
const privateMedical = estimateMedicalCosts({ age: 68, profile: privateProfile, frailty });
assert.ok(privateMedical.claimPathTotals.panelPenalty >= 0, "claim-path penalties should be tracked for private claim routes");
assert.ok(privateMedical.insurerPaid > 0, "insurer-aware adjudication should produce non-zero covered amounts");

// --- CPF LIFE payouts: calibrated to the CPF Board's published table ---
const { CPF_STANDARD_MALE_TABLE, standardMalePayout, estimatePlanPayout } = await import("../../static/projects/retirement-planning/policy/cpf-life-plans.js");
const { calibrationFactor, getExactAge, payoutForYear, projectRaBalance } = await import("../../static/projects/retirement-planning/models/cpf-life.js");
const { runPlan } = await import("../../static/projects/retirement-planning/models/cashflow.js");
const { analyseDecision, decisionCacheKey } = await import("../../static/projects/retirement-planning/models/cpf-decision.js");

for (const row of CPF_STANDARD_MALE_TABLE) {
  assert.ok(Math.abs(standardMalePayout(row.raAt65, 65) - row.payoutFrom65) <= 6, `premium ${row.raAt65} at 65 should pay about ${row.payoutFrom65} a month`);
  // The table's start-at-70 figure is for the same balance left five more years in the RA.
  const premiumAt70 = projectRaBalance(row.raAt65, 0, 0, 5);
  assert.ok(Math.abs(standardMalePayout(premiumAt70, 70) / row.payoutFrom70 - 1) <= 0.02, `RA ${row.raAt65} at 65, started at 70, should pay about ${row.payoutFrom70} a month`);
}

// The cash-flow model reads the clock itself, so ages here are counted from the same moment.
const today = new Date();
const bornYearsAgo = (years) => new Date(today.getTime() - years * 365.2425 * 24 * 3600 * 1000).toISOString().slice(0, 10);
const plain = { ...profile, sex: "male", oa: 0, ma: 0, ra: 220_400, observedCpfPayout: 0, familyContributors: [] };
const bare = { ...plan, cpfPlan: "standard", payoutStartAge: 65, oneOffTopup: 0, recurringTopupAnnual: 0 };
const at55 = { ...plain, birthDate: bornYearsAgo(55) };
const frsFrom65 = computeCpfLifeInitial(at55, bare, today);
const frsFrom70 = computeCpfLifeInitial(at55, { ...bare, payoutStartAge: 70 }, today);
assert.ok(Math.abs(frsFrom65 / 1780 - 1) <= 0.03, `a man of 55 with the Full Retirement Sum should get about $1,780 from 65, got ${Math.round(frsFrom65)}`);
assert.ok(Math.abs(frsFrom70 / 2380 - 1) <= 0.03, `the same man should get about $2,380 from 70, got ${Math.round(frsFrom70)}`);

// The error this model replaced: a 63-year-old with the same balance has two years of
// interest ahead of her, not ten, and must get a much smaller payout than a 55-year-old.
const at63 = { ...plain, birthDate: bornYearsAgo(63) };
const laterStart = computeCpfLifeInitial(at63, bare, today);
assert.ok(laterStart < frsFrom65 * 0.8, `the same balance at 63 should pay far less than at 55 (${Math.round(laterStart)} against ${Math.round(frsFrom65)})`);
assert.ok(Math.abs(getExactAge(at63.birthDate, today) - 63) < 0.01, "exact age keeps the fraction of a year");

const womanAt63 = { ...at63, sex: "female" };
const womanStandard = computeCpfLifeInitial(womanAt63, bare, today);
const womanEscalating = computeCpfLifeInitial(womanAt63, { ...bare, cpfPlan: "escalating" }, today);
const womanBasic = computeCpfLifeInitial(womanAt63, { ...bare, cpfPlan: "basic" }, today);
assert.ok(womanStandard < laterStart && womanStandard > laterStart * 0.88, "a woman's payout is a little lower than a man's for the same premium");
assert.ok(Math.abs(womanEscalating / womanStandard - 0.78) <= 0.03, "the Escalating plan starts about a fifth below the Standard plan");
assert.ok(womanBasic < womanStandard && womanBasic > womanEscalating, "the Basic plan starts between the Escalating and Standard plans");
assert.ok(Math.abs(payoutForYear(1000, "escalating", 20) - 1486) <= 1, "Escalating payouts rise 2% a year: $1,000 becomes about $1,500 after 20 years");
assert.equal(payoutForYear(1000, "standard", 20), 1000, "Standard payouts stay level");
assert.ok(payoutForYear(1000, "basic", 30, 65) >= 925 && payoutForYear(1000, "basic", 30, 65) < 1000, "Basic payouts ease down by at most $75 late in life");

for (let age = 66; age <= 70; age += 1) {
  const earlier = computeCpfLifeInitial(womanAt63, { ...bare, payoutStartAge: age - 1 }, today);
  const later = computeCpfLifeInitial(womanAt63, { ...bare, payoutStartAge: age }, today);
  assert.ok(later / earlier > 1.045 && later / earlier <= 1.075, `each year of deferral should add 5% to 7% (${age - 1} to ${age}: ${(later / earlier).toFixed(3)})`);
}
assert.ok(estimatePlanPayout("standard", 300_000, 65, "male") > estimatePlanPayout("standard", 200_000, 65, "male"), "a larger premium pays more");

// The member's own CPF figure moves every plan and start age by the same ratio.
const observed = { ...womanAt63, observedCpfPayout: womanEscalating * 1.1, observedCpfPlan: "escalating" };
assert.ok(Math.abs(calibrationFactor(observed, today) - 1.1) < 0.005, "calibration is the ratio of CPF's figure to the model's");
assert.ok(Math.abs(computeCpfLifeInitial(observed, bare, today) / womanStandard - 1.1) < 0.005, "calibration carries over to the other plans");
assert.equal(calibrationFactor({ ...womanAt63, observedCpfPayout: womanEscalating * 3 }, today), 1.25, "a figure far from the model is not trusted beyond 25%");

// One-off top-ups: Ordinary Account (OA) money first, then cash; "cash" leaves the OA alone.
const funded = { ...womanAt63, oa: 100_000, bankCash: 150_000 };
const oaFirst = buildCpfLedger(funded, { ...bare, oneOffTopup: 120_000, topupSource: "oa-first" }, 4, [], today);
assert.equal(oaFirst.rows[0].oaTransfer, 100_000, "the OA is used first");
assert.equal(oaFirst.rows[0].ownTopup, 120_000, "cash makes up the rest");
assert.equal(oaFirst.rows[0].bank, 130_000, "only the cash part leaves the bank");
const cashOnly = buildCpfLedger(funded, { ...bare, oneOffTopup: 120_000, topupSource: "cash" }, 4, [], today);
assert.equal(cashOnly.rows[0].oaTransfer, 0, "a cash-only top-up does not touch the OA");
assert.equal(cashOnly.rows[0].bank, 30_000, "a cash-only top-up comes out of the bank");
assert.ok(oaFirst.initialPayout > buildCpfLedger(funded, bare, 4, [], today).initialPayout * 1.3, "a top-up before 65 raises the payout");

// Once payouts begin, what the family would get back is the premium less the payouts
// made, with no interest: it falls every year and never goes below zero.
const longLedger = buildCpfLedger(womanAt63, bare, 40, [], today);
const startIndex = longLedger.rows.findIndex((row) => row.payoutAnnual > 0);
assert.ok(startIndex >= 1 && startIndex <= 2, "payouts begin in the row that holds the 65th birthday");
assert.ok(Math.abs(longLedger.rows[startIndex].cpfLifePremium - longLedger.premiumAtStart) < 1, "the premium is the RA balance on the day payouts start");
for (let i = startIndex + 1; i < longLedger.rows.length; i += 1) {
  const prev = longLedger.rows[i - 1];
  const row = longLedger.rows[i];
  assert.ok(row.premiumEquivalent >= 0 && row.premiumEquivalent <= prev.premiumEquivalent, "the premium balance only falls");
  assert.ok(Math.abs((prev.premiumEquivalent - row.premiumEquivalent) - Math.min(prev.premiumEquivalent, row.payoutAnnual)) < 1, "it falls by exactly the payouts made");
}
const basicLedger = buildCpfLedger(womanAt63, { ...bare, cpfPlan: "basic" }, 40, [], today);
assert.ok(basicLedger.rows[startIndex + 10].premiumEquivalent > longLedger.rows[startIndex + 10].premiumEquivalent, "the Basic plan leaves more to the family than the Standard plan");

// A member already on CPF LIFE: the premium has left the RA, so the figure entered is the
// payout being received, and it runs from today.
const receiving = { ...womanAt63, birthDate: bornYearsAgo(68), ra: 0, observedCpfPayout: 1_400, observedCpfPlan: "escalating" };
const receivingLedger = buildCpfLedger(receiving, { ...bare, cpfPlan: "standard", payoutStartAge: 70 }, 5, [], today);
assert.equal(receivingLedger.alreadyReceiving, true, "an entered payout far above what the RA could buy means payouts have begun");
assert.equal(receivingLedger.rows[0].payoutMonthly, 1_400, "the payout being received is used as it is");
assert.ok(Math.abs(receivingLedger.rows[3].payoutMonthly - 1_400 * 1.02 ** 3) < 1, "and grows as the plan it is on grows");
assert.equal(buildCpfLedger(womanAt63, bare, 5, [], today).alreadyReceiving, false, "a member under 65 is never treated as already receiving");

assert.deepEqual(
  { ers: resolveCpfYear(2027).ers, frs: resolveCpfYear(2027).frs, brs: resolveCpfYear(2027).brs, bhs: resolveCpfYear(2027).bhs },
  { ers: 456_400, frs: 228_200, brs: 114_100, bhs: 83_000 },
  "2027 retirement sums and Basic Healthcare Sum are the published figures",
);

// From 55 the OA is spendable, so it counts as liquid and is not counted twice in the estate.
const planRun = runPlan(profile, plan);
const firstRow = planRun.rows[0];
assert.ok(Math.abs(firstRow.liquidAssets - (firstRow.bank + profile.marketAssets + firstRow.cpfInvestments + firstRow.oa)) < 1, "liquid assets are cash, investments and the OA");
assert.ok(Math.abs(firstRow.estateEquivalent - (firstRow.liquidAssets + firstRow.ma + firstRow.premiumEquivalent)) < 1, "the estate adds MediSave and what CPF LIFE or the RA would return");

// --- The verdict ---
const verdictProfile = {
  ...profile,
  birthDate: bornYearsAgo(63),
  bankCash: 200_000,
  oa: 110_000,
  ra: 230_000,
  basicSpendMonthly: 1_800,
  discretionarySpendAnnual: 6_000,
};
const verdictPlan = { ...plan, cpfPlan: "standard", payoutStartAge: 65, oneOffTopup: 0, monthlySupport: 500 };
const verdict = analyseDecision(verdictProfile, verdictPlan, { paths: 300 });
const again = analyseDecision(verdictProfile, verdictPlan, { paths: 300 });
assert.deepEqual(verdict.recommended.option, again.recommended.option, "the same inputs give the same verdict");
assert.equal(verdict.recommended, verdict.ranked[0], "the recommended strategy heads the ranking");
const bestShare = Math.max(...verdict.ranked.map((item) => item.okShare));
assert.ok(verdict.recommended.okShare >= bestShare - 0.03 - 1e-9, "the recommended strategy is among the equally safe ones");
const safeSet = verdict.ranked.slice(0, verdict.equallySafe);
assert.ok(safeSet.every((item) => item.okShare >= bestShare - 0.03 - 1e-9), "the equally safe set is within 3 futures in 100 of the best");
assert.ok(safeSet.every((item) => item.payoutAt90Today <= verdict.recommended.payoutAt90Today * 1.02 + 1e-9), "none of them pays clearly more at 90 than the recommended one");
assert.deepEqual(verdict.doNothing.option, { cpfPlan: "standard", payoutStartAge: 70, oneOffTopup: 0 }, "choosing nothing means the Standard plan at 70");
assert.ok(verdict.recommended.safeSpendMonthly > 0 && verdict.current.safeSpendMonthly > 0, "safe monthly spending is worked out for the strategies shown");
assert.ok(verdict.ranked.length >= 12, "plans, start ages and top-up levels are all compared");
assert.ok(verdict.samePlanAlternatives.some((item) => item.option.cpfPlan === "basic"), "the Basic plan is shown as an alternative");
assert.equal(verdict.comparedAtSpendMonthly, verdict.spendNowMonthly, "strategies are compared at the spending entered when it is within reach");
// Spending far beyond what the savings carry: the comparison moves to a level they can.
const overspent = analyseDecision({ ...verdictProfile, basicSpendMonthly: 3_500, discretionarySpendAnnual: 12_000, familyContributors: [] }, { ...verdictPlan, monthlySupport: 0 }, { paths: 300 });
assert.ok(overspent.bestOkAtEnteredSpend < 50, "the spending entered fails in most futures under every strategy");
assert.ok(overspent.comparedAtSpendMonthly < overspent.spendNowMonthly * 0.9, "so the strategies are compared at a lower, sustainable level");
assert.ok(overspent.recommended.okOf100 >= 60, "at which the recommended strategy lasts in most futures");

assert.equal(
  decisionCacheKey(verdictProfile, verdictPlan),
  decisionCacheKey(verdictProfile, { ...verdictPlan, cpfPlan: "escalating", payoutStartAge: 68, oneOffTopup: 50_000 }),
  "a finished search is reused while the member tries plans, ages and top-ups",
);
assert.notEqual(decisionCacheKey(verdictProfile, verdictPlan), decisionCacheKey({ ...verdictProfile, bankCash: 1 }, verdictPlan), "a change in savings starts a new search");

// --- Checks added after an independent review of the model ---
const { cohortFullRetirementSum } = await import("../../static/projects/retirement-planning/policy/cpf-years.js");
const { premiumForPayout } = await import("../../static/projects/retirement-planning/policy/cpf-life-plans.js");

// A cash top-up leaves the bank once, and the bank then follows net cash flow.
const saver = { ...womanAt63, bankCash: 150_000, oa: 40_000 };
const noSupport = { ...bare, monthlySupport: 0 };
const cashRun = runPlan(saver, { ...noSupport, oneOffTopup: 50_000, topupSource: "cash" });
const [cash0, cash1, cash2] = cashRun.rows;
assert.equal(cash0.ownTopup, 50_000, "the whole cash top-up is made");
assert.equal(cash0.oaTransfer, 0, "a cash-only top-up takes nothing from the Ordinary Account (OA)");
assert.ok(Math.abs(cash0.bank - 100_000) < 1, "the cash top-up has left the bank in the first year");
assert.ok(cash1.bank > 0 && Math.abs(cash1.bank - (cash0.bank + cash0.netAnnual + cash0.bank * 0.02)) < 1, "and it leaves only once: the next year is last year plus net cash flow and interest");
assert.ok(Math.abs(cash2.bank - (cash1.bank + cash1.netAnnual + cash1.bank * 0.02)) < 1, "the year after follows the same rule");

// An OA transfer leaves the bank alone and comes off the OA.
const oaRun = runPlan(saver, { ...noSupport, oneOffTopup: 30_000, topupSource: "oa-first" });
const untouched = runPlan(saver, noSupport);
assert.equal(oaRun.rows[0].oaTransfer, 30_000, "an OA-first top-up within the OA balance is all transfer");
assert.ok(Math.abs(oaRun.rows[0].bank - untouched.rows[0].bank) < 1, "so the bank is not touched");
assert.ok(untouched.rows[0].oa - oaRun.rows[0].oa >= 29_500, "and the OA is smaller by the amount moved");
assert.ok(oaRun.rows[0].liquidAssets <= untouched.rows[0].liquidAssets - 29_500, "money moved into the RA is no longer spendable");
assert.ok(oaRun.cpfInitialPayout > untouched.cpfInitialPayout + 100, "and it buys a higher payout");

// OA savings are spendable only beyond what the cohort's retirement sum still needs.
const shortOfSum = { ...womanAt63, ra: 100_000, oa: 80_000, propertyPledge: false };
const locked = cohortFullRetirementSum(new Date(shortOfSum.birthDate).getFullYear()) - 100_000;
assert.ok(locked > 50_000 && locked < 80_000, "this member is short of her retirement sum by less than her OA");
const shortRow = runPlan(shortOfSum, noSupport).rows[0];
assert.ok(Math.abs(shortRow.liquidAssets - (shortRow.bank + shortOfSum.marketAssets + shortRow.cpfInvestments + shortRow.oa - locked)) < 1, "the part of the OA that covers the shortfall is not counted as spendable");
const pledgedRow = runPlan({ ...shortOfSum, propertyPledge: true }, noSupport).rows[0];
assert.ok(pledgedRow.liquidAssets > shortRow.liquidAssets + 10_000, "a property pledge halves the sum to set aside and frees more of the OA");

// Yearly top-ups stop once the cash is gone.
const thin = { ...womanAt63, bankCash: 30_000, oa: 0, marketAssets: 0, cpfInvestments: 0 };
const thinRun = runPlan(thin, { ...noSupport, recurringTopupAnnual: 10_000 });
const dryIndex = thinRun.rows.findIndex((row, index) => index > 0 && row.bank <= 0);
assert.ok(dryIndex > 0, "this member runs out of cash");
assert.ok(thinRun.rows.slice(dryIndex).every((row) => row.ownTopup === 0), "and makes no top-up from cash she no longer has");

// The member's own top-up is moved in full even when the family also tops up.
const withFamily = runPlan(profile, { ...plan, oneOffTopup: 20_000, topupSource: "oa-first" });
assert.ok(profile.oa + profile.bankCash >= 20_000 && withFamily.constraints.remainingErsRoom >= 20_000, "the default profile can afford this top-up");
assert.equal(withFamily.rows[0].ownTopup, 20_000, "the amount chosen is the amount moved");

// Already receiving payouts: a top-up now buys more payout, and the premium already
// paid counts against the room left.
const receivingTopup = buildCpfLedger({ ...receiving, bankCash: 100_000 }, { ...bare, oneOffTopup: 50_000, topupSource: "cash" }, 5, [], today);
assert.ok(receivingTopup.rows[0].payoutMonthly > 1_400 + 150 && receivingTopup.rows[0].payoutMonthly < 1_400 + 300, `a $50,000 top-up while receiving adds about $200 a month, got ${Math.round(receivingTopup.rows[0].payoutMonthly - 1_400)}`);
const premiumPaid = premiumForPayout("escalating", 1_400, 65, "female");
assert.ok(Math.abs(estimatePlanPayout("escalating", premiumPaid, 65, "female") - 1_400) < 1, "the premium behind a payout is the payout formula run backwards");
const receivingRoom = getCpfConstraints(receiving, bare).remainingErsRoom;
assert.ok(Math.abs(receivingRoom - Math.max(0, resolveCpfYear(receiving.cpfCohortYear || getCurrentPolicyYear()).ers - premiumPaid)) < 1, "room under the Enhanced Retirement Sum is net of the premium already paid");

// A member on the Basic plan keeps most of her RA, so she says payouts have begun.
const basicReceiving = { ...womanAt63, birthDate: bornYearsAgo(68), ra: 180_000, observedCpfPayout: 1_100, observedCpfPlan: "basic", receivingCpfLife: true };
const basicReceivingLedger = buildCpfLedger(basicReceiving, bare, 5, [], today);
assert.equal(basicReceivingLedger.alreadyReceiving, true, "the profile says payouts have begun");
assert.equal(basicReceivingLedger.rows[0].payoutMonthly, 1_100, "the Basic payout being received is used as it is");
assert.ok(basicReceivingLedger.rows[0].ra > 180_000 * 1.04 - 1_100 * 12 - 1, "and no second annuity premium is taken from her RA");
assert.equal(buildCpfLedger({ ...basicReceiving, receivingCpfLife: false }, bare, 5, [], today).alreadyReceiving, false, "without that answer a large RA reads as payouts not yet begun");

// The search does not depend on the member's current settings.
const otherSettings = analyseDecision(verdictProfile, { ...verdictPlan, cpfPlan: "escalating", payoutStartAge: 68, oneOffTopup: 33_000 }, { paths: 300 });
assert.deepEqual(otherSettings.recommended.option, verdict.recommended.option, "the verdict is the same whatever plan, age and top-up are set");
assert.equal(otherSettings.ranked.length, verdict.ranked.length, "and so is the list of strategies compared");
// Partial top-ups are tried, not only all or nothing.
const sizesTried = new Set(verdict.ranked.map((item) => item.option.oneOffTopup));
assert.ok(sizesTried.size >= 6, `several top-up sizes are compared, got ${sizesTried.size}`);
assert.ok([...sizesTried].some((size) => size > 0 && size < verdictProfile.oa * 0.6), "including part of the OA");
assert.ok(verdict.ranked.some((item) => ![65, 67, 70].includes(item.option.payoutStartAge)), "and the years next to the leading start age");
assert.ok(verdict.ranked.every((item) => Math.abs(item.oaUsed + item.cashUsed - item.option.oneOffTopup) < 1), "every top-up compared is moved in full");
assert.equal(overspent.comparedLevelHolds, true, "the lower spending level is one the savings can carry");

// When every strategy lasts, the payout at 90 decides: the ranking must use it.
const comfortable = analyseDecision({ ...verdictProfile, basicSpendMonthly: 900, discretionarySpendAnnual: 0 }, verdictPlan, { paths: 300 });
assert.ok(comfortable.ranked.every((item) => item.okOf100 >= 97), "at low spending every strategy lasts");
const topFloor = Math.max(...comfortable.ranked.map((item) => item.payoutAt90Today));
assert.ok(comfortable.recommended.payoutAt90Today >= topFloor * 0.98 - 1e-9, "so the recommended one has the highest payout at 90, within the tie margin");
assert.equal(comfortable.recommended.option.cpfPlan, "escalating", "which is an Escalating plan");
assert.ok(comfortable.recommended.option.oneOffTopup > 0, "with a top-up");

// The stress check: one input moved per case, and the answer compared with the base.
const { stressCases, compareToBase, createStressCheck } = await import("../../static/projects/retirement-planning/models/cpf-decision.js");
const givingFamily = { ...verdictProfile, familyContributors: [{ name: "Child", marginalTaxRate: 0.1, amount: 8_000, cadence: "annual", activeYears: 10 }] };
const cases = stressCases(givingFamily, { ...verdictPlan, monthlySupport: 500 }, today);
assert.deepEqual(cases.map((item) => item.id), ["spend-up", "spend-down", "savings-down", "family-stops", "year-older"], "five cases when the family gives and she is under 69");
const byId = Object.fromEntries(cases.map((item) => [item.id, item]));
assert.equal(byId["spend-up"].profile.basicSpendMonthly, Math.round(givingFamily.basicSpendMonthly * 1.15), "spending 15% up");
assert.equal(byId["savings-down"].profile.bankCash, Math.round(givingFamily.bankCash * 0.8), "bank savings a fifth down");
assert.equal(byId["family-stops"].profile.familyContributors.length, 0, "family top-ups removed");
assert.equal(byId["family-stops"].plan.monthlySupport, 0, "and family support removed");
assert.equal(Number(byId["year-older"].profile.birthDate.slice(0, 4)), Number(givingFamily.birthDate.slice(0, 4)) - 1, "born a year earlier");
assert.equal(givingFamily.familyContributors.length, 1, "the profile passed in is left alone");
assert.ok(!stressCases({ ...verdictProfile, familyContributors: [] }, { ...verdictPlan, monthlySupport: 0 }, today).some((item) => item.id === "family-stops"), "no family case when the family gives nothing");
const sameAsBase = compareToBase("spend-up", verdict, verdict);
assert.ok(sameAsBase.moveHolds && sameAsBase.sameMove && sameAsBase.samePlan && sameAsBase.sameAge, "an identical answer reads as unchanged");
const shifted = structuredClone(verdict);
shifted.recommended.option.payoutStartAge += 1;
assert.equal(compareToBase("spend-up", verdict, shifted).sameAge, false, "a later start age is a change");
assert.equal(compareToBase("year-older", verdict, shifted).sameAge, true, "except for someone a year older, where it is the same wait");
shifted.recommended.option.oneOffTopup = 0;
assert.equal(compareToBase("spend-up", verdict, shifted).moveHolds, verdict.recommended.option.oneOffTopup < 2_000, "dropping the top-up is a change of direction");
shifted.recommended.option.oneOffTopup = verdict.recommended.option.oneOffTopup + 60_000;
assert.equal(compareToBase("spend-up", verdict, shifted).sameMove, false, "a much larger top-up is a different amount");
assert.equal(compareToBase("spend-up", verdict, shifted).moveHolds, verdict.recommended.option.oneOffTopup >= 2_000, "but the same direction when the base also tops up");
assert.equal(compareToBase("spend-up", verdict, { ...verdict, comparedAtSpendMonthly: verdict.spendNowMonthly * 0.5, comparedLevelHolds: false }).option, null, "a case where nothing lasts ranks nothing");
// A case whose own spending cannot be carried says so.
const strainedCase = compareToBase("spend-up", verdict, overspent);
assert.equal(strainedCase.lowered, true, "spending no strategy can carry is flagged");
assert.ok(strainedCase.comparedAtSpendMonthly < overspent.spendNowMonthly, "with the level its answer was worked out at");
assert.equal(strainedCase.bestOkAtSpend, overspent.bestOkAtEnteredSpend);
assert.equal(sameAsBase.lowered, false);
// When the base itself was compared at a lower level, the cases move that level.
const aroundLowered = createStressCheck({ ...verdictProfile, basicSpendMonthly: 3_500, discretionarySpendAnnual: 12_000, familyContributors: [] }, { ...verdictPlan, monthlySupport: 0 }, overspent, { paths: 60, now: today });
while (!aroundLowered.step());
const spendDown = aroundLowered.results().find((item) => item.id === "spend-down");
assert.equal(spendDown.lowered, false, "15% under a level the savings can carry is itself carried");
assert.ok(Math.abs(spendDown.comparedAtSpendMonthly - overspent.comparedAtSpendMonthly * 0.85) < 2, "and is 15% under that level, not under the spending entered");
const stress = createStressCheck(verdictProfile, verdictPlan, verdict, { paths: 60, now: today });
let stressSteps = 0;
while (!stress.step()) stressSteps += 1;
assert.equal(stress.results().length, stress.total, "the stress check finishes every case");
assert.ok(stressSteps > stress.total, "one strategy at a time");

// Private links: the figures survive the round trip, and nothing else gets in.
const { encodeShare, decodeShare } = await import("../../static/projects/retirement-planning/share-link.js");
const sharedProfile = { ...structuredClone(DEFAULT_PROFILE.profile), birthDate: "1960-02-03", sex: "female", ra: 123_456, oa: 7_890, receivingCpfLife: true, chronicConditions: ["diabetes"], familyContributors: [{ name: "女儿", marginalTaxRate: 0.07, amount: 4_000, cadence: "annual", activeYears: 5 }] };
const sharedPlan = { ...structuredClone(DEFAULT_PROFILE.plans[0]), id: "plan-x", profileId: "profile-x", cpfPlan: "escalating", payoutStartAge: 67, oneOffTopup: 50_000, monthlySupport: 300 };
const fragment = encodeShare("妈妈", sharedProfile, sharedPlan);
assert.match(fragment, /^p=[A-Za-z0-9_-]+$/, "the link part is safe to put in an address");
const back = decodeShare(`#${fragment}`);
assert.equal(back.name, "妈妈", "the name comes back");
assert.deepEqual(back.profile, sharedProfile, "the profile comes back whole");
assert.equal(back.plan.payoutStartAge, 67);
assert.equal(back.plan.oneOffTopup, 50_000);
assert.equal(back.plan.monthlySupport, 300);
assert.equal("id" in back.plan, false, "the plan's own id does not travel");
const hostile = (payload) => `p=${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
const bad = decodeShare(hostile({ v: 1, n: "<img src=x onerror=alert(1)>", p: { ra: "lots", sex: "<b>", medications: "<script>1</script>", birthDate: "soon", chronicConditions: ["ok", "<i>"], familyContributors: [{ name: "<x>", amount: 5 }, "junk"], insurance: "none", extra: { deep: true }, __proto__: { polluted: true } }, s: { cpfPlan: "gold", payoutStartAge: "70" } }));
assert.equal(bad.name, "img src=x onerror=alert(1)", "markup characters are taken out of a name");
assert.equal(bad.profile.ra, DEFAULT_PROFILE.profile.ra, "text where a number belongs is dropped");
assert.equal(bad.profile.sex, DEFAULT_PROFILE.profile.sex, "an unknown choice is dropped");
assert.equal(bad.profile.medications, "script1/script", "and out of other text");
assert.equal(bad.profile.birthDate, DEFAULT_PROFILE.profile.birthDate, "a date that is not a date is dropped");
assert.deepEqual(bad.profile.chronicConditions, ["ok", "i"], "and out of list entries");
assert.deepEqual(bad.profile.familyContributors, [{ name: "x", marginalTaxRate: 0, amount: 5, cadence: "annual", activeYears: 0 }], "list entries that are not of the right kind are dropped");
assert.deepEqual(bad.profile.insurance, DEFAULT_PROFILE.profile.insurance, "text where a group belongs is dropped");
assert.equal("extra" in bad.profile, false, "fields the planner does not have are ignored");
assert.equal({}.polluted, undefined, "and nothing reaches the object prototype");
assert.equal(bad.plan.cpfPlan, DEFAULT_PROFILE.plans[0].cpfPlan);
assert.equal(bad.plan.payoutStartAge, DEFAULT_PROFILE.plans[0].payoutStartAge);
const everyText = JSON.stringify(bad);
assert.ok(!/[<>"'`&\\]/.test(everyText.replace(/"/g, "")), "no markup character survives anywhere in what a link gives");
// Text a person would really type arrives readable.
const typed = decodeShare(hostile({ v: 1, n: "Ah Ma's plan", p: { medications: "St John's wort & statin", familyContributors: [{ name: "Mum's son", amount: 1 }] }, s: { notes: "R&D" } }));
assert.equal(typed.name, "Ah Ma’s plan", "an apostrophe in a name is kept as a typographic one");
assert.equal(typed.profile.medications, "St John’s wort ＆ statin");
assert.equal(typed.profile.familyContributors[0].name, "Mum’s son");
assert.equal(typed.plan.notes, "R＆D");
assert.equal(decodeShare(hostile({ v: 1, p: {} })).name, "", "a link without a name says so and does not borrow the sample's");
// Figures out of range are ignored: some of them drive loops.
const wild = decodeShare(hostile({ v: 1, n: "x", p: { cpfCohortYear: 1e9, ra: -5, oa: 1e300, bankCash: 1e9, heightCm: 9, birthDate: "0001-01-01", insurance: { shieldProvider: "constructor", shieldPlan: "__proto__" }, familyContributors: [{ name: "a", amount: 1, activeYears: 1e8, marginalTaxRate: 7 }] }, s: { payoutStartAge: 400, equityAllocationPct: 1000 } }));
assert.equal(wild.profile.cpfCohortYear, DEFAULT_PROFILE.profile.cpfCohortYear, "the policy year never comes from a link");
assert.equal(wild.profile.ra, DEFAULT_PROFILE.profile.ra, "a negative balance is ignored");
assert.equal(wild.profile.oa, DEFAULT_PROFILE.profile.oa, "an absurd balance is ignored");
assert.equal(wild.profile.bankCash, DEFAULT_PROFILE.profile.bankCash);
assert.equal(wild.profile.heightCm, DEFAULT_PROFILE.profile.heightCm);
assert.equal(wild.profile.birthDate, DEFAULT_PROFILE.profile.birthDate, "a birth year before 1900 is ignored");
assert.equal(wild.profile.insurance.shieldProvider, DEFAULT_PROFILE.profile.insurance.shieldProvider, "a name every object inherits is not accepted as text");
assert.equal(wild.profile.insurance.shieldPlan, DEFAULT_PROFILE.profile.insurance.shieldPlan);
assert.deepEqual(wild.profile.familyContributors, [{ name: "a", marginalTaxRate: 0, amount: 1, cadence: "annual", activeYears: 0 }]);
assert.equal(wild.plan.payoutStartAge, DEFAULT_PROFILE.plans[0].payoutStartAge);
assert.equal(wild.plan.equityAllocationPct, DEFAULT_PROFILE.plans[0].equityAllocationPct);
const { resolveInsurancePlan } = await import("../../static/projects/retirement-planning/policy/medical-schemes.js");
assert.doesNotThrow(() => resolveInsurancePlan({ shieldProvider: "constructor", shieldPlan: "__proto__", rider: "none" }), "an insurer named like an inherited property is simply unknown");
assert.doesNotThrow(() => analyseDecision(wild.profile, { ...verdictPlan, ...wild.plan }, { paths: 20 }), "and a link full of wild figures still gives a planner that runs");
assert.equal(decodeShare("#p=not-json"), null, "an unreadable link is ignored");
assert.equal(decodeShare("#results"), null, "an ordinary anchor is ignored");
assert.equal(decodeShare(hostile({ v: 2, p: {} })), null, "an unknown version is ignored");

// The planner opens with a real person's figures; links and these checks keep to the
// made-up retiree, so neither moves when her figures are brought up to date.
const { DEFAULT_PROFILE: OPENING_PROFILE } = await import("../../static/projects/retirement-planning/constants.js");
assert.notEqual(OPENING_PROFILE.name, DEFAULT_PROFILE.name, "the opening profile is not the made-up one");
assert.match(OPENING_PROFILE.profile.figuresAsOf, /^\d{4}-\d{2}$/, "and says which month its figures are from");
const opening = decodeShare(encodeShare(OPENING_PROFILE.name, OPENING_PROFILE.profile, { ...OPENING_PROFILE.plans[0], id: "a", profileId: "b" }));
assert.deepEqual(opening.profile, { ...OPENING_PROFILE.profile, cpfCohortYear: DEFAULT_PROFILE.profile.cpfCohortYear }, "her figures survive a private link, month included");
assert.equal(decodeShare(hostile({ v: 1, n: "x", p: { figuresAsOf: "<b>" } })).profile.figuresAsOf, undefined, "a month that is not a month is ignored");
assert.doesNotThrow(() => analyseDecision(OPENING_PROFILE.profile, { ...OPENING_PROFILE.plans[0], id: "a", profileId: "b" }, { paths: 40 }), "and the planner gives her an answer");

console.log("retirement-planning verification passed");
