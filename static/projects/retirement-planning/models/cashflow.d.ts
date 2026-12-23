import { estimateMedicalCosts } from "./medical-costs.js";
import type { PlanData, PlanRunResult, ProfileData } from "../types.js";
export declare const SPENDING_INFLATION = 0.03;
export declare const CASH_YIELD = 0.02;
export type MedicalEstimate = ReturnType<typeof estimateMedicalCosts>;
export interface RunPlanOptions {
    medicalCache?: Map<number, MedicalEstimate>;
    riskScale?: number;
}
export declare function runPlan(profile: ProfileData, plan: PlanData, options?: RunPlanOptions): PlanRunResult;
