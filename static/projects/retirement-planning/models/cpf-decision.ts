import { runPlan, SPENDING_INFLATION, type MedicalEstimate } from "./cashflow.js";
import { defaultSeed, simulateFutures } from "./futures.js";
import { hashSeed } from "./rng.js";
import { getCpfConstraints } from "../policy/cpf-validation.js";
import type { CpfPlanType, PlanData, ProfileData } from "../types.js";

// The CPF LIFE decision, worked through to an answer.
//
// Three choices are open to a member before payouts start: which plan, what age to
// start (65 to 70), and how much more to move into the Retirement Account (RA). Each
// combination is a strategy. Every strategy meets the same simulated futures (same
// seed), so differences between them are not noise between runs.
//
// The rule, in order:
//   1. Count the futures out of 100 in which her money lasts at the spending she
//      entered. Strategies within 3 of the best count as equally safe: the simulation
//      cannot tell them apart, and neither can anyone's life.
//   2. Among those, take the highest CPF LIFE payout at 90 in today's dollars. When
//      money does run out it is almost always because she lived long, and by then the
//      payout is what she lives on.
//   3. If still tied, lock away less money, then start sooner.
//
// When the spending entered is so high that money runs short in most futures whatever
// is chosen, step 1 would be comparing failures. The strategies are then compared at
// the spending level the best of them can sustain in 80 of 100 futures, and the
// interface says so.
//
// "Lasting" is the futures engine's own test: liquid savings never fall under the
// minimum emergency reserve.

export interface StrategyOption {
  cpfPlan: CpfPlanType;
  payoutStartAge: number;
  oneOffTopup: number;
}

export interface StrategyOutcome {
  option: StrategyOption;
  // First monthly payout, and the premium behind it.
  firstPayout: number;
  premiumAtStart: number;
  // Monthly payout at 80 and 90 in today's dollars.
  payoutAt80Today: number;
  payoutAt90Today: number;
  // Futures out of 100 in which money lasts at the spending entered in the profile.
  okOf100: number;
  okShare: number;
  // Among the futures where money runs short: the typical age it happens, and how
  // many (out of 100 futures) are long lives.
  medianBreachAge: number | null;
  longLifeRedOf100: number;
  // Liquid savings on the day payouts start, and what her family would receive in
  // total if she died at 75 or at her median age.
  liquidAtStart: number;
  estateAt75: number;
  estateAtMedian: number;
  // OA money and cash used by the one-off top-up.
  oaUsed: number;
  cashUsed: number;
  // Most she can spend each month in today's dollars with money lasting in 90 of 100
  // futures. Worked out only for the strategies the interface shows.
  safeSpendMonthly: number | null;
}

export interface PairComparison {
  // Age at which total payouts under `later` catch up with `earlier`, and the chance
  // (0 to 1) that she is alive then. null when they never cross within the horizon.
  crossoverAge: number | null;
  aliveAtCrossover: number;
}

export interface LongevityCheck {
  // "shorter": risk of death each year 60% higher. "longer": 35% lower.
  scenario: "shorter" | "longer";
  recommendedOkOf100: number;
  // The same strategy on the other plan (Standard for Escalating, and the reverse).
  twin: StrategyOption;
  twinOkOf100: number;
}

export interface DecisionAnalysis {
  spendNowMonthly: number;
  // Monthly spending the strategies were compared at. Equal to spendNowMonthly unless
  // that level fails in most futures under every strategy.
  comparedAtSpendMonthly: number;
  // Best "futures that last" out of 100 at the spending entered.
  bestOkAtEnteredSpend: number;
  target: number;
  // Recommended first, then the other equally safe strategies, then the rest.
  ranked: StrategyOutcome[];
  // How many of `ranked`, from the top, count as equally safe.
  equallySafe: number;
  recommended: StrategyOutcome;
  // The plan as currently set in the app, and what happens if nothing is decided
  // (CPF puts a member on the Standard plan at 70).
  current: StrategyOutcome;
  doNothing: StrategyOutcome;
  // Same start age and top-up as the recommendation, other plans.
  samePlanAlternatives: StrategyOutcome[];
  // Same plan and top-up, starting at 65.
  startAt65: StrategyOutcome;
  // Same plan and start age, no top-up.
  noTopup: StrategyOutcome;
  escalatingVsStandard: PairComparison;
  deferVs65: PairComparison;
  longevity: LongevityCheck[];
  medianAge: number;
  currentAge: number;
  evaluations: number;
}

export interface DecisionOptions {
  paths?: number;
  target?: number;
  now?: Date;
}

const SEARCH_PATHS = 1000;
const SAFE_SPEND_PATHS = 300;
const TARGET_OK = 0.9;
const SPEND_LOW = 0.3;
const SPEND_HIGH = 2.5;
const BISECTION_STEPS = 8;
// Strategies within this many futures (out of 100) of the best count as equally safe.
const SAFE_BAND = 3;
// Below this share of futures lasting under the best strategy, the spending entered is
// treated as out of reach and the comparison moves to a sustainable level.
const OUT_OF_REACH = 0.5;
const SUSTAINABLE_SHARE = 0.8;
// Payouts at 90 within this share of each other count as tied.
const FLOOR_TIE = 0.02;

function optionKey(option: StrategyOption): string {
  return `${option.cpfPlan}|${option.payoutStartAge}|${Math.round(option.oneOffTopup)}`;
}

function monthlySpend(profile: ProfileData): number {
  return profile.basicSpendMonthly + profile.discretionarySpendAnnual / 12;
}

function roundDown(value: number, step: number): number {
  return Math.max(0, Math.floor(value / step) * step);
}

// A decision search that can be advanced one strategy at a time, so a browser can keep
// the page responsive while it runs. `analyseDecision` runs it to the end.
export function createDecisionSearch(profile: ProfileData, plan: PlanData, options: DecisionOptions = {}) {
  const paths = options.paths ?? SEARCH_PATHS;
  const target = options.target ?? TARGET_OK;
  const medicalCache = new Map<number, MedicalEstimate>();
  // Work on copies: the interface edits its profile and plan objects in place, and a
  // search that takes several ticks must not see them change half-way.
  profile = structuredClone(profile);
  plan = structuredClone(plan);
  const seed = defaultSeed(profile, plan);
  const spendNow = monthlySpend(profile);
  let evaluations = 0;

  const base = runPlan(profile, plan, { medicalCache });
  const currentAge = base.currentAge;
  const constraints = getCpfConstraints(profile, plan);
  const room = constraints.remainingErsRoom;
  const earliest = Math.min(70, Math.max(65, currentAge));

  // Top-up levels: none; all the OA will bear; OA plus half the spare cash; OA plus
  // all of it, where spare cash is what is left after two years of spending stays in
  // the bank. The futures decide whether the larger ones are affordable.
  const oaOnly = roundDown(Math.min(room, Math.max(0, profile.oa)), 1000);
  const cashSpare = Math.max(0, profile.bankCash - spendNow * 24);
  const topups = [0];
  [oaOnly, roundDown(Math.min(room, Math.max(0, profile.oa) + cashSpare / 2), 1000), roundDown(Math.min(room, Math.max(0, profile.oa) + cashSpare), 1000)].forEach((level) => {
    const last = topups[topups.length - 1] ?? 0;
    if (level - last >= 5000) topups.push(level);
  });

  const ages = [65, 67, 70].filter((age) => age >= earliest);
  if (!ages.length) ages.push(earliest);
  if (!ages.includes(earliest)) ages.unshift(earliest);

  const options_: StrategyOption[] = [];
  const seen = new Set<string>();
  const add = (option: StrategyOption) => {
    const key = optionKey(option);
    if (seen.has(key)) return;
    seen.add(key);
    options_.push(option);
  };
  (["standard", "escalating"] as const).forEach((cpfPlan) => ages.forEach((payoutStartAge) => topups.forEach((oneOffTopup) => add({ cpfPlan, payoutStartAge, oneOffTopup }))));
  const currentOption: StrategyOption = { cpfPlan: plan.cpfPlan, payoutStartAge: Math.min(70, Math.max(earliest, plan.payoutStartAge)), oneOffTopup: Math.max(0, plan.oneOffTopup || 0) };
  add(currentOption);
  add({ cpfPlan: "standard", payoutStartAge: 70, oneOffTopup: 0 });

  let outcomes = new Map<string, StrategyOutcome>();
  // Spending level the strategies are compared at, as a multiple of the spending entered.
  let compareScale = 1;
  // Every strategy the search proposes takes OA money first. The plan as the member
  // has set it keeps its own funding source.
  const OA_FIRST = "oa-first";
  function planFor(option: StrategyOption, source: string): PlanData {
    return { ...plan, cpfPlan: option.cpfPlan, payoutStartAge: option.payoutStartAge, oneOffTopup: option.oneOffTopup, topupSource: source };
  }

  function run(option: StrategyOption, scale: number, riskScale: number, runPaths: number, source = OA_FIRST) {
    const scaled: ProfileData = scale === 1 ? profile : { ...profile, basicSpendMonthly: profile.basicSpendMonthly * scale, discretionarySpendAnnual: profile.discretionarySpendAnnual * scale };
    const planData = planFor(option, source);
    const result = runPlan(scaled, planData, riskScale === 1 ? { medicalCache } : { medicalCache, riskScale });
    const futures = simulateFutures(result, scaled, planData, { seed, paths: runPaths });
    evaluations += 1;
    return { result, futures, okShare: futures.okCount / futures.paths };
  }

  function safeSpend(option: StrategyOption, source: string): number {
    if (run(option, SPEND_LOW, 1, SAFE_SPEND_PATHS, source).okShare < target) return 0;
    let low = SPEND_LOW;
    let high = SPEND_HIGH;
    for (let step = 0; step < BISECTION_STEPS; step += 1) {
      const mid = (low + high) / 2;
      if (run(option, mid, 1, SAFE_SPEND_PATHS, source).okShare >= target) low = mid;
      else high = mid;
    }
    return spendNow * low;
  }

  function evaluate(option: StrategyOption, source = OA_FIRST): StrategyOutcome {
    const key = `${optionKey(option)}|${source === "cash" ? "cash" : OA_FIRST}`;
    const cached = outcomes.get(key);
    if (cached) return cached;
    const { result, futures, okShare } = run(option, compareScale, 1, paths, source);
    const rows = result.rows;
    const first = rows[0];
    const rowAt = (age: number) => rows.find((row) => row.age >= age) ?? rows[rows.length - 1];
    const today = (age: number) => {
      const row = rowAt(age);
      if (!row) return 0;
      return (row.payoutAnnual / 12) / Math.pow(1 + SPENDING_INFLATION, row.yearOffset);
    };
    const startRow = rows.find((row) => row.payoutAnnual > 0);
    const oaUsed = first?.oaTransfer ?? 0;
    const breachAges = futures.redFutures.map((item) => item.breachAge).sort((x, y) => x - y);
    const longLife = futures.redFutures.filter((item) => item.cause === "longevity").length;
    const outcome: StrategyOutcome = {
      option,
      firstPayout: result.cpfInitialPayout,
      premiumAtStart: result.cpfPremiumAtStart,
      payoutAt80Today: today(80),
      payoutAt90Today: today(90),
      okOf100: Math.round(okShare * 100),
      okShare,
      medianBreachAge: breachAges.length ? (breachAges[Math.floor(breachAges.length / 2)] ?? null) : null,
      longLifeRedOf100: Math.round((longLife / futures.paths) * 100),
      liquidAtStart: startRow?.liquidAssets ?? first?.liquidAssets ?? 0,
      estateAt75: rowAt(75)?.estateEquivalent ?? 0,
      estateAtMedian: rowAt(result.medianAge)?.estateEquivalent ?? 0,
      oaUsed,
      cashUsed: Math.max(0, (first?.ownTopup ?? 0) - oaUsed),
      safeSpendMonthly: null,
    };
    outcomes.set(key, outcome);
    return outcome;
  }

  function withSafeSpend(outcome: StrategyOutcome, source = OA_FIRST): StrategyOutcome {
    if (outcome.safeSpendMonthly === null) outcome.safeSpendMonthly = safeSpend(outcome.option, source);
    return outcome;
  }

  // Total payouts under `later` catch up with `earlier` at this age.
  function compare(earlier: StrategyOption, later: StrategyOption): PairComparison {
    const a = runPlan(profile, planFor(earlier, OA_FIRST), { medicalCache }).rows;
    const b = runPlan(profile, planFor(later, OA_FIRST), { medicalCache }).rows;
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      const rowA = a[i];
      const rowB = b[i];
      if (!rowA || !rowB) break;
      if (rowB.cumulativePayouts > 0 && rowB.cumulativePayouts >= rowA.cumulativePayouts && rowA.cumulativePayouts > 0) {
        return { crossoverAge: rowB.age + 1, aliveAtCrossover: a[Math.min(a.length - 1, i + 1)]?.survival ?? rowA.survival };
      }
    }
    return { crossoverAge: null, aliveAtCrossover: 0 };
  }

  function rank(list: StrategyOutcome[]): { ranked: StrategyOutcome[]; equallySafe: number } {
    const bestShare = Math.max(...list.map((item) => item.okShare));
    const safe = list.filter((item) => item.okShare >= bestShare - SAFE_BAND / 100);
    const topFloor = Math.max(...safe.map((item) => item.payoutAt90Today));
    const byFloor = (x: StrategyOutcome, y: StrategyOutcome) => y.payoutAt90Today - x.payoutAt90Today;
    const finalists = safe.filter((item) => item.payoutAt90Today >= topFloor * (1 - FLOOR_TIE));
    finalists.sort((x, y) => (x.option.oneOffTopup - y.option.oneOffTopup) || (x.option.payoutStartAge - y.option.payoutStartAge) || byFloor(x, y));
    const winner = finalists[0] as StrategyOutcome;
    const restSafe = safe.filter((item) => item !== winner).sort(byFloor);
    const others = list.filter((item) => !safe.includes(item)).sort((x, y) => y.okShare - x.okShare);
    return { ranked: [winner, ...restSafe, ...others], equallySafe: safe.length };
  }

  let cursor = 0;
  let analysis: DecisionAnalysis | null = null;

  function finish(): DecisionAnalysis {
    let all = options_.map((option) => evaluate(option));
    const bestAtEntered = all.reduce((best, item) => (item.okShare > best.okShare ? item : best), all[0] as StrategyOutcome);
    if (bestAtEntered.okShare < OUT_OF_REACH) {
      let low = 0.15;
      let high = 1;
      for (let step = 0; step < 7; step += 1) {
        const mid = (low + high) / 2;
        if (run(bestAtEntered.option, mid, 1, SAFE_SPEND_PATHS).okShare >= SUSTAINABLE_SHARE) low = mid;
        else high = mid;
      }
      compareScale = low;
      outcomes = new Map<string, StrategyOutcome>();
      all = options_.map((option) => evaluate(option));
    }
    const { ranked, equallySafe } = rank(all);
    const recommended = withSafeSpend(ranked[0] as StrategyOutcome);
    const rec = recommended.option;
    const samePlanAlternatives = (["standard", "escalating", "basic"] as const)
      .filter((cpfPlan) => cpfPlan !== rec.cpfPlan)
      .map((cpfPlan) => evaluate({ ...rec, cpfPlan }));
    const startAt65 = evaluate({ ...rec, payoutStartAge: earliest });
    const noTopup = evaluate({ ...rec, oneOffTopup: 0 });
    const twin: StrategyOption = { ...rec, cpfPlan: rec.cpfPlan === "escalating" ? "standard" : "escalating" };
    const longevity: LongevityCheck[] = ([["shorter", 1.6], ["longer", 0.65]] as const).map(([scenario, riskScale]) => ({
      scenario,
      recommendedOkOf100: Math.round(run(rec, compareScale, riskScale, paths).okShare * 100),
      twin,
      twinOkOf100: Math.round(run(twin, compareScale, riskScale, paths).okShare * 100),
    }));
    analysis = {
      spendNowMonthly: spendNow,
      comparedAtSpendMonthly: spendNow * compareScale,
      bestOkAtEnteredSpend: Math.round(bestAtEntered.okShare * 100),
      target,
      ranked,
      equallySafe,
      recommended,
      current: withSafeSpend(evaluate(currentOption, plan.topupSource), plan.topupSource),
      doNothing: withSafeSpend(evaluate({ cpfPlan: "standard", payoutStartAge: 70, oneOffTopup: 0 })),
      samePlanAlternatives,
      startAt65,
      noTopup,
      escalatingVsStandard: compare({ ...rec, cpfPlan: "standard" }, { ...rec, cpfPlan: "escalating" }),
      deferVs65: compare({ ...rec, payoutStartAge: earliest }, { ...rec, payoutStartAge: Math.max(rec.payoutStartAge, Math.min(70, earliest + 2)) }),
      longevity,
      medianAge: base.medianAge,
      currentAge,
      evaluations,
    };
    return analysis;
  }

  return {
    total: options_.length + 1,
    get done(): number {
      return analysis ? options_.length + 1 : cursor;
    },
    // Evaluates one more strategy. Returns true when the analysis is complete.
    step(): boolean {
      if (analysis) return true;
      if (cursor < options_.length) {
        evaluate(options_[cursor] as StrategyOption);
        cursor += 1;
        return false;
      }
      finish();
      return true;
    },
    result(): DecisionAnalysis | null {
      return analysis;
    },
    // Outcome for any one strategy against the same futures, for the interface to show
    // where the member's own settings stand. Cached, so asking again is free.
    outcomeFor(option: StrategyOption, source = OA_FIRST, safe = false): StrategyOutcome {
      const outcome = evaluate({ ...option, payoutStartAge: Math.min(70, Math.max(earliest, option.payoutStartAge)), oneOffTopup: Math.max(0, option.oneOffTopup || 0) }, source);
      return safe ? withSafeSpend(outcome, source) : outcome;
    },
  };
}

export function analyseDecision(profile: ProfileData, plan: PlanData, options: DecisionOptions = {}): DecisionAnalysis {
  const search = createDecisionSearch(profile, plan, options);
  while (!search.step()) {
    // run to completion
  }
  return search.result() as DecisionAnalysis;
}

export type DecisionSearch = ReturnType<typeof createDecisionSearch>;

// Everything the search depends on apart from the three choices it compares. Two
// states with the same key give the same answer, so the interface can keep a finished
// search while the member tries different plans, ages and top-ups.
export function decisionCacheKey(profile: ProfileData, plan: PlanData): string {
  const { cpfPlan, payoutStartAge, oneOffTopup, topupSource, name, notes, ...rest } = plan;
  void cpfPlan; void payoutStartAge; void oneOffTopup; void topupSource; void name; void notes;
  return String(hashSeed(JSON.stringify([profile, rest])));
}
