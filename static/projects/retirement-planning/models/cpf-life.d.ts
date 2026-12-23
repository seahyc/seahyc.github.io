import type { CpfPlanType, ProfileData, Sex } from "../types.js";
export declare const CPF_LIFE_MIN_START_AGE = 65;
export declare const CPF_LIFE_MAX_START_AGE = 70;
export declare function getExactAge(birthDate: string, now?: Date): number;
export declare function projectRaBalance(ra: number, oa: number, ma: number, years: number): number;
export declare function calibrationFactor(profile: ProfileData, now?: Date): number;
export declare function cpfLifeStartPayout(planType: CpfPlanType, premium: number, startAge: number, sex: Sex, calibration?: number): number;
export declare function payoutFromLateInflow(planType: CpfPlanType, amount: number, age: number, sex: Sex, calibration?: number): number;
export declare function payoutForYear(initialMonthly: number, planType: CpfPlanType, yearsFromStart: number, startAge?: number): number;
