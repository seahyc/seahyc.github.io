import { DEFAULT_PROFILE } from "./constants.js";
const PREFIX = "p=";
const MAX_FRAGMENT = 20000;
const MAX_LIST = 20;
const SAFE_TEXT = /^[^<>&"'`\\]{0,200}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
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
    if (typeof template === "number")
        return (typeof incoming === "number" && Number.isFinite(incoming) ? incoming : template);
    if (typeof template === "boolean")
        return (typeof incoming === "boolean" ? incoming : template);
    if (typeof template === "string") {
        if (typeof incoming !== "string" || !SAFE_TEXT.test(incoming))
            return template;
        if (CHOICES[key] && !CHOICES[key].includes(incoming))
            return template;
        if (key === "birthDate" && !(DATE.test(incoming) && !Number.isNaN(new Date(incoming).getTime())))
            return template;
        return incoming;
    }
    if (Array.isArray(template)) {
        if (!Array.isArray(incoming))
            return template;
        // Lists hold plain text unless named above. A blank template, so that a rejected
        // entry comes back empty and is dropped rather than replaced by a default.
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
    const defaults = DEFAULT_PROFILE.plans[0];
    const payload = {
        v: 1,
        n: name,
        p: difference(profile, DEFAULT_PROFILE.profile),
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
        const profile = adopt(structuredClone(DEFAULT_PROFILE.profile), payload.p ?? {});
        const receiving = payload.p?.receivingCpfLife;
        if (typeof receiving === "boolean")
            profile.receivingCpfLife = receiving;
        const plan = adopt(structuredClone(planSettings(DEFAULT_PROFILE.plans[0])), payload.s ?? {});
        const name = typeof payload.n === "string" && SAFE_TEXT.test(payload.n) && payload.n.trim() ? payload.n.trim().slice(0, 60) : DEFAULT_PROFILE.name;
        return { name, profile, plan };
    }
    catch {
        return null;
    }
}
