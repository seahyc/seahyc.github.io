import type { PlanData, ProfileData } from "./types.js";
export interface SharedPlan {
    name: string;
    profile: ProfileData;
    plan: Omit<PlanData, "id" | "profileId">;
}
export declare function encodeShare(name: string, profile: ProfileData, plan: PlanData): string;
export declare function decodeShare(fragment: string): SharedPlan | null;
