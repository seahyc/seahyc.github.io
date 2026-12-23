import { SAMPLE_PROFILE } from "./constants.js";
const PREFIX = "p=";
const MAX_FRAGMENT = 20000;
const MAX_LIST = 20;
const MAX_TEXT = 200;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Names every object carries. Text equal to one of these could reach an inherited
// property where the planner looks something up by name.
const RESERVED = ["__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty"];
// Amounts are dollars and never negative. A few fields have tighter natural limits;
// a figure outside its range is ignored, because some of them drive loops.
const AMOUNT_RANGE = [0, 100_000_000];
const RANGES = {
    heightCm: [50, 250],
    weightKg: [20, 300],
    cpfInvestmentReturnPct: [-20, 30],
    fixedIncomeAllocationPct: [0, 100],
    equityAllocationPct: [0, 100],
    payoutStartAge: [65, 70],
    marginalTaxRate: [0, 1],
    activeYears: [0, 60],
};
// Markup characters are removed, and an apostrophe or ampersand is swapped for a
// look-alike, so that "Ah Ma's plan" arrives readable instead of being thrown away.
function cleanText(text) {
    const cleaned = text.replace(/'/g, "’").replace(/&/g, "＆").replace(/[<>"`\\\u0000-\u001f]/g, "").trim();
    if (cleaned.length > MAX_TEXT || RESERVED.includes(cleaned))
        return null;
    return cleaned;
}
const CHOICES = {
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
const LIST_ENTRY = {
    familyContributors: { name: "", marginalTaxRate: 0, amount: 0, cadence: "annual", activeYears: 0 },
};
function toBase64Url(text) {
    let binary = "";
    new TextEncoder().encode(text).forEach((byte) => {
        binary += String.fromCharCode(byte);
    });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromBase64Url(text) {
    const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}
// Takes `incoming` only where it has the shape of `template`; anything else keeps the
// template's value.
function adopt(template, incoming, key = "") {
    if (typeof template === "number") {
        const [low, high] = RANGES[key] ?? AMOUNT_RANGE;
        return (typeof incoming === "number" && Number.isFinite(incoming) && incoming >= low && incoming <= high ? incoming : template);
    }
    if (typeof template === "boolean")
        return (typeof incoming === "boolean" ? incoming : template);
    if (typeof template === "string") {
        if (typeof incoming !== "string")
            return template;
        if (CHOICES[key])
            return (CHOICES[key].includes(incoming) ? incoming : template);
        if (key === "birthDate") {
            const year = Number(incoming.slice(0, 4));
            const valid = DATE.test(incoming) && !Number.isNaN(new Date(incoming).getTime()) && year >= 1900 && year <= new Date().getFullYear();
            return (valid ? incoming : template);
        }
        return (cleanText(incoming) ?? template);
    }
    if (Array.isArray(template)) {
        if (!Array.isArray(incoming))
            return template;
        // Lists hold plain text unless named above. A blank template, so that an entry
        // with nothing usable in it comes back empty and is dropped, not replaced by a default.
        const entry = LIST_ENTRY[key] ?? "";
        return incoming.slice(0, MAX_LIST)
            .filter((item) => typeof item === typeof entry)
            .map((item) => adopt(entry, item))
            .filter((item) => typeof item !== "string" || item !== "");
    }
    if (template && typeof template === "object") {
        if (!incoming || typeof incoming !== "object" || Array.isArray(incoming))
            return template;
        const source = incoming;
        const out = {};
        Object.entries(template).forEach(([field, value]) => {
            out[field] = Object.prototype.hasOwnProperty.call(source, field) ? adopt(value, source[field], field) : value;
        });
        return out;
    }
    return template;
}
// Only what differs from the planner's defaults goes into the link, to keep it short.
function difference(value, base) {
    const out = {};
    Object.keys(value).forEach((field) => {
        if (JSON.stringify(value[field]) !== JSON.stringify(base[field]))
            out[field] = value[field];
    });
    return out;
}
function planSettings(plan) {
    const { id, profileId, createdAt, ...settings } = plan;
    void id;
    void profileId;
    void createdAt;
    return settings;
}
// The part of the address after "#" for this person's figures.
export function encodeShare(name, profile, plan) {
    const defaults = SAMPLE_PROFILE.plans[0];
    const payload = {
        v: 1,
        n: name,
        p: difference(profile, SAMPLE_PROFILE.profile),
        s: difference(planSettings(plan), planSettings(defaults)),
    };
    return PREFIX + toBase64Url(JSON.stringify(payload));
}
// Reads the part of the address after "#". Returns null when it is not a plan link or
// cannot be read.
export function decodeShare(fragment) {
    const text = fragment.replace(/^#/, "");
    if (!text.startsWith(PREFIX) || text.length > MAX_FRAGMENT)
        return null;
    try {
        const payload = JSON.parse(fromBase64Url(text.slice(PREFIX.length)));
        if (!payload || typeof payload !== "object" || payload.v !== 1)
            return null;
        const profile = adopt(structuredClone(SAMPLE_PROFILE.profile), payload.p ?? {});
        // The policy year is this device's business, not the link's.
        profile.cpfCohortYear = SAMPLE_PROFILE.profile.cpfCohortYear;
        const asOf = payload.p?.figuresAsOf;
        if (typeof asOf === "string" && /^\d{4}-\d{2}$/.test(asOf))
            profile.figuresAsOf = asOf;
        const receiving = payload.p?.receivingCpfLife;
        if (typeof receiving === "boolean")
            profile.receivingCpfLife = receiving;
        const plan = adopt(structuredClone(planSettings(SAMPLE_PROFILE.plans[0])), payload.s ?? {});
        const name = typeof payload.n === "string" ? (cleanText(payload.n) ?? "").slice(0, 60) : "";
        return { name, profile, plan };
    }
    catch {
        return null;
    }
}
