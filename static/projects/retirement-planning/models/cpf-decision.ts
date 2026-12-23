import { runPlan, SPENDING_INFLATION, type MedicalEstimate } from "./cashflow.js";
import { defaultSeed, simulateFutures } from "./futures.js";
import { hashSeed } from "./rng.js";
import { rawCalibrationRatio } from "./cpf-life.js";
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
// The search runs in two passes. The first covers both plans, every start age from 65
// to 70, and seven top-up sizes from nothing to the whole Ordinary Account (OA) plus
// spare cash. The second tries the sizes in between, around the leader and around the
// strategy that lasts in the most futures. The member's own settings are not part of the search, so the
// answer is the same whatever they are set to.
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
  // False when even the lowest spending level tried fails in most futures: the
  // comparison level is then a floor, not a level the savings can carry.
  comparedLevelHolds: boolean;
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
  // The top-up strategy in which money lasts in the most futures, or null when there
  // is no room or no money to move.
  bestWithTopup: StrategyOutcome | null;
  // Top-ups every strategy counts in addition to the one-off: the member's own yearly
  // top-up, the family's first-year top-ups, and monthly support.
  ongoing: { ownAnnual: number; familyAnnual: number; supportMonthly: number };
  // Ratio applied to model payouts to match the member's own CPF figure (1 = none),
  // and whether it hit the limit of what the model will follow.
  calibration: number;
  calibrationClamped: boolean;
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
// Top-up sizes smaller than this, or closer together than this, are not worth a row.
const MIN_TOPUP = 2000;
const MIN_TOPUP_GAP = 5000;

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

  // Top-up sizes: none; a quarter, half, three quarters and all of the OA; then the OA
  // plus half the spare cash, and plus all of it. Spare cash is what is left after two
  // years of spending stays in the bank. The futures decide which sizes are affordable.
  const oaAvailable = Math.max(0, profile.oa);
  const cashSpare = Math.max(0, profile.bankCash - spendNow * 24);
  const sizes = [0.25, 0.5, 0.75, 1].map((share) => oaAvailable * share)
    .concat([oaAvailable + cashSpare / 2, oaAvailable + cashSpare])
    .map((size) => roundDown(Math.min(room, size), 1000))
    .sort((x, y) => y - x);
  // Largest first, so the biggest size always survives the thinning.
  const topups: number[] = [];
  sizes.forEach((size) => {
    const last = topups[topups.length - 1];
    if (size >= MIN_TOPUP && (last === undefined || last - size >= MIN_TOPUP_GAP)) topups.push(size);
  });
  topups.push(0);
  topups.reverse();

  const ages: number[] = [];
  for (let age = earliest; age <= 70; age += 1) ages.push(age);

  const options_: StrategyOption[] = [];
  const seen = new Set<string>();
  const add = (option: StrategyOption) => {
    const key = optionKey(option);
    if (seen.has(key)) return;
    seen.add(key);
    options_.push(option);
  };
  const PLANS = ["standard", "escalating"] as const;
  PLANS.forEach((cpfPlan) => ages.forEach((payoutStartAge) => topups.forEach((oneOffTopup) => add({ cpfPlan, payoutStartAge, oneOffTopup }))));
  const doNothingOption: StrategyOption = { cpfPlan: "standard", payoutStartAge: 70, oneOffTopup: 0 };
  add(doNothingOption);
  // The member's own settings: measured against the same futures, never a candidate.
  const currentOption: StrategyOption = { cpfPlan: plan.cpfPlan, payoutStartAge: Math.min(70, Math.max(earliest, plan.payoutStartAge)), oneOffTopup: Math.max(0, plan.oneOffTopup || 0) };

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
  let stage: "grid" | "refine" = "grid";
  let rescaled = false;
  let bestOkAtEnteredSpend = 0;
  let comparedLevelHolds = true;

  const evaluated = () => options_.slice(0, cursor).map((option) => evaluate(option));

  // After the first pass at the spending entered: if money runs short in most futures
  // whatever is chosen, find the level the best strategy sustains and start again there.
  function rescale(): boolean {
    const all = evaluated();
    const best = all.reduce((top, item) => (item.okShare > top.okShare ? item : top), all[0] as StrategyOutcome);
    bestOkAtEnteredSpend = Math.round(best.okShare * 100);
    if (best.okShare >= OUT_OF_REACH) return false;
    let low = 0.15;
    let high = 1;
    comparedLevelHolds = run(best.option, low, 1, SAFE_SPEND_PATHS).okShare >= SUSTAINABLE_SHARE;
    if (comparedLevelHolds) {
      for (let step = 0; step < 7; step += 1) {
        const mid = (low + high) / 2;
        if (run(best.option, mid, 1, SAFE_SPEND_PATHS).okShare >= SUSTAINABLE_SHARE) low = mid;
        else high = mid;
      }
    }
    compareScale = low;
    outcomes = new Map<string, StrategyOutcome>();
    return true;
  }

  // Second pass: around the leader and around the strategy that lasts in the most
  // futures, try the top-up sizes half-way to the sizes next to theirs, on both plans
  // and one year either side.
  function addNeighbours(): void {
    const all = evaluated();
    const leader = (rank(all).ranked[0] as StrategyOutcome).option;
    const safest = all.reduce((top, item) => (item.okShare > top.okShare ? item : top), all[0] as StrategyOutcome).option;
    [leader, safest].forEach((anchor) => {
      const index = topups.indexOf(anchor.oneOffTopup);
      if (index < 0) return;
      const between: number[] = [];
      [topups[index - 1], topups[index + 1]].forEach((next) => {
        if (next === undefined) return;
        const mid = roundDown((next + anchor.oneOffTopup) / 2, 1000);
        if (Math.abs(mid - anchor.oneOffTopup) >= MIN_TOPUP && Math.abs(mid - next) >= MIN_TOPUP) between.push(mid);
      });
      const agesNear = [anchor.payoutStartAge - 1, anchor.payoutStartAge, anchor.payoutStartAge + 1].filter((age) => age >= earliest && age <= 70);
      PLANS.forEach((cpfPlan) => agesNear.forEach((payoutStartAge) => between.forEach((oneOffTopup) => add({ cpfPlan, payoutStartAge, oneOffTopup }))));
    });
  }

  function finish(): DecisionAnalysis {
    const all = evaluated();
    const { ranked, equallySafe } = rank(all);
    const recommended = withSafeSpend(ranked[0] as StrategyOutcome);
    const rec = recommended.option;
    const samePlanAlternatives = (["standard", "escalating", "basic"] as const)
      .filter((cpfPlan) => cpfPlan !== rec.cpfPlan)
      .map((cpfPlan) => evaluate({ ...rec, cpfPlan }));
    const startAt65 = evaluate({ ...rec, payoutStartAge: earliest });
    const noTopup = evaluate({ ...rec, oneOffTopup: 0 });
    const withTopup = all.filter((item) => item.option.oneOffTopup > 0);
    const bestWithTopup = withTopup.length
      ? withTopup.reduce((top, item) => (item.okShare > top.okShare ? item : top), withTopup[0] as StrategyOutcome)
      : null;
    const twin: StrategyOption = { ...rec, cpfPlan: rec.cpfPlan === "escalating" ? "standard" : "escalating" };
    const longevity: LongevityCheck[] = ([["shorter", 1.6], ["longer", 0.65]] as const).map(([scenario, riskScale]) => ({
      scenario,
      recommendedOkOf100: Math.round(run(rec, compareScale, riskScale, paths).okShare * 100),
      twin,
      twinOkOf100: Math.round(run(twin, compareScale, riskScale, paths).okShare * 100),
    }));
    const rawCalibration = rawCalibrationRatio(profile, options.now);
    analysis = {
      spendNowMonthly: spendNow,
      comparedAtSpendMonthly: spendNow * compareScale,
      comparedLevelHolds,
      bestOkAtEnteredSpend,
      target,
      ranked,
      equallySafe,
      recommended,
      current: withSafeSpend(evaluate(currentOption, plan.topupSource), plan.topupSource),
      doNothing: withSafeSpend(evaluate(doNothingOption)),
      samePlanAlternatives,
      startAt65,
      noTopup,
      bestWithTopup,
      ongoing: {
        ownAnnual: Math.max(0, plan.recurringTopupAnnual || 0),
        familyAnnual: Math.max(base.rows[0]?.familyTopup ?? 0, base.rows[1]?.familyTopup ?? 0),
        supportMonthly: Math.max(0, plan.monthlySupport || 0),
      },
      calibration: base.cpfCalibration,
      calibrationClamped: rawCalibration !== null && Math.abs(rawCalibration - base.cpfCalibration) > 0.005,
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
    get total(): number {
      return options_.length + 1;
    },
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
      if (stage === "grid") {
        if (!rescaled) {
          rescaled = true;
          if (rescale()) {
            // Start the first pass again at the lower spending level.
            cursor = 0;
            return false;
          }
        }
        stage = "refine";
        addNeighbours();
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

// How far the answer can be trusted when the figures entered are a little off.
//
// Nobody knows their spending to the dollar, savings move, and family help can stop.
// Each case below changes one input, runs the whole search again, and reports whether
// the answer moved. A step that survives every case can be taken without first
// pinning those inputs down. The cases use fewer futures than the main search: they
// are asked only whether the answer changes, not by how many futures.

export type StressId = "spend-up" | "spend-down" | "savings-down" | "family-stops" | "year-older";

export interface StressCase {
  id: StressId;
  profile: ProfileData;
  plan: PlanData;
}

export interface StressResult {
  id: StressId;
  // Null when no strategy lasts in this case, so the search ranks nothing.
  option: StrategyOption | null;
  okOf100: number;
  // True when this case's spending cannot be carried by any strategy, so its answer
  // was worked out at the lower level given here. `bestOkAtSpend` is how many futures
  // of 100 last at the case's own spending under the best strategy.
  lowered: boolean;
  comparedAtSpendMonthly: number;
  bestOkAtSpend: number;
  // The step for today points the same way: money moved into the RA in both, or in
  // neither. The amount may differ.
  moveHolds: boolean;
  // The same amount moved into the RA now, give or take a sixth.
  sameMove: boolean;
  samePlan: boolean;
  // For "year-older" the same age, or one year later, counts as the same: the wait
  // from today is what was chosen.
  sameAge: boolean;
}

// The share by which spending and savings are moved in the stress cases.
export const STRESS_SPEND_SHARE = 0.15;
export const STRESS_SAVINGS_SHARE = 0.2;
const STRESS_PATHS = 400;
const SAME_MOVE_SHARE = 1 / 6;
const SAME_MOVE_FLOOR = 10000;

export function stressCases(profile: ProfileData, plan: PlanData, now = new Date()): StressCase[] {
  const cases: StressCase[] = [];
  const add = (id: StressId, change: (p: ProfileData, s: PlanData) => void) => {
    const p = structuredClone(profile);
    const s = structuredClone(plan);
    change(p, s);
    cases.push({ id, profile: p, plan: s });
  };
  const scaleSpend = (factor: number) => (p: ProfileData) => {
    p.basicSpendMonthly = Math.round(p.basicSpendMonthly * factor);
    p.discretionarySpendAnnual = Math.round(p.discretionarySpendAnnual * factor);
  };
  if (monthlySpend(profile) > 0) {
    add("spend-up", scaleSpend(1 + STRESS_SPEND_SHARE));
    add("spend-down", scaleSpend(1 - STRESS_SPEND_SHARE));
  }
  if (profile.bankCash + profile.marketAssets > 0) {
    add("savings-down", (p) => {
      p.bankCash = Math.round(p.bankCash * (1 - STRESS_SAVINGS_SHARE));
      p.marketAssets = Math.round(p.marketAssets * (1 - STRESS_SAVINGS_SHARE));
    });
  }
  const familyGives = profile.familyContributors.some((item) => item.amount > 0 && item.activeYears > 0) || (plan.monthlySupport || 0) > 0;
  if (familyGives) {
    add("family-stops", (p, s) => {
      p.familyContributors = [];
      s.monthlySupport = 0;
    });
  }
  const born = new Date(profile.birthDate);
  if (!Number.isNaN(born.getTime())) {
    const ageNextYear = (now.getTime() - born.getTime()) / (365.25 * 24 * 3600 * 1000) + 1;
    if (ageNextYear < 70) {
      add("year-older", (p) => {
        p.birthDate = `${born.getUTCFullYear() - 1}${p.birthDate.slice(4)}`;
      });
    }
  }
  return cases;
}

function wasLowered(analysis: DecisionAnalysis): boolean {
  return analysis.comparedAtSpendMonthly < analysis.spendNowMonthly - 1;
}

function rankedNothing(analysis: DecisionAnalysis): boolean {
  return wasLowered(analysis) && !analysis.comparedLevelHolds;
}

export function compareToBase(id: StressId, base: DecisionAnalysis, other: DecisionAnalysis): StressResult {
  const level = { lowered: wasLowered(other), comparedAtSpendMonthly: other.comparedAtSpendMonthly, bestOkAtSpend: other.bestOkAtEnteredSpend };
  if (rankedNothing(other)) return { id, option: null, okOf100: other.recommended.okOf100, ...level, moveHolds: false, sameMove: false, samePlan: false, sameAge: false };
  const a = base.recommended.option;
  const b = other.recommended.option;
  const tolerance = Math.max(SAME_MOVE_FLOOR, a.oneOffTopup * SAME_MOVE_SHARE);
  const bothNone = a.oneOffTopup < MIN_TOPUP && b.oneOffTopup < MIN_TOPUP;
  const bothSome = a.oneOffTopup >= MIN_TOPUP && b.oneOffTopup >= MIN_TOPUP;
  return {
    id,
    option: b,
    okOf100: other.recommended.okOf100,
    ...level,
    moveHolds: bothNone || bothSome,
    sameMove: bothNone || (bothSome && Math.abs(a.oneOffTopup - b.oneOffTopup) <= tolerance),
    samePlan: a.cpfPlan === b.cpfPlan,
    sameAge: b.payoutStartAge === a.payoutStartAge || (id === "year-older" && b.payoutStartAge === a.payoutStartAge + 1),
  };
}

// Runs the stress cases one strategy at a time, like the main search, so a browser
// stays responsive. `results()` grows as each case finishes.
export function createStressCheck(profile: ProfileData, plan: PlanData, base: DecisionAnalysis, options: DecisionOptions = {}) {
  // When the base answer was worked out at a lower spending level than the one
  // entered, the cases move that level. Moving the entered one would land every case
  // back on the same sustainable level and test nothing.
  let around = profile;
  if (wasLowered(base) && base.spendNowMonthly > 0) {
    const factor = base.comparedAtSpendMonthly / base.spendNowMonthly;
    around = { ...structuredClone(profile), basicSpendMonthly: profile.basicSpendMonthly * factor, discretionarySpendAnnual: profile.discretionarySpendAnnual * factor };
  }
  const cases = rankedNothing(base) ? [] : stressCases(around, plan, options.now ?? new Date());
  const results: StressResult[] = [];
  let search: DecisionSearch | null = null;
  return {
    total: cases.length,
    get done(): number {
      return results.length;
    },
    results(): StressResult[] {
      return results;
    },
    step(): boolean {
      const next = cases[results.length];
      if (!next) return true;
      search ??= createDecisionSearch(next.profile, next.plan, { ...options, paths: options.paths ?? STRESS_PATHS });
      if (search.step()) {
        results.push(compareToBase(next.id, base, search.result() as DecisionAnalysis));
        search = null;
      }
      return results.length >= cases.length;
    },
  };
}

export type StressCheck = ReturnType<typeof createStressCheck>;
