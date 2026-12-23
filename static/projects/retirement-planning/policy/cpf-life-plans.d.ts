import type { CpfPlanType, Sex, ProfileData } from "../types.js";
export interface CpfPayoutAnchor {
    raAt55: number;
    raAt65: number;
    payoutFrom65: number;
    payoutFrom70: number;
}
export declare const CPF_STANDARD_MALE_TABLE: CpfPayoutAnchor[];
export declare const STANDARD_MALE_FIT: {
    readonly from65: {
        readonly rate: 0.005196;
        readonly flat: 62;
    };
    readonly from70: {
        readonly rate: 0.005661;
        readonly flat: 75;
    };
};
export declare function standardMalePayout(premium: number, startAge: number): number;
export declare function payoutRatePerDollar(startAge: number): number;
export interface CpfLifePlanConfig {
    label: string;
    type: "level" | "growth" | "basic";
    startFactor: number;
    femaleFactor: number;
    growth?: number;
    annuityShare?: number;
    basis: string;
    sourceIds: string[];
}
export declare const CPF_LIFE_PLANS: Record<CpfPlanType, CpfLifePlanConfig>;
export declare function estimatePlanPayout(planType: CpfPlanType, premium: number, startAge: number, sex: Sex): number;
export declare function premiumForPayout(planType: CpfPlanType, monthly: number, startAge: number, sex: Sex): number;
export declare function isReceivingCpfLife(profile: ProfileData, exactAge: number): boolean;
export declare function premiumBehindReceivedPayout(profile: ProfileData): number;
