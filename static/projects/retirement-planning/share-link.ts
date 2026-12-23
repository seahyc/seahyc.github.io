import { DEFAULT_PROFILE } from "./constants.js";
import type { PlanData, ProfileData } from "./types.js";

// A private link carries one person's figures in the part of the address after "#".
// Browsers keep that part to themselves: it is never sent to the server, so the
// figures travel only with the link. Whoever opens the link gets the figures loaded
// into their own browser, which is how a plan moves from one family device to another
// without an account.
//
// A link is input from outside. Only fields the planner already has are read, each
// must be of the type the planner expects, and text may not contain markup.

export interface SharedPlan {
  name: string;
  profile: ProfileData;
  plan: Omit<PlanData, "id" | "profileId">;
}

const PREFIX = "p=";
const MAX_FRAGMENT = 20000;
const MAX_LIST = 20;
const SAFE_TEXT = /^[^<>&"'`\\]{0,200}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const CHOICES: Record<string, string[]> = {
  sex: ["female", "male"],
  smoking: ["never", "former", "current"],
  exerciseLevel: ["low", "moderate", "high"],
  selfRatedHealth: ["poor", "fair", "good"],
  frailty: ["robust", "prefrail", "frail"],
  carePreference: ["public", "mixed", "private"],
  careSetting: ["public", "mixed", "private"],
  cpfPlan: ["standard", "escalating", "basic"],
  observedCpfPlan: ["standard", "escalating", "basic"],
  objective: ["basic-certainty", "total-spend", "bequest", "tax-efficient"],
  childSupportStrategy: ["tax-efficient", "payout-efficient", "split-evenly"],
  medicalScenario: ["insurance-default", "conservative-downside", "private-stress"],
  emergencyStyle: ["minimum", "balanced", "conservative"],
};

// What one entry of each list looks like, for lists that may be empty in the defaults.
const LIST_ENTRY: Record<string, unknown> = {
  familyContributors: { name: "", marginalTaxRate: 0, amount: 0, cadence: "annual", activeYears: 0 },
};

function toBase64Url(text: string): string {
  let binary = "";
  new TextEncoder().encode(text).forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): string {
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

// Takes `incoming` only where it has the shape of `template`; anything else keeps the
// template's value.
function adopt<T>(template: T, incoming: unknown, key = ""): T {
  if (typeof template === "number") return (typeof incoming === "number" && Number.isFinite(incoming) ? incoming : template) as T;
  if (typeof template === "boolean") return (typeof incoming === "boolean" ? incoming : template) as T;
  if (typeof template === "string") {
    if (typeof incoming !== "string" || !SAFE_TEXT.test(incoming)) return template;
    if (CHOICES[key] && !CHOICES[key].includes(incoming)) return template;
    if (key === "birthDate" && !(DATE.test(incoming) && !Number.isNaN(new Date(incoming).getTime()))) return template;
    return incoming as T;
  }
  if (Array.isArray(template)) {
    if (!Array.isArray(incoming)) return template;
    // Lists hold plain text unless named above. A blank template, so that a rejected
    // entry comes back empty and is dropped rather than replaced by a default.
    const entry = LIST_ENTRY[key] ?? "";
    return incoming.slice(0, MAX_LIST)
      .filter((item) => typeof item === typeof entry)
      .map((item) => adopt(entry, item))
      .filter((item) => typeof item !== "string" || item !== "") as T;
  }
  if (template && typeof template === "object") {
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return template;
    const source = incoming as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    Object.entries(template as Record<string, unknown>).forEach(([field, value]) => {
      out[field] = Object.prototype.hasOwnProperty.call(source, field) ? adopt(value, source[field], field) : value;
    });
    return out as T;
  }
  return template;
}

// Only what differs from the planner's defaults goes into the link, to keep it short.
function difference(value: Record<string, unknown>, base: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  Object.keys(value).forEach((field) => {
    if (JSON.stringify(value[field]) !== JSON.stringify(base[field])) out[field] = value[field];
  });
  return out;
}

function planSettings(plan: PlanData | Omit<PlanData, "id" | "profileId">): Record<string, unknown> {
  const { id, profileId, createdAt, ...settings } = plan as PlanData;
  void id; void profileId; void createdAt;
  return settings;
}

// The part of the address after "#" for this person's figures.
export function encodeShare(name: string, profile: ProfileData, plan: PlanData): string {
  const defaults = DEFAULT_PROFILE.plans[0] as Omit<PlanData, "id" | "profileId">;
  const payload = {
    v: 1,
    n: name,
    p: difference(profile as unknown as Record<string, unknown>, DEFAULT_PROFILE.profile as unknown as Record<string, unknown>),
    s: difference(planSettings(plan), planSettings(defaults)),
  };
  return PREFIX + toBase64Url(JSON.stringify(payload));
}

// Reads the part of the address after "#". Returns null when it is not a plan link or
// cannot be read.
export function decodeShare(fragment: string): SharedPlan | null {
  const text = fragment.replace(/^#/, "");
  if (!text.startsWith(PREFIX) || text.length > MAX_FRAGMENT) return null;
  try {
    const payload = JSON.parse(fromBase64Url(text.slice(PREFIX.length))) as { v?: unknown; n?: unknown; p?: unknown; s?: unknown };
    if (!payload || typeof payload !== "object" || payload.v !== 1) return null;
    const profile = adopt(structuredClone(DEFAULT_PROFILE.profile), payload.p ?? {});
    const receiving = (payload.p as Record<string, unknown> | undefined)?.receivingCpfLife;
    if (typeof receiving === "boolean") profile.receivingCpfLife = receiving;
    const plan = adopt(structuredClone(planSettings(DEFAULT_PROFILE.plans[0] as Omit<PlanData, "id" | "profileId">)), payload.s ?? {}) as unknown as Omit<PlanData, "id" | "profileId">;
    const name = typeof payload.n === "string" && SAFE_TEXT.test(payload.n) && payload.n.trim() ? payload.n.trim().slice(0, 60) : DEFAULT_PROFILE.name;
    return { name, profile, plan };
  } catch {
    return null;
  }
}
