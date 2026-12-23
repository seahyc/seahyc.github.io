import type { CpfPlanType, PlanData, ProfileData } from "../types.js";
export interface StrategyOption {
    cpfPlan: CpfPlanType;
    payoutStartAge: number;
    oneOffTopup: number;
}
export interface StrategyOutcome {
    option: StrategyOption;
    firstPayout: number;
    premiumAtStart: number;
    payoutAt80Today: number;
    payoutAt90Today: number;
    okOf100: number;
    okShare: number;
    medianBreachAge: number | null;
    longLifeRedOf100: number;
    liquidAtStart: number;
    estateAt75: number;
    estateAtMedian: number;
    oaUsed: number;
    cashUsed: number;
    safeSpendMonthly: number | null;
}
export interface PairComparison {
    crossoverAge: number | null;
    aliveAtCrossover: number;
}
export interface LongevityCheck {
    scenario: "shorter" | "longer";
    recommendedOkOf100: number;
    twin: StrategyOption;
    twinOkOf100: number;
}
export interface DecisionAnalysis {
    spendNowMonthly: number;
    comparedAtSpendMonthly: number;
    comparedLevelHolds: boolean;
    bestOkAtEnteredSpend: number;
    target: number;
    ranked: StrategyOutcome[];
    equallySafe: number;
    recommended: StrategyOutcome;
    current: StrategyOutcome;
    doNothing: StrategyOutcome;
    samePlanAlternatives: StrategyOutcome[];
    startAt65: StrategyOutcome;
    noTopup: StrategyOutcome;
    bestWithTopup: StrategyOutcome | null;
    ongoing: {
        ownAnnual: number;
        familyAnnual: number;
        supportMonthly: number;
    };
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
export declare function createDecisionSearch(profile: ProfileData, plan: PlanData, options?: DecisionOptions): {
    readonly total: number;
    readonly done: number;
    step(): boolean;
    result(): DecisionAnalysis | null;
    outcomeFor(option: StrategyOption, source?: string, safe?: boolean): StrategyOutcome;
};
export declare function analyseDecision(profile: ProfileData, plan: PlanData, options?: DecisionOptions): DecisionAnalysis;
export type DecisionSearch = ReturnType<typeof createDecisionSearch>;
export declare function decisionCacheKey(profile: ProfileData, plan: PlanData): string;
