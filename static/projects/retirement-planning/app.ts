import { AI_MODES, APPENDIX_PRESETS, DEFAULT_DESTINATION_COSTS, QUICK_ACTIONS, SAMPLE_PROFILE } from "./constants.js";
import { loadState, saveState, wipeState } from "./storage.js";
import { createProfile, duplicateProfile, deleteProfile } from "./profile-manager.js";
import { createPlan, duplicatePlan, deletePlan } from "./plan-manager.js";
import { getActiveProfile, getActivePlan, getPlansForProfile } from "./state.js";
import { validatePlan, getCpfConstraints, normalizePlanToConstraints } from "./policy/cpf-validation.js";
import { getInsuranceCatalogSelection, getRiderOptions, resolveInsurancePlan } from "./policy/medical-schemes.js";
import { CASH_YIELD, SPENDING_INFLATION, runPlan } from "./models/cashflow.js";
import { getCurrentPolicyYear } from "./policy/cpf-years.js";
import { computeCpfLifeInitial } from "./models/cpf-ledger.js";
import { createDecisionSearch, createStressCheck, decisionCacheKey, STRESS_SAVINGS_SHARE, STRESS_SPEND_SHARE, type DecisionAnalysis, type DecisionSearch, type StrategyOption, type StrategyOutcome, type StressCheck, type StressResult } from "./models/cpf-decision.js";
import { decodeShare, encodeShare, type SharedPlan } from "./share-link.js";
import { buildLifestyleEquivalents } from "./models/lifestyle-equivalents.js";
import { buildBaselineSurvival } from "./models/mortality-baseline.js";
import { buildSensitivityDiagnostics, computeRecommendations } from "./models/optimizer.js";
import { buildExpertReview, buildPlanDiffSummary, summarizePanel } from "./models/recommendations.js";
import { buildAppendixRows } from "./models/appendix-ledger.js";
import { simulateFutures } from "./models/futures.js";
import { renderChart } from "./ui/charts.js";
import { buildAudienceBrief, buildDiffPrompt, buildHandoffPrompt, buildStructuredPayload, detectAiCapabilities, openHandoff } from "./ai/provider.js";
import { UNIFIED_INSURANCE_DB } from "./data/insurance-db.js";
import { listSupportedDiseases } from "./data/disease-db.js";
import type { AiCapabilities, AppState, AppendixPreset, CashflowRow, ConstraintSet, PlanBundle, PlanData, ProfileData, ProfileRecord, Recommendation, ValidationResult } from "./types.js";

const currency = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat("en-SG", { style: "percent", maximumFractionDigits: 0 });
const SUPPORTED_DISEASES = listSupportedDiseases() as Array<{ key: string; label: string; category: string; aliases?: string[] }>;
const ALCOHOL_OPTIONS: Array<[string, string]> = [["none", "None"], ["light", "Light"], ["moderate", "Moderate"], ["heavy", "Heavy"]];
const COGNITION_OPTIONS: Array<[string, string]> = [["normal", "Normal"], ["mild-issues", "Mild issues"], ["impaired", "Impaired"]];
const MOBILITY_OPTIONS: Array<[string, string]> = [["independent", "Independent"], ["some-help", "Some help"], ["limited", "Limited"]];
const FAMILY_LONGEVITY_OPTIONS: Array<[string, string]> = [["short-lived", "Short-lived"], ["average", "Average"], ["long-lived", "Long-lived"]];
const LTC_COVER_OPTIONS: Array<[string, string]> = [["none", "None"], ["careshield", "CareShield base"], ["supplement", "CareShield supplement"], ["other", "Other / legacy"]];
const FIELD_HELP: Record<string, string> = {
  oa: "OA (Ordinary Account) is the CPF bucket for housing and approved investments. Check My CPF > Account balances.",
  sa: "SA (Special Account) usually earns higher interest and may be mostly transferred into RA after age 55. Check My CPF > Account balances.",
  ra: "RA (Retirement Account) is created at age 55 to fund CPF LIFE. Check My CPF > Account balances.",
  ma: "MA (MediSave Account) is your CPF medical savings bucket. Check My CPF > Account balances.",
  policyYear: "Leave this as 2026 unless your planner tells you to model a different CPF policy year.",
  observedCpfPayout: "The monthly payout from 65 that the CPF app or website estimates for you, for the plan chosen in the next field, with today's balances. Every plan and start age is scaled to it. Leave 0 to use the model's own estimate. If payouts have already started, enter the payout received and answer Yes in the field after next.",
  receivingCpfLife: "Yes once CPF LIFE payouts have started. The plan and the start age are then settled, and the figure entered is taken as the payout being received.",
  chronicConditions: "Search by everyday language. Examples: knee pain, sugar, memory, stroke, heart attack.",
  priorSeriousConditions: "Include previous major illnesses or events such as stroke, heart attack, cancer, or surgery-related long-term issues.",
  remainingErsRoom: "ERS is the Enhanced Retirement Sum, the maximum RA target used to maximize CPF LIFE payouts in the selected policy year.",
  bhs: "BHS is the Basic Healthcare Sum, the maximum amount allowed in MediSave before overflow rules apply.",
  frs: "FRS is the Full Retirement Sum, the standard CPF retirement target for the selected policy year.",
};
const CONDITION_SYNONYMS: Record<string, string[]> = {
  "osteoarthritis": ["knee", "knee pain", "joint pain", "arthritis"],
  "dementia": ["memory", "memory loss", "forgetful", "confusion"],
  "coronary-artery-disease": ["heart attack", "heart disease", "blocked artery", "chest pain"],
  "stroke": ["stroke", "mini stroke", "weakness", "slurred speech"],
  "diabetes": ["sugar", "high sugar", "blood sugar"],
};
const NUMERIC_FIELD_PATHS = new Set([
  "profile.bankCash",
  "profile.oa",
  "profile.sa",
  "profile.ra",
  "profile.ma",
  "profile.cpfCohortYear",
  "profile.observedCpfPayout",
  "profile.basicSpendMonthly",
  "profile.discretionarySpendAnnual",
  "profile.marketIncomeAnnual",
  "profile.cpfInvestments",
  "plan.payoutStartAge",
  "plan.oneOffTopup",
  "plan.recurringTopupAnnual",
  "plan.monthlySupport",
  "plan.equityAllocationPct",
  "plan.fixedIncomeAllocationPct",
]);
const APPENDIX_COLUMN_LABELS: Record<string, string> = {
  age: "Age",
  yearOffset: "Years from now",
  mortalityState: "Mortality state",
  survival: "Survival %",
  grossIncomeAnnual: "Income / year",
  basicSpendAnnual: "Basic spend / year",
  discretionaryAnnual: "Discretionary spend / year",
  medicalGross: "Medical gross / year",
  insurerPaid: "Insurer paid / year",
  medisavePaid: "MediSave paid / year",
  medicalCash: "Cash medical / year",
  emergencyExpected: "Expected reserve",
  emergencyBalanced: "Balanced reserve",
  liquidityCoverageMonths: "Liquidity months",
  emergencyCoverageRatio: "Reserve coverage ratio",
  medicalShareOfSpend: "Medical share of spend",
  cpfShareOfIncome: "CPF share of income",
  netAnnual: "Net / year",
  oa: "OA",
  sa: "SA",
  ra: "RA",
  ma: "MA",
  bank: "Bank / cash",
  familyTopup: "Family top-up",
  ownTopup: "Own top-up",
  extraInterestTotal: "Extra CPF interest",
  ers: "ERS",
  frs: "FRS",
  bhs: "BHS",
  cumulativePayouts: "Cumulative CPF payouts",
  premiumEquivalent: "CPF LIFE / RA returned on death",
  taxSavingsAnnual: "Tax savings / year",
  estateEquivalent: "Estate equivalent",
  estateMinusEmergency: "Estate after reserve",
  liquidAssets: "Liquid assets",
  cpfPayoutAnnual: "CPF payout / year",
  supportAnnual: "Support / year",
  emergencyConservative: "Conservative reserve",
};

interface UiToastState {
  kind: "success" | "error" | "warning" | "info";
  message: string;
}

interface InlineQuestionState {
  question: string;
  answer: string;
  loading: boolean;
  error: string | null;
}

interface ApiConfigState {
  endpoint: string;
  model: string;
  apiKey: string;
}

let state: AppState | null = null;
let aiCaps: AiCapabilities = { browser: false, api: true, chatgpt: true, claude: true };
let activeToast: UiToastState | null = null;
let toastTimer: number | null = null;
let highlightedFieldPaths = new Set<string>();
let highlightTimer: number | null = null;
let inlineQuestionState: InlineQuestionState = { question: "", answer: "", loading: false, error: null };
let apiConfig: ApiConfigState = { endpoint: "https://api.openai.com/v1/responses", model: "gpt-4.1-mini", apiKey: "" };

const app = document.getElementById("retirement-planning-app") as HTMLDivElement;

// ===== Language toggle (中文 default / EN) =====
// NOTE: only the NEW cockpit surfaces (onboarding, futures topline, picture
// header, settings-fold summary) are single-language via t(). The legacy expert
// layer (profile/plan forms, charts, recommendations, appendix, AI workspace)
// stays English in both modes — it is the expert layer.
type Lang = "zh" | "en";
const LANG_KEY = "rp-lang";

function getLang(): Lang {
  try {
    return window.localStorage.getItem(LANG_KEY) === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

function setLang(lang: Lang): void {
  try {
    window.localStorage.setItem(LANG_KEY, lang);
  } catch {
    /* private mode: proceed without persisting */
  }
  render();
}

function t(zh: string, en: string): string {
  return getLang() === "en" ? en : zh;
}

function renderLangToggle(): string {
  const lang = getLang();
  return `
    <div class="rp-lang-toggle" role="group" aria-label="Language / 语言">
      <button type="button" class="rp-lang-pill ${lang === "zh" ? "on" : ""}" data-lang="zh" aria-pressed="${lang === "zh"}">中文</button>
      <button type="button" class="rp-lang-pill ${lang === "en" ? "on" : ""}" data-lang="en" aria-pressed="${lang === "en"}">EN</button>
    </div>`;
}

function bindLangToggle(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setLang(btn.dataset.lang === "en" ? "en" : "zh");
    });
  });
}

function futuresPlayLabel(): string {
  return t("▶ 播放这 100 种情况", "▶ Play the 100 futures");
}

boot();

// The page is redrawn whenever a figure changes. Without this every fold would snap
// shut under the reader's finger. A fold is known by its place among its siblings
// and the words on it.
function foldKey(fold: HTMLDetailsElement): string {
  const label = fold.querySelector(":scope > summary")?.firstElementChild?.textContent ?? fold.querySelector(":scope > summary")?.textContent ?? "";
  return `${fold.id}|${fold.className}|${label.trim().slice(0, 40)}`;
}
function foldStates(root: ParentNode): Map<string, boolean> {
  const states = new Map<string, boolean>();
  root.querySelectorAll<HTMLDetailsElement>("details").forEach((fold) => states.set(foldKey(fold), fold.open));
  return states;
}
function restoreFolds(root: ParentNode, states: Map<string, boolean>): void {
  root.querySelectorAll<HTMLDetailsElement>("details").forEach((fold) => {
    const was = states.get(foldKey(fold));
    if (was !== undefined) fold.open = was;
  });
}
function swapHtml(host: HTMLElement, html: string, outer = false): void {
  const parent = outer ? host.parentElement : host;
  const states = foldStates(host);
  if (outer) host.outerHTML = html;
  else host.innerHTML = html;
  if (parent) restoreFolds(parent, states);
}

function requireState(): AppState {
  if (!state) {
    throw new Error("Retirement planning state not loaded.");
  }
  return state;
}

async function boot() {
  state = await loadState();
  sanitizeLoadedState(state);
  applyBigText();
  aiCaps = await detectAiCapabilities();
  apiConfig = loadApiConfig();
  if (!(await loadFromLink())) render();
  // A link pasted into a tab that already shows the planner changes only the "#"
  // part, which does not reload the page.
  window.addEventListener("hashchange", () => {
    void loadFromLink();
  });
}

// Larger type for older eyes: one tap, remembered.
const BIG_TEXT_KEY = "rp-big-text";
function isBigText(): boolean {
  try {
    return window.localStorage.getItem(BIG_TEXT_KEY) === "1";
  } catch {
    return false;
  }
}
function applyBigText(): void {
  document.documentElement.classList.toggle("rp-big", isBigText());
}

// A private link (see share-link.ts) puts one person's figures after the "#". They
// are loaded into this browser and the "#" part is dropped from the address at once,
// so the figures do not linger in the address bar, the history or a screenshot.
// Returns true when the page was rendered here.
async function loadFromLink(): Promise<boolean> {
  if (!state || !window.location.hash.startsWith("#p=")) return false;
  const shared = decodeShare(window.location.hash);
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  const failed = t("这个链接打不开", "That link could not be read.");
  if (!shared) {
    render();
    showToast("error", failed);
    return true;
  }
  // Nothing is saved until the page has drawn with the new figures. If they break
  // the planner, the saved state is still the old one.
  const before = structuredClone(state);
  const wizardWas = wizardOpen;
  try {
    const loaded = adoptShared(state, shared);
    sanitizeLoadedState(state);
    markOnboarded();
    render();
    await saveState(state);
    if (loaded) showToast("success", t("已经载入链接里的资料", "Loaded the figures from the link."));
    else showToast("info", t("这里的数字比链接里的新，所以没有更改。", "The figures here are newer than the ones in the link, so they were kept."));
  } catch (error) {
    console.warn("Could not load the figures from the link.", error);
    state = before;
    wizardOpen = wizardWas;
    render();
    showToast("error", failed);
  }
  return true;
}

function adoptShared(target: AppState, shared: SharedPlan): boolean {
  // Opening the same link twice updates that person instead of adding a second copy.
  // The sample profile's name is never matched: most people never rename it, so their
  // own figures sit under it and must not be overwritten by someone else's.
  const name = shared.name && shared.name !== SAMPLE_PROFILE.name ? shared.name : t("收到的资料", "Shared figures");
  const known = target.profiles.find((item) => item.name === name);
  const record = known ?? createProfile(target);
  const plan = target.plans.find((item) => item.profileId === record.id);
  if (!plan) throw new Error("No plan for the shared profile.");
  target.activeProfileId = record.id;
  target.activePlanId = plan.id;
  // The link is what she taps every time, so it is opened long after it was made. If
  // the figures were brought up to date in this browser since, the older ones in the
  // link must not undo that.
  if (known && (known.profile.figuresAsOf ?? "") > (shared.profile.figuresAsOf ?? "")) return false;
  record.name = name;
  record.profile = shared.profile;
  Object.assign(plan, shared.plan);
  return true;
}

function render(): void {
  if (!state) {
    app.innerHTML = `<div class="rp-card"><div class="rp-card-body">Loading local planner data…</div></div>`;
    return;
  }
  if (futuresPlayTimer !== null) {
    window.clearInterval(futuresPlayTimer);
    futuresPlayTimer = null;
  }
  ensureAppChrome();
  const currentState = requireState();
  if (wizardOpen) {
    renderOnboarding();
    return;
  }
  const profileRecord = getActiveProfile(currentState);
  syncActivePlanConstraints(currentState);
  const syncedProfileRecord = getActiveProfile(currentState);
  const syncedActivePlan = getActivePlan(currentState);
  const profile = syncedProfileRecord.profile;
  const validation = validatePlan(profile, syncedActivePlan);
  const plansForProfile = getPlansForProfile(currentState, syncedProfileRecord.id);
  const planResults: PlanBundle[] = plansForProfile.map((plan) => {
    const normalized = normalizePlanToConstraints(profile, plan);
    Object.assign(profile, normalized.profile);
    Object.assign(plan, normalized.plan);
    const result = runPlan(profile, plan);
    const recommendations = computeRecommendations(profile, plan, result);
    const futures = simulateFutures(result, profile, plan);
    return {
      plan,
      result,
      recommendations,
      futures,
      panel: summarizePanel(profileRecord, plan, result, recommendations),
      appendix: buildAppendixRows(result),
    };
  });
  const activeBundle = planResults.find((item) => item.plan.id === syncedActivePlan.id) || planResults[0];
  if (!activeBundle) {
    app.innerHTML = `<div class="rp-card"><div class="rp-card-body">No plans found for this profile.</div></div>`;
    return;
  }
  const comparisonBundle = planResults.find((item) => item.plan.id !== activeBundle.plan.id) || null;
  const insuranceCatalog = getInsuranceCatalogSummary(profile);
  const sensitivities = buildSensitivityDiagnostics(profile, activeBundle.plan, activeBundle.result);
  const expertReview = buildExpertReview(syncedProfileRecord, activeBundle.plan, activeBundle.result, activeBundle.recommendations, sensitivities, insuranceCatalog);
  const diffSummary = buildPlanDiffSummary(activeBundle, comparisonBundle);

  const appRoot = app.querySelector<HTMLDivElement>("#rp-app-root");
  if (!appRoot) {
    throw new Error("Retirement planner app root not found.");
  }
  const foldsBefore = foldStates(appRoot);
  appRoot.innerHTML = `
    <div class="rp-app">
      ${renderTopBar(syncedProfileRecord)}
      ${renderVerdict(profile, activeBundle.plan, activeBundle.result.cpfAlreadyReceiving)}

      <details class="rp-inspector-details rp-big-fold" id="rp-play-fold">
        <summary>
          <span>${t("想自己试试看？", "Want to try other choices?")}</span>
          <span class="rp-manage-summary">${t("换个年龄、计划或数目，看看结果有什么不同", "Change the age, the plan or the amount and see what happens")}</span>
        </summary>
      <section class="rp-card rp-topline-stack" id="rp-outputs">
        <div class="rp-card-body">
          <p class="rp-play-note">${t(
            "这里的图会跟着下面选的来变，所以数字可能和上面的建议不一样。按「用建议的做法」，就会换回建议的做法。",
            "The picture here follows the choices below, so its numbers can differ from the advice above. “Use the advice” sets it to the advised choices.",
          )}</p>
          <div id="rp-apply-slot"></div>
          ${renderFuturesTopline(activeBundle, profile)}
          ${renderDecisionRail(activeBundle, profile)}
        </div>
      </section>
      </details>

      <details class="rp-inspector-details rp-big-fold" id="rp-family-fold">
        <summary>
          <span>${t("给家人：更改数字、详细图表", "For family: change the figures, detailed charts")}</span>
          <span class="rp-manage-summary">${t("帮忙更新数字的人看这里", "For whoever helps keep the figures up to date")}</span>
        </summary>

      <details class="rp-inspector-details rp-settings-fold" id="rp-settings-fold">
        <summary>
          <span>${t("资料和设定", "Profile & settings")}</span>
          <span class="rp-manage-summary">${escapeHtml(getPersonLabel(syncedProfileRecord.name))} · ${escapeHtml(syncedActivePlan.name)} · ${t("更改资料", "edit inputs")}</span>
        </summary>
      <section class="rp-manage-inline">
        <div class="rp-share-row">
          <button type="button" class="rp-btn soft" data-action="own-figures">${t("改填另一个人的数字", "Start with someone else's figures")}</button>
          <span class="rp-share-note">${t("回答三个问题，就会另开一份资料。现在这一份会保留。", "Three questions start a new profile. This one is kept.")}</span>
        </div>
        <div class="rp-share-row">
          <button type="button" class="rp-btn soft" data-action="copy-share-link">${t("复制私人链接", "Copy private link")}</button>
          <span class="rp-share-note">${t("链接里有这里填的数字，在另一部手机或电脑打开就会载入。只发给家人。", "The link carries the figures entered here and loads them on another phone or computer. Send it to family only.")}</span>
        </div>
        ${renderStartHereGuide()}
        <details class="rp-inspector-details">
          <summary>
            <span>Manage profiles and plans</span>
            <span class="rp-manage-summary">${escapeHtml(getPersonLabel(syncedProfileRecord.name))} · ${escapeHtml(syncedActivePlan.name)} · ${plansForProfile.length} plan${plansForProfile.length === 1 ? "" : "s"}</span>
          </summary>
          <div class="rp-flex rp-manage-actions">
            <button class="rp-btn accent" data-action="new-profile">New profile</button>
            <button class="rp-btn soft" data-action="duplicate-profile">Duplicate profile</button>
            <button class="rp-btn soft" data-action="new-plan">New plan</button>
            <button class="rp-btn soft" data-action="duplicate-plan">Duplicate plan</button>
          </div>
          <div class="rp-manage-grid">
            <div class="rp-profile-list">${renderProfiles(syncedProfileRecord.id)}</div>
            <div class="rp-plan-list">${renderPlans(plansForProfile, syncedActivePlan.id)}</div>
          </div>
        </details>
      </section>

      <section class="rp-panel-grid rp-setup-grid">
        <div class="rp-card">
          <div class="rp-card-header">
            <div>
              <div class="rp-card-title">Profile baseline</div>
            </div>
          </div>
          <div class="rp-card-body">
            ${renderProfileForm(syncedProfileRecord, syncedActivePlan, validation.constraints)}
          </div>
        </div>
        <div class="rp-section-stack">
          <div class="rp-card">
            <div class="rp-card-header">
              <div>
                <div class="rp-card-title">Plan settings</div>
              </div>
            </div>
            <div class="rp-card-body">
              ${renderPlanForm(syncedActivePlan, profile, validation)}
            </div>
          </div>
          <section class="rp-controls-inline">
            <details class="rp-inspector-details" open>
              <summary>
                <span>Constraints and quick controls</span>
                <span class="rp-manage-summary">Policy status and shortcuts</span>
              </summary>
              <div class="rp-stack">
                <details class="rp-inspector-details">
                  <summary>Policy status</summary>
              ${renderPolicyStatus(activeBundle.result.constraints)}
                </details>
                <details class="rp-inspector-details" open>
                  <summary>Quick controls</summary>
                  ${renderConvenience()}
                </details>
              </div>
            </details>
          </section>
        </div>
      </section>
      </details>

      <details class="rp-inspector-details rp-expert-fold" id="rp-expert-fold">
        <summary>
          <span>${t("进阶 · 图表和分析", "Expert layer · charts & analysis")}</span>
          <span class="rp-manage-summary">${t("图表、建议、医药费和应急钱的分析", "Charts, recommendations, medical & buffer analysis")}</span>
        </summary>
      ${renderPlainEnglishSummary(syncedProfileRecord, syncedActivePlan, activeBundle)}
      ${renderInsuranceReviewAlert(syncedProfileRecord, activeBundle)}
      <div class="rp-summary-grid">
        ${renderSummary(activeBundle)}
      </div>
      ${renderAiQuickActions(syncedProfileRecord, syncedActivePlan, activeBundle)}
      <section class="rp-chart-grid">
        ${renderChartCards(activeBundle)}
      </section>

      <section class="rp-panel-grid">
        <div class="rp-card">
          <div class="rp-card-header">
            <div>
              <div class="rp-card-title">Recommended next moves</div>
            </div>
          </div>
          <div class="rp-card-body">
            <div class="rp-action-list">${renderActions(activeBundle.recommendations)}</div>
          </div>
        </div>
        <div class="rp-card">
          <div class="rp-card-header">
            <div>
              <div class="rp-card-title">Medical, buffers, and lifestyle</div>
            </div>
          </div>
          <div class="rp-card-body">
            ${renderMedicalLifestyle(activeBundle)}
          </div>
        </div>
      </section>
      </details>

      <section class="rp-page-section rp-page-section-appendix">
        <div class="rp-page-section-header rp-page-section-inline">
          <div class="rp-page-section-kicker">Appendix</div>
          <div class="rp-page-section-note">Full ledger, audit trail, source trace, and AI workspace.</div>
        </div>
        <details class="rp-inspector-details rp-appendix-shell">
          <summary>
            <span>Appendix, expert inspector, and AI</span>
            <span class="rp-manage-summary">Open the ledger, audit trace, exports, and assistant tools</span>
          </summary>
          <div class="rp-card rp-appendix-card">
            <div class="rp-card-header">
              <div>
                <div class="rp-card-title">Appendix 损益表</div>
              </div>
              <div class="rp-appendix-toolbar">
                <div class="rp-tabs">
                  ${APPENDIX_PRESETS.map((preset) => `<button class="rp-tab ${currentState.ui.appendixPreset === preset.id ? "active" : ""}" data-appendix="${preset.id}">${preset.label}</button>`).join("")}
                </div>
                <div class="rp-flex">
                  <button class="rp-btn soft" data-action="export-json">Export JSON</button>
                  <button class="rp-btn soft" data-action="wipe-all">Wipe local data</button>
                </div>
              </div>
            </div>
            <div class="rp-card-body">
              ${renderAppendix(activeBundle.appendix, currentState.ui.appendixPreset)}
            </div>
          </div>
          <section class="rp-inspector-grid rp-appendix-audit-grid">
            ${renderExpertInspector(expertReview, sensitivities, diffSummary, comparisonBundle, insuranceCatalog)}
            <div class="rp-card">
              <div class="rp-card-header">
                <div>
                  <div class="rp-card-title">AI workflow</div>
                </div>
              </div>
              <div class="rp-card-body">
                ${renderAiPanel(syncedProfileRecord, syncedActivePlan, activeBundle, comparisonBundle)}
              </div>
            </div>
          </section>
        </details>
      </section>
      </details>
    </div>
  `;
  restoreFolds(appRoot, foldsBefore);
  const pageTitle = document.querySelector<HTMLElement>(".rp-page-title");
  if (pageTitle) pageTitle.textContent = planTitle(syncedProfileRecord.name);

  bindActions(planResults, activeBundle, comparisonBundle);
  bindDecisionRail(activeBundle, profile);
  bindVerdict();
  // Canvases inside a closed <details> have zero layout size and paint blank, so the
  // expert fold's charts must (re)paint when it opens. Bound fresh each render (innerHTML
  // replaced the element, clearing old listeners) → no leak; paintCharts is idempotent.
  app.querySelectorAll<HTMLDetailsElement>("#rp-expert-fold, #rp-play-fold, #rp-family-fold").forEach((fold) => {
    fold.addEventListener("toggle", () => {
      if (!fold.open) return;
      paintCharts(activeBundle);
      paintFuturesFan(activeBundle);
    });
  });
  paintCharts(activeBundle);
  paintFuturesFan(activeBundle);
  bindFuturesPlayback(activeBundle);
  paintTransientUi();
  renderToastIntoRoot();
  enhanceDetailsAffordance();
  // First-visit boot can race canvas layout; repaint once after settle.
  window.setTimeout(() => {
    paintCharts(activeBundle);
    paintFuturesFan(activeBundle);
  }, 200);
}

// "Mom" is shown as 妈妈 in Chinese; a profile nobody named is "you".
function personName(name: string): string {
  if (/^(mom|mum|mother|妈妈|媽媽)$/i.test(name.trim())) return t("妈妈", "Mom");
  if (isGenericProfileName(name)) return t("你", "You");
  return firstName(name);
}

function planTitle(name: string): string {
  if (name === SAMPLE_PROFILE.name) return t("退休计划（示范数字）", "Retirement plan (sample figures)");
  const who = personName(name);
  if (who === "You") return "Your retirement plan";
  return t(`${who}的退休计划`, `${who}'s retirement plan`);
}

// "2026-03" as words.
function monthInWords(yearMonth: string): string {
  const [year, month] = yearMonth.split("-").map(Number);
  if (!year || !month) return "";
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return t(`${year} 年 ${month} 月`, `${names[month - 1]} ${year}`);
}

function renderTopBar(profileRecord: ProfileRecord): string {
  const asOf = profileRecord.profile.figuresAsOf ? monthInWords(profileRecord.profile.figuresAsOf) : "";
  const big = isBigText();
  return `
    ${profileRecord.name === SAMPLE_PROFILE.name ? `
    <section class="rp-sample-note" role="note">
      <p><b>${t("这些是示范数字，不是你的。", "These are sample figures, not yours.")}</b> ${t("如果家人发了链接给你，请用那个链接打开。", "If family sent you a link, open that link instead.")}</p>
      <button type="button" class="rp-btn soft" data-action="own-figures">${t("填自己的数字", "Enter your own figures")}</button>
    </section>` : ""}
    <section class="rp-topbar">
      <div class="rp-topbar-who">
        ${asOf ? `<span>${t(`这是按 ${asOf}的数字算的。`, `Worked out from the figures of ${asOf}.`)}</span>` : ""}
        <button type="button" class="rp-linkish" data-action="show-figures">${t("看看用了哪些数字", "See the figures used")}</button>
      </div>
      <div class="rp-topbar-tools">
        <button type="button" class="rp-lang-pill rp-bigtext ${big ? "on" : ""}" data-action="big-text" aria-pressed="${big}">${t("大字", "Larger text")}</button>
        ${renderLangToggle()}
      </div>
    </section>
  `;
}

function renderToast(): string {
  if (!activeToast) return "";
  return `<div class="rp-toast rp-toast-${activeToast.kind}" role="status" aria-live="polite">${escapeHtml(activeToast.message)}</div>`;
}

function ensureAppChrome(): void {
  if (app.querySelector("#rp-app-root") && app.querySelector("#rp-toast-root")) return;
  app.innerHTML = `
    <div id="rp-toast-root" aria-live="polite" aria-atomic="true"></div>
    <div id="rp-app-root"></div>
  `;
}

function renderToastIntoRoot(): void {
  const toastRoot = app.querySelector<HTMLDivElement>("#rp-toast-root");
  if (!toastRoot) return;
  toastRoot.innerHTML = renderToast();
}

function enhanceDetailsAffordance(): void {
  app.querySelectorAll<HTMLElement>("details summary").forEach((summary) => {
    if (summary.querySelector(".rp-chevron")) return;
    const chevron = document.createElement("span");
    chevron.className = "rp-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.textContent = "▾";
    summary.appendChild(chevron);
  });
}

function renderProfiles(activeProfileId: string): string {
  return requireState().profiles.map((profile) => `
    <div class="rp-profile-row">
      <div class="rp-action-top rp-compact-top">
        <div class="rp-compact-copy">
          <strong>${escapeHtml(getPersonLabel(profile.name))}</strong>
          <div class="rp-card-subtitle">${profile.profile.sex} · ${profile.profile.birthDate}</div>
        </div>
        <div class="rp-flex">
          <button class="rp-btn ${profile.id === activeProfileId ? "primary" : "soft"}" data-profile-switch="${profile.id}">${profile.id === activeProfileId ? "Active" : "Open"}</button>
          <button class="rp-btn danger" data-profile-delete="${profile.id}">Delete</button>
        </div>
      </div>
    </div>
  `).join("");
}

function renderStartHereGuide(): string {
  return `
    <details class="rp-start-guide rp-onboarding">
      <summary>
        <span>Start here</span>
        <span class="rp-manage-summary">CPF balances, core details, then results</span>
      </summary>
      <div class="rp-start-guide-grid">
        <div class="rp-start-guide-step">
          <span>1</span>
          <div><strong>CPF balances</strong><small>cpf.gov.sg → My CPF → Account balances</small></div>
        </div>
        <div class="rp-start-guide-step">
          <span>2</span>
          <div><strong>Core details</strong><small>Bank savings, spending, insurance, and health conditions</small></div>
        </div>
        <div class="rp-start-guide-step">
          <span>3</span>
          <div><strong>Jump to results</strong><small>See your shortfall, top actions, and AI-ready summary</small></div>
        </div>
      </div>
    </details>
  `;
}

function renderPlans(plans: PlanData[], activePlanId: string): string {
  return plans.map((plan) => `
    <div class="rp-plan-row">
      <div class="rp-action-top rp-compact-top">
        <div class="rp-compact-copy">
          <strong>${plan.name}</strong>
          <div class="rp-card-subtitle">${plan.cpfPlan} · age ${plan.payoutStartAge} · ${plan.objective}</div>
        </div>
        <div class="rp-flex">
          <button class="rp-btn ${plan.id === activePlanId ? "primary" : "soft"}" data-plan-switch="${plan.id}">${plan.id === activePlanId ? "Active" : "Open"}</button>
          <button class="rp-btn danger" data-plan-delete="${plan.id}">Delete</button>
        </div>
      </div>
    </div>
  `).join("");
}

function renderExpertInspector(
  expertReview: { assumptions: string[]; findings: string[]; rationale: string[] },
  sensitivities: Array<{ label: string; impact: number; unit: string; signal: string; why: string }>,
  diffSummary: Array<{ label: string; current: number; comparison: number; delta: number; unit: string }>,
  comparisonBundle: PlanBundle | null,
  insuranceCatalog: ReturnType<typeof getInsuranceCatalogSummary>,
): string {
  return `
    <div class="rp-card">
      <div class="rp-card-header">
        <div>
          <div class="rp-card-title">Expert inspector</div>
        </div>
      </div>
      <div class="rp-card-body rp-stack rp-expert-body">
        <details class="rp-inspector-details">
          <summary>Assumptions and findings</summary>
          <div class="rp-insights-list rp-expert-list">
            ${expertReview.assumptions.map((item) => `<div class="rp-insight rp-expert-insight"><strong>Assumption</strong><div>${escapeHtml(item)}</div></div>`).join("")}
            ${expertReview.findings.map((item) => `<div class="rp-insight rp-expert-insight"><strong>Finding</strong><div>${escapeHtml(item)}</div></div>`).join("")}
          </div>
        </details>
        <details class="rp-inspector-details">
          <summary>Insurance catalog</summary>
          <div class="rp-insurance-meta-grid">
            <div class="rp-mini-list">
              <div class="rp-mini-item"><span>Provider</span><strong>${escapeHtml(insuranceCatalog.providerLabel)}</strong></div>
              <div class="rp-mini-item"><span>Plan</span><strong>${escapeHtml(insuranceCatalog.planLabel)}</strong></div>
              <div class="rp-mini-item"><span>Rider</span><strong>${escapeHtml(insuranceCatalog.riderLabel)}</strong></div>
              <div class="rp-mini-item"><span>Plan SKU</span><strong>${escapeHtml(insuranceCatalog.planSku)}</strong></div>
              <div class="rp-mini-item"><span>Rider SKU</span><strong>${escapeHtml(insuranceCatalog.riderSku)}</strong></div>
              <div class="rp-mini-item"><span>Plan effective</span><strong>${escapeHtml(insuranceCatalog.planEffectiveFrom)}</strong></div>
              <div class="rp-mini-item"><span>Rider effective</span><strong>${escapeHtml(insuranceCatalog.riderEffectiveFrom)}</strong></div>
              <div class="rp-mini-item"><span>Catalog version</span><strong>${escapeHtml(insuranceCatalog.generatedAt)}</strong></div>
              <div class="rp-mini-item"><span>Source</span><strong>${escapeHtml(insuranceCatalog.sourceLabel)}</strong></div>
              <div class="rp-mini-item"><span>Provider plans in catalog</span><strong>${insuranceCatalog.planCount}</strong></div>
            </div>
            <div class="rp-mini-list">
              <div class="rp-mini-item"><span>Target coverage</span><strong>${escapeHtml(insuranceCatalog.targetCoverage)}</strong></div>
              <div class="rp-mini-item"><span>Panel strength</span><strong>${escapeHtml(insuranceCatalog.panelStrength)}</strong></div>
              <div class="rp-mini-item"><span>Pre-auth rule</span><strong>${escapeHtml(insuranceCatalog.preAuthSummary)}</strong></div>
              <div class="rp-mini-item"><span>Benefit classes modeled</span><strong>${insuranceCatalog.benefitClassCount}</strong></div>
              <div class="rp-mini-item"><span>Source links in catalog</span><strong>${insuranceCatalog.sourceCount}</strong></div>
              <div class="rp-mini-item"><span>Plan source refs</span><strong>${escapeHtml(insuranceCatalog.planSourceRefs.join(", ") || "n/a")}</strong></div>
              <div class="rp-mini-item"><span>Rider source refs</span><strong>${escapeHtml(insuranceCatalog.riderSourceRefs.join(", ") || "n/a")}</strong></div>
              <div class="rp-mini-item"><span>Compatibility tags</span><strong>${escapeHtml(insuranceCatalog.compatibilityTags.join(", ") || "n/a")}</strong></div>
              <div class="rp-mini-item"><span>Source URL</span><strong class="rp-mini-link">${escapeHtml(insuranceCatalog.sourceUrl)}</strong></div>
            </div>
          </div>
        </details>
        <details class="rp-inspector-details">
          <summary>Top sensitivities</summary>
          <div class="rp-diff-list">
            ${sensitivities.slice(0, 6).map((item) => `
              <div class="rp-insight">
                <strong>${escapeHtml(item.label)} <span class="rp-chip">${escapeHtml(item.signal)}</span></strong>
                <div>${escapeHtml(item.why)}</div>
                <div class="rp-card-subtitle">Impact: ${formatInspectorDelta(item.impact, item.unit)}</div>
              </div>
            `).join("")}
          </div>
        </details>
        <details class="rp-inspector-details">
          <summary>Plan diff ${comparisonBundle ? `vs ${escapeHtml(comparisonBundle.plan.name)}` : "(add another plan to compare)"}</summary>
          <div class="rp-diff-list">
            ${comparisonBundle
              ? diffSummary.map((item) => `
                  <div class="rp-mini-item">
                    <span>${escapeHtml(item.label)}</span>
                    <strong>${formatInspectorDelta(item.delta, item.unit)}</strong>
                  </div>
                `).join("")
              : `<div class="rp-help">Create or duplicate another plan for this profile to see direct metric deltas here.</div>`}
          </div>
        </details>
        <details class="rp-inspector-details">
          <summary>Rationale notes</summary>
          <div class="rp-insights-list">${expertReview.rationale.map((item) => `<div class="rp-insight">${escapeHtml(item)}</div>`).join("")}</div>
        </details>
      </div>
    </div>
  `;
}

function renderAiPanel(profileRecord: ProfileRecord, plan: PlanData, bundle: PlanBundle, comparisonBundle: PlanBundle | null): string {
  const prompt = buildHandoffPrompt(profileRecord, plan, bundle.result);
  const actuaryBrief = buildAudienceBrief("actuary", profileRecord, plan, bundle.result);
  const doctorBrief = buildAudienceBrief("doctor", profileRecord, plan, bundle.result);
  const plannerBrief = buildAudienceBrief("planner", profileRecord, plan, bundle.result);
  const familyBrief = buildAudienceBrief("family", profileRecord, plan, bundle.result);
  const insuranceBrief = buildAudienceBrief("insurance", profileRecord, plan, bundle.result);
  const payload = buildStructuredPayload(profileRecord, plan, bundle.result);
  const diffPrompt = comparisonBundle ? buildDiffPrompt(profileRecord, plan, bundle.result, comparisonBundle.plan, comparisonBundle.result) : "";
  return `
    <div class="rp-field">
      <label>AI mode</label>
      <select class="rp-select" data-field="ui.aiMode">
        ${AI_MODES.map((mode) => `<option value="${mode.id}" ${requireState().ui.aiMode === mode.id ? "selected" : ""}>${mode.label}</option>`).join("")}
      </select>
      <div class="rp-help">
        Browser AI available: ${aiCaps.browser ? "Yes" : "No"}.
        ${aiCaps.browser ? "You can ask directly in this page when Local Browser AI is selected." : "To enable Local Browser AI in supported Chromium builds, turn on on-device model support in browser flags or use Claude/ChatGPT handoff."}
      </div>
    </div>
    ${requireState().ui.aiMode === "api" ? renderApiConfigPanel() : ""}
    <div class="rp-field">
      <label>Ask about this plan</label>
      <textarea class="rp-textarea" rows="4" data-inline-ai-question placeholder="Example: What do I need to do in the next 6 months to close the income gap?">${escapeHtml(inlineQuestionState.question)}</textarea>
      <div class="rp-flex">
        <button class="rp-btn accent" data-inline-ai-run="true">${inlineQuestionState.loading ? "Thinking…" : "Ask AI about my plan"}</button>
        <button class="rp-btn soft" data-inline-ai-suggest="retiree">Explain this for the retiree</button>
        <button class="rp-btn soft" data-inline-ai-suggest="family">What should the family do next?</button>
      </div>
      ${renderInlineAiResponse()}
    </div>
    <div class="rp-flex">
      <button class="rp-btn soft" data-ai-open="chatgpt">Open your plan in ChatGPT</button>
      <button class="rp-btn soft" data-ai-open="claude">Open your plan in Claude</button>
      <button class="rp-btn soft" data-copy-prompt="true">Copy expert prompt</button>
      <button class="rp-btn soft" data-copy-brief="actuary">Copy actuary brief</button>
      <button class="rp-btn soft" data-copy-brief="doctor">Copy doctor brief</button>
      <button class="rp-btn soft" data-copy-brief="planner">Copy planner brief</button>
      <button class="rp-btn soft" data-copy-brief="insurance">Copy insurance brief</button>
      <button class="rp-btn soft" data-copy-brief="family">Copy family brief</button>
      <button class="rp-btn soft" data-copy-payload="true">Copy structured JSON</button>
      ${comparisonBundle ? `<button class="rp-btn soft" data-copy-diff="true">Copy plan diff brief</button>` : ""}
    </div>
    <details class="rp-inspector-details">
      <summary>Expert prompt preview</summary>
      <div class="rp-codebox">${escapeHtml(prompt)}</div>
    </details>
    <details class="rp-inspector-details">
      <summary>Actuary brief preview</summary>
      <div class="rp-codebox">${escapeHtml(actuaryBrief)}</div>
    </details>
    <details class="rp-inspector-details">
      <summary>Doctor brief preview</summary>
      <div class="rp-codebox">${escapeHtml(doctorBrief)}</div>
    </details>
    <details class="rp-inspector-details">
      <summary>Planner brief preview</summary>
      <div class="rp-codebox">${escapeHtml(plannerBrief)}</div>
    </details>
    <details class="rp-inspector-details">
      <summary>Insurance brief preview</summary>
      <div class="rp-codebox">${escapeHtml(insuranceBrief)}</div>
    </details>
    <details class="rp-inspector-details">
      <summary>Family brief preview</summary>
      <div class="rp-codebox">${escapeHtml(familyBrief)}</div>
    </details>
    <details class="rp-inspector-details">
      <summary>Structured payload preview</summary>
      <div class="rp-codebox">${escapeHtml(payload)}</div>
    </details>
    ${comparisonBundle ? `
      <details class="rp-inspector-details">
        <summary>Plan diff prompt preview</summary>
        <div class="rp-codebox">${escapeHtml(diffPrompt)}</div>
      </details>
    ` : ""}
  `;
}

function renderInlineAiResponse(): string {
  if (inlineQuestionState.loading) {
    return `<div class="rp-help">Generating an answer for this plan…</div>`;
  }
  if (inlineQuestionState.error) {
    return `<div class="rp-alert rp-alert-warning">${escapeHtml(inlineQuestionState.error)}</div>`;
  }
  if (!inlineQuestionState.answer) return "";
  return `<div class="rp-codebox rp-inline-ai-answer">${escapeHtml(inlineQuestionState.answer)}</div>`;
}

function renderApiConfigPanel(): string {
  return `
    <div class="rp-form-grid three rp-api-config-grid">
      ${field("API endpoint", `<input class="rp-input" data-api-config="endpoint" value="${escapeAttr(apiConfig.endpoint)}">`, "OpenAI-compatible Responses API endpoint.")}
      ${field("Model", `<input class="rp-input" data-api-config="model" value="${escapeAttr(apiConfig.model)}">`, "Model name sent to the API endpoint.")}
      ${field("API key", `<input class="rp-input" type="password" data-api-config="apiKey" value="${escapeAttr(apiConfig.apiKey)}" autocomplete="off">`, "Stored in this browser only.")}
    </div>
  `;
}

function renderConvenience(): string {
  const blocks = Object.entries(QUICK_ACTIONS).map(([key, items]) => `
    <div class="rp-field">
      <label>${key}</label>
      <div class="rp-flex">${items.map((item) => `<button class="rp-btn soft" data-convenience="${item.id}">${item.label}</button>`).join("")}</div>
    </div>
  `);
  return `<div class="rp-section-stack">${blocks.join("")}</div>`;
}

function planTypeLabel(kind: string): string {
  return kind === "standard" ? t("标准", "Standard") : kind === "escalating" ? t("递增", "Escalating") : t("基本", "Basic");
}

function renderSummary(bundle: PlanBundle): string {
  const first = bundle.result.rows[0] ?? bundle.result.rows.at(-1);
  if (!first) return "";
  const perMonth = t("月", "m");
  const cards = [
    [t("终身入息（每月）", "CPF LIFE start"), `${currency.format(bundle.result.cpfInitialPayout)}/${perMonth}`, t(`${planTypeLabel(bundle.plan.cpfPlan)}计划；如果填了公积金 app 显示的入息，就按那个数字调整。`, `${planTypeLabel(bundle.plan.cpfPlan)} plan, calibrated to observed payout if one is recorded.`), "neutral"],
    [t("预计寿命（中位数）", "Median death age"), bundle.result.medianAge.toFixed(1), t(`众数 ${bundle.result.modalAge.toFixed(1)} · p90 ${bundle.result.p90Age.toFixed(1)}`, `Modal ${bundle.result.modalAge.toFixed(1)} · p90 ${bundle.result.p90Age.toFixed(1)}`), "neutral"],
    [t("应急的钱（适中）", "Balanced buffer"), currency.format(first.emergencyBalanced), t("根据基本开销和这个年龄的医疗风险，建议留着应急的钱。", "Recommended reserve based on basic spend and age-adjusted medical risk."), "positive"],
    [t("每年自付的医药费", "Medical cash / yr"), currency.format(first.medicalCash), t("扣掉保险和保健储蓄付的部分，估计还要自己付的钱。", "Estimated out-of-pocket after insurer and MediSave contributions."), "warning"],
    [t("家人省下的税", "Family tax saved / yr"), currency.format(first.taxSavingsAnnual), t("根据家人填补公积金的数目和他们的税率估算。", "Estimated from modeled family top-ups and marginal tax rates."), "positive"],
    [t("留下的钱（活到预计寿命时）", "Estate at median"), currency.format(lookupByAge(bundle.result.rows, bundle.result.medianAge)?.estateEquivalent || 0), t("活到预计寿命（中位数）左右时，大约能留下的钱。", "Estate-equivalent balance near median life expectancy."), "positive"],
  ];
  return cards.map(([title, value, note, tone]) => `
    <div class="rp-summary-card ${tone ? `rp-summary-card-${tone}` : ""}">
      <h3>${title}</h3>
      <strong>${value}</strong>
      <p>${note}</p>
    </div>
  `).join("");
}

// ===== Step-by-step onboarding (first visit) =====

const ONBOARDED_KEY = "rp-onboarded-v1";

interface OnboardingDraft {
  step: number;
  birthYear: number;
  sex: "female" | "male";
  cpfTotal: number | null;
  spendMonthly: number | null;
}

const onboardingDraft: OnboardingDraft = { step: 0, birthYear: 1962, sex: "female", cpfTotal: null, spendMonthly: null };

// The three-question start. It no longer greets every visitor: the page opens with
// figures already in it, and the questions run when someone asks to enter their own.
let wizardOpen = false;

function markOnboarded(): void {
  wizardOpen = false;
  try {
    window.localStorage.setItem(ONBOARDED_KEY, "1");
  } catch {
    /* private mode: proceed without persisting */
  }
}

function renderOnboarding(): void {
  const appRoot = app.querySelector<HTMLDivElement>("#rp-app-root");
  if (!appRoot) return;
  const d = onboardingDraft;
  const steps = [
    `
      <div class="rp-onb-q">${t("你是哪一年出生的？是男是女？", "Which year were you born, and are you a woman or a man?")}</div>
      <div class="rp-onb-row">
        <input type="number" class="rp-onb-input" id="rp-onb-year" inputmode="numeric" min="1930" max="1985" value="${d.birthYear}">
        <span class="rp-onb-unit">${t("年出生", "year of birth")}</span>
      </div>
      <div class="rp-onb-opts">
        <button type="button" class="rp-onb-opt ${d.sex === "female" ? "sel" : ""}" data-onb-sex="female">${t("女", "Woman")}</button>
        <button type="button" class="rp-onb-opt ${d.sex === "male" ? "sel" : ""}" data-onb-sex="male">${t("男", "Man")}</button>
      </div>`,
    `
      <div class="rp-onb-q">${t("你的公积金户头里，大概有多少钱？", "Roughly how much is in your CPF?")}</div>
      <div class="rp-onb-hint">${t("💡 打开手机里的公积金 app（CPF Mobile）就看得到。不确定的话，先选个大概，以后随时可以改。", "💡 Open the CPF app on your phone to check. Not sure? Pick a rough range — you can change it anytime.")}</div>
      <div class="rp-onb-opts rp-onb-stack">
        <button type="button" class="rp-onb-opt ${d.cpfTotal === 80000 ? "sel" : ""}" data-onb-cpf="80000">${t("$10 万以下", "Under $100k")}</button>
        <button type="button" class="rp-onb-opt ${d.cpfTotal === 200000 ? "sel" : ""}" data-onb-cpf="200000">${t("$10 万 – $30 万", "$100k – $300k")}</button>
        <button type="button" class="rp-onb-opt ${d.cpfTotal === 400000 ? "sel" : ""}" data-onb-cpf="400000">${t("$30 万以上", "Above $300k")}</button>
      </div>
      <div class="rp-onb-row">
        <span class="rp-onb-unit">${t("✏️ 或者自己填数目：", "✏️ Or enter the exact amount:")}</span>
        <input type="number" class="rp-onb-input" id="rp-onb-cpf-exact" inputmode="numeric" min="0" step="1000" placeholder="$">
      </div>`,
    `
      <div class="rp-onb-q">${t("你每个月大概花多少钱？", "Roughly how much do you spend each month?")}</div>
      <div class="rp-onb-hint">${t("吃的、水电费、车费，全部算在内。", "Food, bills, transport — everything counted.")}</div>
      <div class="rp-onb-opts rp-onb-stack">
        <button type="button" class="rp-onb-opt ${d.spendMonthly === 1500 ? "sel" : ""}" data-onb-spend="1500">${t("每月大约 $1,500", "About $1,500 / mo")} <small>${t("省着过", "simple")}</small></button>
        <button type="button" class="rp-onb-opt ${d.spendMonthly === 2300 ? "sel" : ""}" data-onb-spend="2300">${t("每月大约 $2,300", "About $2,300 / mo")} <small>${t("过得舒服", "comfortable")}</small></button>
        <button type="button" class="rp-onb-opt ${d.spendMonthly === 3200 ? "sel" : ""}" data-onb-spend="3200">${t("每月大约 $3,200", "About $3,200 / mo")} <small>${t("偶尔去旅行", "with treats")}</small></button>
      </div>
      <div class="rp-onb-row">
        <span class="rp-onb-unit">${t("✏️ 或者自己填数目：", "✏️ Or enter the exact amount:")}</span>
        <input type="number" class="rp-onb-input" id="rp-onb-spend-exact" inputmode="numeric" min="0" step="100" placeholder="${t("$ / 月", "$ / mo")}">
      </div>`,
  ];
  const isLast = d.step === steps.length - 1;
  appRoot.innerHTML = `
    <div class="rp-onb">
      <div class="rp-onb-card">
        <div class="rp-onb-top">
          <div class="rp-onb-progress">
            ${steps.map((_, i) => `<i class="${i <= d.step ? "on" : ""}"></i>`).join("")}
            <span>${t(`第 ${d.step + 1} 题，共 ${steps.length} 题`, `Question ${d.step + 1} of ${steps.length}`)}</span>
          </div>
          ${renderLangToggle()}
        </div>
        ${steps[d.step]}
        <div class="rp-onb-sharp">
          <div class="rp-onb-sharp-bar"><span style="width:${Math.round(((d.step + 1) / (steps.length + 1)) * 100)}%"></span></div>
          <div class="rp-onb-sharp-lbl">${t("每答一题，算得就更准一点", "Each answer sharpens your picture")}</div>
        </div>
        <div class="rp-onb-actions">
          ${d.step > 0 ? `<button type="button" class="rp-btn soft" data-onb-back>${t("‹ 上一题", "‹ Back")}</button>` : ""}
          <button type="button" class="rp-btn accent rp-onb-next" data-onb-next>${isLast ? t("看结果 →", "See my picture →") : t("下一题 →", "Next →")}</button>
        </div>
        <button type="button" class="rp-onb-skip" data-onb-skip>${t("先跳过，用新加坡人的平均数字（以后随时可以改）", "Skip with Singapore averages (change anytime)")}</button>
      </div>
    </div>`;
  bindOnboarding(appRoot);
}

function bindOnboarding(appRoot: HTMLDivElement): void {
  const d = onboardingDraft;
  bindLangToggle(appRoot);
  appRoot.querySelectorAll<HTMLButtonElement>("[data-onb-sex]").forEach((btn) => {
    btn.addEventListener("click", () => {
      d.sex = btn.dataset.onbSex === "male" ? "male" : "female";
      renderOnboarding();
    });
  });
  appRoot.querySelectorAll<HTMLButtonElement>("[data-onb-cpf]").forEach((btn) => {
    btn.addEventListener("click", () => {
      d.cpfTotal = Number(btn.dataset.onbCpf);
      renderOnboarding();
    });
  });
  appRoot.querySelectorAll<HTMLButtonElement>("[data-onb-spend]").forEach((btn) => {
    btn.addEventListener("click", () => {
      d.spendMonthly = Number(btn.dataset.onbSpend);
      renderOnboarding();
    });
  });
  appRoot.querySelector<HTMLButtonElement>("[data-onb-back]")?.addEventListener("click", () => {
    d.step = Math.max(0, d.step - 1);
    renderOnboarding();
  });
  appRoot.querySelector<HTMLButtonElement>("[data-onb-skip]")?.addEventListener("click", () => {
    markOnboarded();
    render();
  });
  appRoot.querySelector<HTMLButtonElement>("[data-onb-next]")?.addEventListener("click", () => {
    const yearInput = appRoot.querySelector<HTMLInputElement>("#rp-onb-year");
    if (yearInput) {
      const year = Number(yearInput.value);
      if (Number.isFinite(year) && year >= 1930 && year <= 1985) d.birthYear = year;
    }
    const cpfExact = appRoot.querySelector<HTMLInputElement>("#rp-onb-cpf-exact");
    if (cpfExact && cpfExact.value) {
      const value = Number(cpfExact.value);
      if (Number.isFinite(value) && value >= 0) d.cpfTotal = value;
    }
    const spendExact = appRoot.querySelector<HTMLInputElement>("#rp-onb-spend-exact");
    if (spendExact && spendExact.value) {
      const value = Number(spendExact.value);
      if (Number.isFinite(value) && value > 0) d.spendMonthly = value;
    }
    if (d.step < 2) {
      d.step += 1;
      renderOnboarding();
      return;
    }
    applyOnboarding();
  });
}

function applyOnboarding(): void {
  const currentState = requireState();
  const profileRecord = getActiveProfile(currentState);
  const profile = profileRecord.profile;
  const d = onboardingDraft;
  profile.birthDate = `${d.birthYear}-06-15`;
  profile.sex = d.sex;
  if (d.cpfTotal !== null) {
    // Retirement-age split: most CPF sits in RA by now; keep MA modest.
    profile.ra = Math.round(d.cpfTotal * 0.7);
    profile.oa = Math.round(d.cpfTotal * 0.2);
    profile.sa = 0;
    profile.ma = Math.round(d.cpfTotal * 0.1);
  }
  if (d.spendMonthly !== null) {
    profile.basicSpendMonthly = d.spendMonthly;
  }
  markOnboarded();
  void persist();
}

function renderFuturesTopline(bundle: PlanBundle, profile: ProfileData): string {
  const fut = bundle.futures;
  const redOf100 = 100 - fut.okOf100;
  const breachAges = fut.redFutures.map((f) => f.breachAge).sort((a, b) => a - b);
  const typicalBreach = breachAges.length ? breachAges[Math.floor(breachAges.length / 2)] : null;
  const dots = Array.from({ length: 100 }, (_, i) =>
    `<i class="${i < fut.okOf100 ? "" : "bad"}" style="animation-delay:${i * 12}ms"></i>`
  ).join("");

  const plan = bundle.plan;
  const planLabel = plan.cpfPlan === "standard"
    ? t("标准计划", "Standard plan")
    : plan.cpfPlan === "escalating"
      ? t("递增计划", "Escalating plan")
      : t("基本计划", "Basic plan");
  const chips = [
    t(`<b>${plan.payoutStartAge} 岁开始领</b>`, `<b>Payouts at ${plan.payoutStartAge}</b>`),
    `<b>${planLabel}</b>`,
    t(`每个月开销 <b>${currency.format(profile.basicSpendMonthly)}</b>`, `Monthly spend <b>${currency.format(profile.basicSpendMonthly)}</b>`),
    t(`转进退休户头 <b>${currency.format(plan.oneOffTopup || 0)}</b>`, `Locked in <b>${currency.format(plan.oneOffTopup || 0)}</b>`),
  ].map((c) => `<span>${c}</span>`).join("");

  const tightensLabel = typicalBreach
    ? t(`大约 ${typicalBreach} 岁以前存款剩下不多`, `tightens before ~${typicalBreach}`)
    : t("存款剩下不多", "tightens");

  return `
    <div class="rp-futures" id="rp-futures">
      <div class="rp-futures-main">
        <div>
          <div class="rp-futures-hero">${t(
            `<b>${fut.okOf100}</b> / 100 种情况，钱够用一辈子`,
            `<b>${fut.okOf100}</b> / 100 futures, your money outlives you`,
          )}</div>
        </div>
        <div class="rp-futures-dots" aria-label="${t("模拟的 100 种情况", "100 simulated futures")}">${dots}</div>
        <div class="rp-futures-legend">
          <span><i class="good"></i>${t("钱够用", "lasts")} · ${fut.okOf100}</span>
          <span><i class="bad"></i>${tightensLabel} · ${redOf100}${t("（公积金入息还是每个月照发）", " (CPF LIFE keeps paying)")}</span>
        </div>
        <button type="button" class="rp-futures-play" id="rp-futures-play">${futuresPlayLabel()}</button>
      </div>
      <div class="rp-futures-side">
        <div class="rp-futures-fanwrap">
          <canvas id="chart-futures-fan" width="760" height="280"></canvas>
        </div>
        <div class="rp-futures-fancaption">${t(
          "绿色范围：100 种情况里，有 80 种的存款落在这里面",
          "80 of 100 futures fall inside the band; some fall outside",
        )}</div>
      </div>
      <div class="rp-futures-chips">${chips}</div>
    </div>`;
}

// ===== Decision rail (Task 4): four linked decision cards + per-decision zoom ritual =====
// Every control here mutates the SAME active plan/profile the legacy forms use and goes
// through persist()→render(), so the hero, dots, fan and deltas all re-render together
// (one linked state — no panel left on a stale scenario). All copy via t(); all ritual
// numbers trace to engine outputs (buildBaselineSurvival / profile risk factors /
// bundle.futures.redFutures) with no invented magnitudes.

const PARKED_KEY = "rp-parked";
const DISEASE_LABELS = new Map(SUPPORTED_DISEASES.map((d) => [d.key, d.label] as const));

// zh labels for the conditions a user can actually enter (SUPPORTED_DISEASES). Keeps the
// mom-facing 里面看 ritual single-language in zh; falls back to the English DB label for
// any key not mapped. EN mode always uses the English DB label.
const DISEASE_LABELS_ZH: Record<string, string> = {
  hypertension: "高血压", diabetes: "糖尿病", hyperlipidemia: "高血脂", obesity: "肥胖",
  "coronary-artery-disease": "冠心病", "heart-failure": "心力衰竭", "atrial-fibrillation": "心房颤动",
  "heart-attack": "心脏病发作史", stroke: "中风史", tia: "短暂性脑缺血发作",
  "peripheral-arterial-disease": "周围动脉疾病", "chronic-kidney-disease": "慢性肾病",
  dialysis: "透析依赖性肾病", asthma: "哮喘", copd: "慢性阻塞性肺病", "sleep-apnea": "睡眠呼吸暂停",
  parkinsons: "帕金森病", dementia: "失智症", osteoporosis: "骨质疏松", osteoarthritis: "骨关节炎",
  "rheumatoid-arthritis": "类风湿关节炎", lupus: "系统性红斑狼疮", "chronic-hepatitis": "慢性肝炎",
  cirrhosis: "肝硬化", "breast-cancer": "乳腺癌", "colorectal-cancer": "结直肠癌", "lung-cancer": "肺癌",
  "prostate-cancer": "前列腺癌", "ovarian-cancer": "卵巢癌", "cervical-cancer": "宫颈癌",
  "thyroid-cancer": "甲状腺癌", "liver-cancer": "肝癌", "pancreatic-cancer": "胰腺癌",
  "gastric-cancer": "胃癌", "bladder-cancer": "膀胱癌", "kidney-cancer": "肾癌", "uterine-cancer": "子宫癌",
  "brain-cancer": "脑癌", "nasopharyngeal-cancer": "鼻咽癌", "skin-cancer": "皮肤癌", lymphoma: "淋巴瘤",
  leukemia: "白血病", "multiple-myeloma": "多发性骨髓瘤", cardiomyopathy: "心肌病",
  "valvular-heart-disease": "心脏瓣膜病", "deep-vein-thrombosis": "深静脉血栓/肺栓塞史", epilepsy: "癫痫",
  "multiple-sclerosis": "多发性硬化", depression: "重度抑郁症", schizophrenia: "精神分裂症谱系障碍",
  ibd: "炎症性肠病", psoriasis: "银屑病", gout: "痛风", "spinal-stenosis": "椎管狭窄/退行性脊椎病",
  glaucoma: "青光眼", "macular-degeneration": "黄斑变性", "chronic-liver-failure": "慢性肝衰竭",
};

// zh names for the handful of lifestyle-equivalent destinations (place names, kept as
// proper nouns but localized for the zh sentence). English fallback for any unmapped key.
const DESTINATION_LABELS_ZH: Record<string, string> = {
  japan: "日本", europe: "欧洲", africa: "非洲", us: "美国", sea: "东南亚",
};

function diseaseLabel(key: string): string {
  if (getLang() === "zh") return DISEASE_LABELS_ZH[key] ?? DISEASE_LABELS.get(key) ?? key;
  return DISEASE_LABELS.get(key) ?? key;
}

function getParkedDate(cardId: string): string | null {
  try {
    const map = JSON.parse(window.localStorage.getItem(PARKED_KEY) || "{}") as Record<string, unknown>;
    const value = map[cardId];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function setParkedDate(cardId: string, iso: string): void {
  try {
    const map = JSON.parse(window.localStorage.getItem(PARKED_KEY) || "{}") as Record<string, string>;
    map[cardId] = iso;
    window.localStorage.setItem(PARKED_KEY, JSON.stringify(map));
  } catch {
    /* private mode: skip persistence */
  }
}

function planSparkline(kind: string): string {
  // flat (standard), rising (escalating), falling (basic)
  const path = kind === "escalating" ? "M2,15 L10,9 L18,3" : kind === "basic" ? "M2,4 L10,9 L18,14" : "M2,9 L18,9";
  return `<svg class="rp-rail-spark" viewBox="0 0 20 18" width="32" height="18" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function renderAgeDelta(bundle: PlanBundle, profile: ProfileData): string {
  const plan = bundle.plan;
  const candidateAge = plan.payoutStartAge >= 70 ? 69 : plan.payoutStartAge + 1;
  if (candidateAge === plan.payoutStartAge) return "";
  const altPlan = { ...plan, payoutStartAge: candidateAge };
  const altResult = runPlan(profile, altPlan);
  const altFut = simulateFutures(altResult, profile, altPlan);
  const okDelta = altFut.okOf100 - bundle.futures.okOf100;
  const payoutDelta = Math.round(altResult.cpfInitialPayout - bundle.result.cpfInitialPayout);
  const altMinLiquid = Math.round(Math.min(...altFut.bands.map((b) => b.p10)));
  const okDeltaStr = `${okDelta >= 0 ? "+" : ""}${okDelta}`;
  const payoutStr = currency.format(Math.abs(payoutDelta));
  const gapWarn = altMinLiquid < 0
    ? t(`，<span class="warn">最坏的情况下会缺 ${currency.format(Math.abs(altMinLiquid))}</span>`, ` — <span class="warn">worst cash gap ${currency.format(Math.abs(altMinLiquid))}</span>`)
    : "";
  return `<div class="rp-futures-delta">${t(
    `改成 ${candidateAge} 岁开始领：<b>${altFut.okOf100}/100</b> 种情况钱够用（${okDeltaStr}），每个月${payoutDelta >= 0 ? "多领" : "少领"} <b>${payoutStr}</b>${gapWarn}`,
    `Start at ${candidateAge} instead: <b>${altFut.okOf100}/100</b> futures last (${okDeltaStr}), <b>${payoutStr}</b> ${payoutDelta >= 0 ? "more" : "less"}/mo${gapWarn}`,
  )}</div>`;
}

function renderLockDelta(bundle: PlanBundle, profile: ProfileData, maxLock: number): string {
  const plan = bundle.plan;
  const current = plan.oneOffTopup || 0;
  const candidate = current < maxLock ? Math.min(maxLock, current + 50000) : 0;
  if (candidate === current) return "";
  const altPlan = { ...plan, oneOffTopup: candidate };
  const altResult = runPlan(profile, altPlan);
  const altFut = simulateFutures(altResult, profile, altPlan);
  const okDelta = altFut.okOf100 - bundle.futures.okOf100;
  const payoutDelta = Math.round(altResult.cpfInitialPayout - bundle.result.cpfInitialPayout);
  const okDeltaStr = `${okDelta >= 0 ? "+" : ""}${okDelta}`;
  const dir = candidate > current ? t("多转", "lock") : t("少转", "unlock");
  const amt = currency.format(Math.abs(candidate - current));
  return `<div class="rp-futures-delta">${t(
    `${dir} <b>${amt}</b> 进退休户头：<b>${altFut.okOf100}/100</b> 种情况钱够用（${okDeltaStr}），每个月${payoutDelta >= 0 ? "多领" : "少领"} <b>${currency.format(Math.abs(payoutDelta))}</b>`,
    `${dir} <b>${amt}</b> into RA: <b>${altFut.okOf100}/100</b> futures last (${okDeltaStr}), <b>${currency.format(Math.abs(payoutDelta))}</b> ${payoutDelta >= 0 ? "more" : "less"}/mo`,
  )}</div>`;
}

function renderZoomRitual(cardId: string, bundle: PlanBundle, profile: ProfileData, isPlan: boolean): string {
  const currentAge = bundle.result.currentAge;
  const sex = profile.sex;
  const who = sex === "male" ? t("男性", "men") : t("女性", "women");

  // 外面看 — UNADJUSTED base rate (reference class before her specifics)
  const base = buildBaselineSurvival(currentAge, sex);
  const survivalAt = (target: number): number | null => base.points.find((p) => p.age === target)?.survival ?? null;
  const s85 = survivalAt(85);
  const s90 = survivalAt(90);
  const outside = (s85 !== null && s90 !== null)
    ? t(
        `100 个和你同龄的${who}（${currentAge} 岁）当中，大约 <b>${Math.round(s85 * 100)}</b> 个会活过 85 岁，<b>${Math.round(s90 * 100)}</b> 个会活过 90 岁。`,
        `Of 100 ${who} like you (age ${currentAge}): about <b>${Math.round(s85 * 100)}</b> live past 85, <b>${Math.round(s90 * 100)}</b> past 90.`,
      )
    : t("根据新加坡同龄人的寿命统计。", "Based on Singapore peers' survival rates.");

  // 里面看 — named nudges from the SAME fields computeRiskMultiplier reads (direction only)
  const nudges: Array<{ label: string; dir: "up" | "down" }> = [];
  if (profile.smoking === "current") nudges.push({ label: t("现在有抽烟", "current smoker"), dir: "up" });
  else if (profile.smoking === "former") nudges.push({ label: t("以前抽过烟", "former smoker"), dir: "up" });
  if (profile.alcohol === "heavy") nudges.push({ label: t("酒喝得多", "heavy drinking"), dir: "up" });
  if (profile.selfRatedHealth === "poor") nudges.push({ label: t("自己觉得健康不好", "self-rated poor health"), dir: "up" });
  else if (profile.selfRatedHealth === "good") nudges.push({ label: t("自己觉得健康不错", "self-rated good health"), dir: "down" });
  if (profile.frailty === "frail") nudges.push({ label: t("身体虚弱", "frail"), dir: "up" });
  else if (profile.frailty === "prefrail") nudges.push({ label: t("身体有点弱", "pre-frail"), dir: "up" });
  if (profile.mobility !== "independent") nudges.push({ label: t("走动需要人帮忙", "mobility needs help"), dir: "up" });
  if (profile.cognition !== "normal") nudges.push({ label: t("记忆力或认知有问题", "cognition affected"), dir: "up" });
  (profile.chronicConditions || []).forEach((c) => nudges.push({ label: diseaseLabel(c), dir: "up" }));
  (profile.priorSeriousConditions || []).forEach((c) => nudges.push({ label: `${diseaseLabel(c)}${t("（以前得过）", " (prior)")}`, dir: "up" }));
  const iv = bundle.plan.interventions;
  if (iv.exerciseUpgrade) nudges.push({ label: t("打算多做运动", "exercise upgrade"), dir: "down" });
  if (iv.bpControl) nudges.push({ label: t("控制血压", "BP control"), dir: "down" });
  if (iv.smokingCessation && profile.smoking === "current") nudges.push({ label: t("打算戒烟", "quit-smoking plan"), dir: "down" });
  const nudgesHtml = nudges.length
    ? nudges.map((n) => `<span class="rp-nudge ${n.dir}">${escapeHtml(n.label)} ${n.dir === "up" ? t("寿命估短一点", "↑ risk") : t("寿命估长一点", "↓ risk")}</span>`).join("")
    : `<span class="rp-help">${t("没有特别的因素，用的是新加坡人的平均数字。", "No standout factors — using Singapore averages.")}</span>`;

  // 预演失败 — group the ACTUAL red futures by cause (no hardcoded empty buckets)
  const paths = bundle.futures.paths;
  const byCause = new Map<string, number[]>();
  bundle.futures.redFutures.forEach((f) => {
    const arr = byCause.get(f.cause) ?? [];
    arr.push(f.breachAge);
    byCause.set(f.cause, arr);
  });
  const causeMeta: Record<string, { label: string; fix: string }> = {
    medical: { label: t("医药费", "medical bills"), fix: t("看看保险和终身健保够不够", "review insurance & MediShield gaps") },
    market: { label: t("投资下跌", "market swings"), fix: t("多留一些现金应急", "keep a bigger cash buffer") },
    longevity: { label: t("特别长寿", "living longer"), fix: t("可以考虑迟一点开始领，或者多转一些进退休户头", "defer payouts or lock more into RA") },
  };
  const premortemRows = [...byCause.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 3)
    .map(([cause, breaches]) => {
      const sorted = [...breaches].sort((a, b) => a - b);
      const medBreach = sorted[Math.floor(sorted.length / 2)] ?? 0;
      const pct = Math.round((breaches.length / paths) * 100);
      const meta = causeMeta[cause] ?? { label: cause, fix: "" };
      return { pct, medBreach, label: meta.label, fix: meta.fix };
    });
  const premortemHtml = premortemRows.length
    ? premortemRows.map((r) => `<div class="rp-premortem">${t(
        `100 种情况里，大约 <b>${r.pct}</b> 种会因为<b>${r.label}</b>，在 ${r.medBreach} 岁左右存款剩下不多 → ${r.fix}`,
        `~<b>${r.pct}</b> of 100 futures tighten from <b>${r.label}</b> around age ${r.medBreach} → ${r.fix}`,
      )}</div>`).join("")
    : `<div class="rp-help">${t("目前没有钱不够用的情况，很稳。", "No tightening futures right now — solid.")}</div>`;

  const parked = getParkedDate(cardId);
  const commitHtml = `${isPlan
    ? `<button type="button" class="rp-btn soft rp-rail-decide" data-rail-commit="${cardId}" data-rail-plan-final="1">${t("就选这个", "Decide this")}</button>
       <div class="rp-rail-final" data-rail-final="${cardId}" hidden>
         <span class="warn">${t("🔴 加入 30 天以后就不能改了。确定吗？", "🔴 Final 30 days after enrolment. Sure?")}</span>
         <button type="button" class="rp-btn accent" data-rail-confirm="${cardId}">${t("确定", "Confirm")}</button>
       </div>`
    : `<button type="button" class="rp-btn soft rp-rail-decide" data-rail-commit="${cardId}">${t("就选这个", "Decide this")}</button>`}
    <button type="button" class="rp-btn soft" data-rail-park="${cardId}">${t("以后再说", "Park for now")}</button>
    <span class="rp-rail-parkchip" data-rail-parkchip="${cardId}" ${parked ? "" : "hidden"}>${parked ? t(`以后再说 · ${parked}`, `Parked · ${parked}`) : ""}</span>`;

  return `
    <details class="rp-rail-zoom rp-inspector-details">
      <summary><span>${t("看仔细一点", "Look deeper")}</span></summary>
      <div class="rp-rail-ritual">
        <div class="rp-ritual-block">
          <div class="rp-ritual-h">${t("和同龄人比", "Outside view · people like you")}</div>
          <div>${outside}</div>
        </div>
        <div class="rp-ritual-block">
          <div class="rp-ritual-h">${t("你自己的情况（会影响估计的寿命）", "Inside view · your factors")}</div>
          <div class="rp-nudge-list">${nudgesHtml}</div>
        </div>
        <div class="rp-ritual-block">
          <div class="rp-ritual-h">${t("钱可能在什么时候不够", "Premortem · how money tightens")}</div>
          <div class="rp-premortem-list">${premortemHtml}</div>
        </div>
        <div class="rp-ritual-block rp-rail-commit">${commitHtml}</div>
      </div>
    </details>`;
}

// ===== The verdict: which plan, what age, how much to move in =====
// The strategy search (models/cpf-decision.ts) takes a second or two, so it runs in
// short slices after the page has painted and fills this card in when it finishes.
// A finished search is kept while the member tries plans, ages and top-ups, because
// its answer does not depend on those three choices.
interface DecisionRun {
  key: string;
  search: DecisionSearch;
  // Starts once the search has an answer: does it survive figures that are a bit off?
  stress: StressCheck | null;
  timer: number | null;
}
let decisionRun: DecisionRun | null = null;
const DECISION_SLICE_MS = 30;

function ensureDecisionRun(profile: ProfileData, plan: PlanData): DecisionRun {
  const key = decisionCacheKey(profile, plan);
  if (decisionRun && decisionRun.key === key) return decisionRun;
  if (decisionRun?.timer != null) window.clearTimeout(decisionRun.timer);
  const run: DecisionRun = { key, search: createDecisionSearch(profile, plan), stress: null, timer: null };
  decisionRun = run;
  // Copies, because the stress check starts seconds later and the interface edits
  // its profile and plan in place.
  const profileAtStart = structuredClone(profile);
  const planAtStart = structuredClone(plan);
  const tick = () => {
    run.timer = null;
    if (decisionRun !== run) return;
    const started = performance.now();
    if (!run.stress) {
      let finished = false;
      while (!finished && performance.now() - started < DECISION_SLICE_MS) finished = run.search.step();
      if (finished) {
        run.stress = createStressCheck(profileAtStart, planAtStart, run.search.result() as DecisionAnalysis);
        refreshVerdict();
      } else {
        const bar = app.querySelector<HTMLElement>("#rp-verdict-bar");
        if (bar) bar.style.width = `${Math.round((run.search.done / Math.max(1, run.search.total)) * 100)}%`;
      }
      run.timer = window.setTimeout(tick, 0);
      return;
    }
    // One strategy at a time; repaint the stress block each time a case finishes.
    const before = run.stress.done;
    let finished = run.stress.done >= run.stress.total;
    while (!finished && run.stress.done === before && performance.now() - started < DECISION_SLICE_MS) finished = run.stress.step();
    if (run.stress.done !== before) refreshStress();
    if (!finished) run.timer = window.setTimeout(tick, 0);
  };
  run.timer = window.setTimeout(tick, 60);
  return run;
}

// Repaints only the verdict card, so finishing the search does not disturb a slider
// the member is holding.
function refreshVerdict(): void {
  if (!state) return;
  const host = app.querySelector<HTMLElement>("#rp-verdict");
  if (!host) return;
  const profile = getActiveProfile(state).profile;
  const plan = getActivePlan(state);
  swapHtml(host, renderVerdict(profile, plan, host.dataset.receiving === "1"), true);
  bindVerdict();
}

function refreshStress(): void {
  const host = app.querySelector<HTMLElement>("#rp-verdict-stress");
  const analysis = decisionRun?.search.result();
  if (!host || !decisionRun?.stress || !analysis) return;
  swapHtml(host, renderStress(analysis, decisionRun.stress));
}

// "Does the answer change if the figures are off?" One line per case.
function renderStress(analysis: DecisionAnalysis, stress: StressCheck): string {
  if (stress.total === 0) return "";
  const base = analysis.recommended.option;
  const results = stress.results();
  // The cases move the spending level the answer was worked out at.
  const spend = analysis.comparedAtSpendMonthly;
  const label = (id: StressResult["id"]): string => {
    if (id === "spend-up") return t(`每个月多花 ${Math.round(STRESS_SPEND_SHARE * 100)}%（${moneyRound(spend * (1 + STRESS_SPEND_SHARE), 50)}）`, `Spending ${Math.round(STRESS_SPEND_SHARE * 100)}% more (${moneyRound(spend * (1 + STRESS_SPEND_SHARE), 50)} a month)`);
    if (id === "spend-down") return t(`每个月少花 ${Math.round(STRESS_SPEND_SHARE * 100)}%（${moneyRound(spend * (1 - STRESS_SPEND_SHARE), 50)}）`, `Spending ${Math.round(STRESS_SPEND_SHARE * 100)}% less (${moneyRound(spend * (1 - STRESS_SPEND_SHARE), 50)} a month)`);
    if (id === "savings-down") return t(`银行存款和投资少了 ${Math.round(STRESS_SAVINGS_SHARE * 100)}%`, `Bank savings and investments ${Math.round(STRESS_SAVINGS_SHARE * 100)}% lower`);
    if (id === "family-stops") return t("家人不再帮忙填补公积金，也不再给家用", "Family top-ups and support stop");
    return t("实际年龄比填的大一岁", "A year older than entered");
  };
  // Each case shows its own answer in full, so nothing has to be worked out from a
  // list of differences. A tick means the step for today still points the same way.
  const rows = results.map((item) => {
    const identical = item.option !== null && !item.lowered && item.sameMove && item.samePlan && item.option.payoutStartAge === base.payoutStartAge;
    // A case whose spending no strategy can carry says so before giving its answer,
    // which was then worked out at the level the savings can carry.
    const strained = item.lowered
      ? t(
        `这样花的话，钱不够用（100 种情况里最多 ${item.bestOkAtSpend} 种够用）。`,
        `this spending cannot be carried (the money lasts in at most ${item.bestOkAtSpend} of 100 futures). `,
      )
      : "";
    const text = !item.option
      ? `${strained}${t("不管怎么选都一样，要先解决的是开销", "No choice of plan changes that: spending is what needs fixing first")}`
      : identical
        ? t("建议不变", "same answer")
        : item.lowered
          ? `${strained}${t(`如果每个月只花 ${moneyRound(item.comparedAtSpendMonthly, 50)}，建议是：`, `Compared at ${moneyRound(item.comparedAtSpendMonthly, 50)} a month: `)}${strategyLabel(item.option)}`
          : strategyLabel(item.option);
    const mark = item.lowered || !item.option ? { cls: "strained", sign: "!" } : item.moveHolds ? { cls: "same", sign: "✓" } : { cls: "moved", sign: "△" };
    return `<li class="${mark.cls}"><span class="rp-stress-mark" aria-hidden="true">${mark.sign}</span><span><b>${label(item.id)}${t("：", ": ")}</b>${text}</span></li>`;
  }).join("");
  let summary: string;
  if (results.length < stress.total) {
    summary = `<div class="rp-stress-summary">${t(`正在试算另外 ${stress.total} 种情况… ${results.length} / ${stress.total}`, `Checking ${stress.total} cases… ${results.length} / ${stress.total}`)}</div>`;
  } else {
    // Three parts of the answer, each marked by how many cases leave it standing.
    const n = results.length;
    const ranked = results.filter((item) => item.option !== null);
    const grade = (count: number): { cls: string; word: string } => count === n
      ? { cls: "firm", word: t("很确定", "Firm") }
      : count >= n - 1 && n >= 3
        ? { cls: "mostly", word: t("大致确定", "Mostly firm") }
        : { cls: "open", word: t("还不确定", "Open") };
    const holds = results.filter((item) => item.moveHolds).length;
    const planHolds = ranked.filter((item) => item.samePlan).length;
    const ageHolds = ranked.filter((item) => item.sameAge).length;
    const count = (k: number) => (k === n ? t(`${n} 种情况下都是这样建议`, `holds in all ${n} cases`) : t(`${n} 种情况里，有 ${k} 种是这样建议`, `holds in ${k} of ${n} cases`));
    let moveText: string;
    if (base.oneOffTopup >= 1000) {
      const amounts = ranked.filter((item) => item.moveHolds).map((item) => (item.option as StrategyOption).oneOffTopup).concat(base.oneOffTopup);
      const low = Math.min(...amounts);
      const high = Math.max(...amounts);
      const range = high - low < 0.1 * base.oneOffTopup
        ? t(`数目也差不多（大约 ${money(base.oneOffTopup)}）`, `and the amount barely moves (about ${money(base.oneOffTopup)})`)
        : t(`数目在 ${money(low)} 到 ${money(high)} 之间`, `with the amount between ${money(low)} and ${money(high)}`);
      moveText = t(`<b>现在转钱进退休户头：</b>${count(holds)}，${range}。`, `<b>Moving money into the Retirement Account now:</b> ${count(holds)}, ${range}.`);
    } else {
      moveText = t(`<b>现在不用转钱：</b>${count(holds)}。`, `<b>Moving nothing in for now:</b> ${count(holds)}.`);
    }
    const planText = t(`<b>选${planNameLong(base.cpfPlan)}：</b>${count(planHolds)}。`, `<b>The ${planNameLong(base.cpfPlan)}:</b> ${count(planHolds)}.`);
    const ages = ranked.map((item) => (item.option as StrategyOption).payoutStartAge).concat(base.payoutStartAge);
    // For someone a year older the same wait means a start one year later in age.
    const sameWait = ranked.some((item) => (item.option as StrategyOption).payoutStartAge !== base.payoutStartAge)
      ? t(`（如果实际年龄大一岁，就是 ${base.payoutStartAge + 1} 岁）`, ` (${base.payoutStartAge + 1} if a year older)`)
      : "";
    const ageText = ageHolds === n
      ? t(`<b>${base.payoutStartAge} 岁开始领：</b>${count(ageHolds)}${sameWait}。`, `<b>Payouts from ${base.payoutStartAge}:</b> ${count(ageHolds)}${sameWait}.`)
      : t(
        `<b>几岁开始领：</b>不同情况下，从 ${Math.min(...ages)} 岁到 ${Math.max(...ages)} 岁都有。这一项现在不用决定，开始领之前半年才选，到时候再回来看看。`,
        `<b>The start age:</b> anywhere from ${Math.min(...ages)} to ${Math.max(...ages)} across the cases. It does not have to be settled now: it is chosen about six months before payouts start, so look again then.`,
      );
    const part = (g: { cls: string; word: string }, text: string) => `<li><span class="rp-stress-grade ${g.cls}">${g.word}</span><span>${text}</span></li>`;
    summary = `<ul class="rp-stress-parts">${part(grade(holds), moveText)}${part(grade(planHolds), planText)}${part(grade(ageHolds), ageText)}</ul>`;
  }
  const total = stress.total;
  const done = results.length >= total;
  const holdsCount = results.filter((item) => item.moveHolds).length;
  const tried = t("每个月多花一点、少花一点、存款少了两成、孩子不再给家用、实际年龄大一岁", "spending a bit more, spending a bit less, a fifth less in savings, the children no longer giving, being a year older");
  const stepName = base.oneOffTopup >= 1000 ? t("现在把钱转进去", "moving the money in now") : t("现在先不转钱", "not moving money for now");
  const plain = !done
    ? t(`正在试算另外 ${total} 种情况… ${results.length} / ${total}`, `Checking ${total} more cases… ${results.length} / ${total}`)
    : holdsCount === total
      ? t(
        `我们也试算了另外几种情况：${tried}。不管是哪一种，${stepName}都还是对的。`,
        `We also tried a few cases: ${tried}. In every one, ${stepName} is still the right step.`,
      )
      : t(
        `我们也试算了另外几种情况：${tried}。${total} 种里有 ${holdsCount} 种，${stepName}还是对的。`,
        `We also tried a few cases: ${tried}. In ${holdsCount} of ${total}, ${stepName} is still the right step.`,
      );
  // Said plainly here, not left inside the fold: a case she could not afford.
  const strainedCount = results.filter((item) => item.lowered || !item.option).length;
  const strainedNote = done && strainedCount > 0
    ? t(
      `不过其中 ${strainedCount} 种情况，照现在这样花，钱会不够，要省一点。可以点开下面看。`,
      ` In ${strainedCount} of them, though, today's spending could not be kept up and would have to come down. The cases are below.`,
    )
    : "";
  return `
    <div class="rp-block-h">${t("万一数字不太准，这个建议还对吗？", "Is the advice still right if the figures are a little off")}</div>
    <p class="rp-stress-plain">${plain}${strainedNote}</p>
    ${done ? `<details class="rp-verdict-more rp-stress-detail">
      <summary>${t(`看这 ${total} 种情况`, `See the ${total} cases`)}</summary>
      ${summary}
      ${rows ? `<ul class="rp-stress-list">${rows}</ul>` : ""}
    </details>` : ""}`;
}

function planNameLong(kind: string): string {
  return kind === "standard" ? t("标准计划", "Standard plan") : kind === "escalating" ? t("递增计划", "Escalating plan") : t("基本计划", "Basic plan");
}

function money(value: number): string {
  return currency.format(Math.round(value));
}

// Rounded for prose: nobody plans around $1,813 against $1,810.
function moneyRound(value: number, step = 10): string {
  return currency.format(Math.round(value / step) * step);
}

function sameStrategy(a: StrategyOption, b: StrategyOption): boolean {
  return a.cpfPlan === b.cpfPlan && a.payoutStartAge === b.payoutStartAge && Math.abs(a.oneOffTopup - b.oneOffTopup) < 1000;
}

function strategyLabel(option: StrategyOption): string {
  const topup = option.oneOffTopup > 0
    ? t(`，先转 ${money(option.oneOffTopup)}`, `, ${money(option.oneOffTopup)} moved in`)
    : t("，现在不转钱", ", nothing moved in now");
  return t(`${planNameLong(option.cpfPlan)}，${option.payoutStartAge} 岁开始领${topup}`, `${planNameLong(option.cpfPlan)} from ${option.payoutStartAge}${topup}`);
}

function renderVerdict(profile: ProfileData, plan: PlanData, alreadyReceiving = false): string {
  if (alreadyReceiving) {
    // Plan and start age are closed once payouts have begun, so there is nothing to rank.
    return `
      <section class="rp-verdict" id="rp-verdict" data-receiving="1">
        <div class="rp-now-kicker">${t("现在的情况", "Where things stand")}</div>
        <div class="rp-verdict-wait">${t(
          `你已经在领公积金终身入息了（每个月 ${money(profile.observedCpfPayout)}），计划和开始领的年龄都定了，不能改。现在还能决定的，只有要不要再转钱进退休户头。可以点开下面的「想自己试试看？」，在「转多少进退休户头」那里试一试。`,
          `You are already receiving CPF LIFE payouts (${money(profile.observedCpfPayout)} a month), so the plan and the start age are settled. What is still open is whether to top up the Retirement Account: open “Want to try other choices?” below and use “How much to lock into RA”.`,
        )}</div>
      </section>`;
  }
  const run = ensureDecisionRun(profile, plan);
  const analysis = run.search.result();
  if (!analysis) {
    return `
      <section class="rp-verdict rp-verdict-loading" id="rp-verdict" aria-live="polite">
        <div class="rp-now-kicker">${t("正在计算…", "Working it out…")}</div>
        <div class="rp-verdict-wait">${t("正在把一百来种做法逐一算一遍，通常十几秒就好。", "Working through about a hundred ways of doing this, one at a time. It usually takes under twenty seconds.")}</div>
        <div class="rp-progress" role="progressbar" aria-label="${t("计算进度", "Progress")}"><i id="rp-verdict-bar" style="width:${Math.round((run.search.done / Math.max(1, run.search.total)) * 100)}%"></i></div>
      </section>`;
  }

  const rec = analysis.recommended;
  const option = rec.option;
  const current = run.search.outcomeFor({ cpfPlan: plan.cpfPlan, payoutStartAge: plan.payoutStartAge, oneOffTopup: plan.oneOffTopup || 0 }, plan.topupSource);
  const applied = sameStrategy(option, current.option) && (option.oneOffTopup === 0 || plan.topupSource !== "cash");
  const twin = analysis.samePlanAlternatives.find((item) => item.option.cpfPlan !== "basic");
  const basic = analysis.samePlanAlternatives.find((item) => item.option.cpfPlan === "basic");
  const noTopup = analysis.noTopup;
  const otherAge = analysis.ranked
    .filter((item) => item.option.cpfPlan === option.cpfPlan && Math.abs(item.option.oneOffTopup - option.oneOffTopup) < 1000 && item.option.payoutStartAge !== option.payoutStartAge)
    .sort((a, b) => Math.abs(a.option.payoutStartAge - option.payoutStartAge) - Math.abs(b.option.payoutStartAge - option.payoutStartAge))[0];

  const safe = rec.safeSpendMonthly ?? 0;
  // When the spending entered cannot be sustained under any strategy, the counts in
  // this card are for a lower, sustainable level, and the card says so first.
  const lowered = analysis.comparedAtSpendMonthly < analysis.spendNowMonthly - 1;
  const comparedAt = moneyRound(analysis.comparedAtSpendMonthly, 50);
  if (lowered && !analysis.comparedLevelHolds) {
    // Savings too thin for any strategy to last: ranking them would be comparing
    // failures, so the card says that and stops.
    return `
      <section class="rp-verdict" id="rp-verdict">
        <div class="rp-now-kicker">${t("要先解决的问题", "What needs fixing first")}</div>
        <div class="rp-verdict-warning">${t(
          `以现在的存款，每个月花 ${moneyRound(analysis.spendNowMonthly, 50)} 的话，不管选哪一种计划，大多数情况下钱都不够用；就算每个月只花 ${comparedAt} 也一样。这不是选哪一种计划能解决的。请孩子先到这一页最下面的「给家人」，核对一下存款和开销的数字。`,
          `With these savings and ${moneyRound(analysis.spendNowMonthly, 50)} a month of spending, the money runs short in most futures whichever plan is chosen, and it still does at ${comparedAt} a month. The choice of CPF LIFE plan cannot change that. Ask your child to check the savings and spending under “For family” at the bottom of this page first.`,
        )}</div>
        <div class="rp-verdict-wait">${t(
          `供参考：到 90 岁时每月入息最高的做法是「${strategyLabel(option)}」，第一个月领 ${moneyRound(rec.firstPayout)}。`,
          `For reference, the strategy that pays the most at 90 is: ${strategyLabel(option)}, starting at ${moneyRound(rec.firstPayout)} a month.`,
        )}</div>
      </section>`;
  }
  const loweredNote = !lowered
    ? ""
    : `<div class="rp-verdict-warning">${t(
      `每个月花 ${moneyRound(analysis.spendNowMonthly, 50)} 的话，不管怎么选，100 种情况里最多只有 ${analysis.bestOkAtEnteredSpend} 种钱够用。所以下面改用每个月花 <b>${comparedAt}</b> 来算，这是存款负担得起的开销。`,
      `At ${moneyRound(analysis.spendNowMonthly, 50)} a month, the money lasts in at most ${analysis.bestOkAtEnteredSpend} of 100 futures whatever is chosen. So the strategies below are compared at <b>${comparedAt}</b> a month, a level the savings can carry.`,
    )}</div>`;
  const reasons: string[] = [];
  const fromOa = rec.oaUsed >= 1000;
  const fromCash = rec.cashUsed >= 1000;
  if (option.oneOffTopup > 0) {
    const moved = fromOa && fromCash
      ? t(
        `把普通户头（OA，年利率 2.5%）的 <b>${moneyRound(rec.oaUsed, 1000)}</b> 转进退休户头（RA，年利率 4%），再从银行转 <b>${moneyRound(rec.cashUsed, 1000)}</b> 进去`,
        `Move <b>${moneyRound(rec.oaUsed, 1000)}</b> from the Ordinary Account (OA, 2.5% a year) into the Retirement Account (RA, 4% a year), plus <b>${moneyRound(rec.cashUsed, 1000)}</b> from the bank`,
      )
      : fromOa
        ? t(
          `把普通户头（OA，年利率 2.5%）的 <b>${moneyRound(rec.oaUsed, 1000)}</b> 转进退休户头（RA，年利率 4%）`,
          `Move <b>${moneyRound(rec.oaUsed, 1000)}</b> from the Ordinary Account (OA, 2.5% a year) into the Retirement Account (RA, 4% a year)`,
        )
        : t(
          `从银行拿 <b>${moneyRound(rec.cashUsed, 1000)}</b> 转进退休户头（RA，年利率 4%）`,
          `Pay <b>${moneyRound(rec.cashUsed, 1000)}</b> from the bank into the Retirement Account (RA, 4% a year)`,
        );
    const futuresChange = rec.okOf100 > noTopup.okOf100
      ? t(
        `钱够用的情况从 ${noTopup.okOf100} 种增加到 <b>${rec.okOf100}</b> 种`,
        `and the money lasts in <b>${rec.okOf100}</b> futures instead of ${noTopup.okOf100}`,
      )
      : t(
        `钱够用的情况差不多（${rec.okOf100} 种，不转是 ${noTopup.okOf100} 种），多出来的是每个月的入息`,
        `and the money lasts in about as many futures (${rec.okOf100}, against ${noTopup.okOf100} without it): what it buys is the higher payout`,
      );
    reasons.push(`<div class="rp-verdict-reason"><div class="rp-verdict-reason-h">${t("为什么要转钱进去", "Why move money in")}</div>${t(
      `${moved}。每月入息从 ${moneyRound(noTopup.firstPayout)} 增加到 <b>${moneyRound(rec.firstPayout)}</b>，可以领一辈子；${futuresChange}。钱转进去就不能再拿出来，不过万一人不在了，本金还没领完的部分会留给家人。`,
      `${moved}. The monthly payout goes from ${moneyRound(noTopup.firstPayout)} to <b>${moneyRound(rec.firstPayout)}</b>, for life, ${futuresChange}. Money moved in cannot come back out, but if you die early, the part not yet paid out goes to your family.`,
    )}</div>`);
  } else {
    const alt = analysis.bestWithTopup;
    const whether = !alt
      ? t(
        "退休户头已经到顶了，或者手上没有多余的钱可以转，所以这一项不用决定。",
        "There is no room left in the Retirement Account, or no spare money to move, so there is nothing to decide here.",
      )
      : alt.okOf100 < rec.okOf100
        ? t(
          `不用。试过的做法里，最好的是转 ${money(alt.option.oneOffTopup)}，但钱够用的情况只有 ${alt.okOf100} 种，比不转的 ${rec.okOf100} 种还少。以你的情况，钱留在手上比换成更高的入息更有用。`,
          `No need. The best top-up tried (${money(alt.option.oneOffTopup)}) leaves the money lasting in ${alt.okOf100} futures, against ${rec.okOf100} without one. In your case money in hand does more good than a higher payout.`,
        )
        : t(
          `不用。转钱进退休户头，并没有让钱够用的情况变多（最多 ${alt.okOf100} 种，不转是 ${rec.okOf100} 种），钱留在手上更灵活。`,
          `No need. Moving money into the Retirement Account does not make it last in more futures (${alt.okOf100} at best, against ${rec.okOf100} without), and money in hand is more flexible.`,
        );
    reasons.push(`<div class="rp-verdict-reason"><div class="rp-verdict-reason-h">${t("要不要转钱进去", "Whether to move money in")}</div>${whether}</div>`);
  }
  if (twin) {
    const breach = rec.medianBreachAge;
    const longLife = rec.longLifeRedOf100;
    const redOf100 = 100 - rec.okOf100;
    const whyLate = breach && redOf100 > 0
      ? t(
        `钱不够用的 ${redOf100} 种情况里，有 ${longLife} 种是因为活得久，通常要到 ${breach} 岁左右，存款才剩下不多。到那时候，每个月靠的就是这笔入息。`,
        `Of the ${redOf100} futures where money runs short, ${longLife} are long lives, and it usually tightens around ${breach}. By then the payout is what you live on.`,
      )
      : "";
    const gap = rec.okOf100 - twin.okOf100;
    const bestOk = Math.max(...analysis.ranked.map((item) => item.okOf100));
    if (option.cpfPlan === "escalating") {
      const safety = Math.abs(gap) <= 3
        ? t(
          `两种计划一样稳（钱够用的情况：递增计划 ${rec.okOf100} 种，标准计划 ${twin.okOf100} 种），差别在年纪大了以后`,
          `The two are equally safe (${rec.okOf100} against ${twin.okOf100} futures). The difference comes late`,
        )
        : gap > 0
          ? t(
            `以你的情况，它也比较稳（钱够用的情况：递增计划 ${rec.okOf100} 种，标准计划 ${twin.okOf100} 种），年纪大了以后差别更明显`,
            `Here it is also the safer of the two (${rec.okOf100} against ${twin.okOf100} futures), and the gap widens late`,
          )
          : t(
            `标准计划钱够用的情况多一些（标准计划 ${twin.okOf100} 种，递增计划 ${rec.okOf100} 种），但年纪大了以后，递增计划领得比较多`,
            `The Standard plan lasts in more futures (${twin.okOf100} against ${rec.okOf100}), but the Escalating plan pays more late in life`,
          );
      reasons.push(`<div class="rp-verdict-reason"><div class="rp-verdict-reason-h">${t("为什么选递增计划", "Why the Escalating plan")}</div>${t(
        `递增计划一开始领得比标准计划少（${moneyRound(rec.firstPayout)}，标准计划是 ${moneyRound(twin.firstPayout)}），但每年增加 2%，跟得上物价。${safety}：到了 90 岁，递增计划每个月领的钱相当于今天的 <b>${moneyRound(rec.payoutAt90Today)}</b>，标准计划只有 ${moneyRound(twin.payoutAt90Today)}。${whyLate}`,
        `It starts lower than the Standard plan (${moneyRound(rec.firstPayout)} against ${moneyRound(twin.firstPayout)}) but rises 2% a year, which keeps pace with prices. ${safety}: at 90 the Escalating payout is worth <b>${moneyRound(rec.payoutAt90Today)}</b> of today's money, the Standard one ${moneyRound(twin.payoutAt90Today)}. ${whyLate}`,
      )}</div>`);
    } else {
      const safety = gap > 3
        ? t(
          `以你的情况，它比较稳：钱够用的情况有 ${rec.okOf100} 种，递增计划是 ${twin.okOf100} 种`,
          `In your case it is the safer of the two: the money lasts in ${rec.okOf100} futures against ${twin.okOf100}`,
        )
        : t(
          `以你的情况，递增计划刚好没排进最稳的那一组（钱够用的情况是 ${twin.okOf100} 种，最好的做法是 ${bestOk} 种），标准计划是 ${rec.okOf100} 种`,
          `In your case the Escalating plan falls just outside the safest group (${twin.okOf100} futures, where the best strategy reaches ${bestOk}), and the Standard plan lasts in ${rec.okOf100}`,
        );
      reasons.push(`<div class="rp-verdict-reason"><div class="rp-verdict-reason-h">${t("为什么选标准计划", "Why the Standard plan")}</div>${t(
        `标准计划每个月固定领 <b>${moneyRound(rec.firstPayout)}</b>，一开始比递增计划多 ${moneyRound(rec.firstPayout - twin.firstPayout)}。${safety}。缺点是入息不会跟着物价增加，到了 90 岁只相当于今天的 ${moneyRound(rec.payoutAt90Today)}（递增计划是 ${moneyRound(twin.payoutAt90Today)}）。`,
        `It pays a level <b>${moneyRound(rec.firstPayout)}</b> a month, ${moneyRound(rec.firstPayout - twin.firstPayout)} more than the Escalating plan at the start. ${safety}. The cost is that it does not rise with prices: at 90 it is worth ${moneyRound(rec.payoutAt90Today)} of today's money (Escalating: ${moneyRound(twin.payoutAt90Today)}).`,
      )}</div>`);
    }
  }
  if (otherAge) {
    const later = otherAge.option.payoutStartAge > option.payoutStartAge;
    const inHand = rec.liquidAtStart >= 1000
      ? { zh: `，到开始领的时候手上还有大约 ${moneyRound(rec.liquidAtStart, 1000)}`, en: `, with about ${moneyRound(rec.liquidAtStart, 1000)} still in hand when payouts begin` }
      : { zh: "", en: "" };
    reasons.push(`<div class="rp-verdict-reason"><div class="rp-verdict-reason-h">${t("为什么是这个年龄", "Why this age")}</div>${later
      ? t(
        `延后到 ${otherAge.option.payoutStartAge} 岁才领，每个月可以多领 ${moneyRound(otherAge.firstPayout - rec.firstPayout)}，可是还没开始领之前，得先花自己的存款，钱够用的情况是 ${otherAge.okOf100} 种，并不比 ${rec.okOf100} 种多。这一项现在不用决定：到 65 岁才选，之后每年还可以看身体和存款的情况再决定。`,
        `Waiting until ${otherAge.option.payoutStartAge} adds ${moneyRound(otherAge.firstPayout - rec.firstPayout)} a month, but you live on your own savings in between, and the money lasts in ${otherAge.okOf100} futures, no more than the ${rec.okOf100} here. This one need not be settled now: it is chosen at 65 and can be looked at again each year.`,
      )
      : t(
        `比起 ${otherAge.option.payoutStartAge} 岁开始领，每个月多领 ${moneyRound(rec.firstPayout - otherAge.firstPayout)}，钱够用的情况是 ${rec.okOf100} 种（${otherAge.option.payoutStartAge} 岁开始是 ${otherAge.okOf100} 种）。还没开始领之前，先花自己的存款${inHand.zh}。到 65 岁时，可以看身体和存款的情况再决定。`,
        `Against starting at ${otherAge.option.payoutStartAge}, it pays ${moneyRound(rec.firstPayout - otherAge.firstPayout)} more a month and the money lasts in ${rec.okOf100} futures (${otherAge.okOf100} from ${otherAge.option.payoutStartAge}). You live on your own savings while waiting${inHand.en}. You can decide again at 65, by health and savings.`,
      )}</div>`);
  }
  const shorter = analysis.longevity.find((item) => item.scenario === "shorter");
  const longer = analysis.longevity.find((item) => item.scenario === "longer");
  const changes: string[] = [];
  if (shorter && longer) {
    const twinName = planNameLong(shorter.twin.cpfPlan);
    const recName = planNameLong(option.cpfPlan);
    changes.push(t(
      `<b>如果身体没有想象中好：</b>钱够用的情况，${recName}有 ${shorter.recommendedOkOf100} 种，${twinName}有 ${shorter.twinOkOf100} 种。<b>如果活得比想象中久：</b>${recName}有 ${longer.recommendedOkOf100} 种，${twinName}有 ${longer.twinOkOf100} 种。`,
      `<b>Poorer health than expected:</b> ${recName} lasts in ${shorter.recommendedOkOf100} futures, ${twinName} in ${shorter.twinOkOf100}. <b>A longer life than expected:</b> ${recName} ${longer.recommendedOkOf100}, ${twinName} ${longer.twinOkOf100}.`,
    ));
  }
  if (basic) {
    const more = basic.estateAt75 - rec.estateAt75;
    const farBehind = basic.okOf100 < rec.okOf100 - 3;
    const late = t(
      `它的入息不会跟着物价增加，85 岁以后还会减少一些：到 90 岁只相当于今天的 ${moneyRound(basic.payoutAt90Today)}（建议的做法是 ${moneyRound(rec.payoutAt90Today)}）`,
      `Its payout does not rise with prices and eases down after 85: at 90 it is worth ${moneyRound(basic.payoutAt90Today)} of today's money, against ${moneyRound(rec.payoutAt90Today)} here`,
    );
    if (more > 0) {
      changes.push(farBehind
        ? t(
          `<b>如果想多留一些给孩子：</b>选基本计划，到 75 岁时可以多留大约 ${moneyRound(more, 1000)}，但钱够用的情况只有 ${basic.okOf100} 种。`,
          `<b>Leaving more to the children:</b> the Basic plan leaves about ${moneyRound(more, 1000)} more at 75, but the money lasts in only ${basic.okOf100} futures.`,
        )
        : t(
          `<b>如果想多留一些给孩子：</b>选基本计划，到 75 岁时可以多留大约 ${moneyRound(more, 1000)}，钱够用的情况是 ${basic.okOf100} 种（建议的做法是 ${rec.okOf100} 种）。${late}。`,
          `<b>Leaving more to the children:</b> the Basic plan leaves about ${moneyRound(more, 1000)} more at 75, and the money lasts in ${basic.okOf100} futures (${rec.okOf100} here). ${late}.`,
        ));
    } else {
      changes.push(farBehind
        ? t(
          `<b>基本计划：</b>钱够用的情况只有 ${basic.okOf100} 种，留给家人的也没有比较多。`,
          `<b>Basic plan:</b> the money lasts in only ${basic.okOf100} futures and leaves no more to the family.`,
        )
        : t(
          `<b>基本计划：</b>钱够用的情况是 ${basic.okOf100} 种（建议的做法是 ${rec.okOf100} 种），留给家人的也没有比较多。${late}。`,
          `<b>Basic plan:</b> the money lasts in ${basic.okOf100} futures (${rec.okOf100} here) and leaves no more to the family. ${late}.`,
        ));
    }
  }
  changes.push(t(
    `<b>如果什么都不选：</b>到 70 岁，公积金局会自动让你加入标准计划，每个月领 ${moneyRound(analysis.doNothing.firstPayout)}，钱够用的情况是 ${analysis.doNothing.okOf100} 种。`,
    `<b>Choosing nothing:</b> CPF puts you on the Standard plan at 70, paying ${moneyRound(analysis.doNothing.firstPayout)} a month, and the money lasts in ${analysis.doNothing.okOf100} futures.`,
  ));

  const tableRows: Array<{ outcome: StrategyOutcome; tag: string }> = [];
  analysis.ranked.slice(0, Math.min(analysis.equallySafe, 5)).forEach((outcome, index) => tableRows.push({ outcome, tag: index === 0 ? t("建议", "Recommended") : t("一样稳", "As safe") }));
  if (!tableRows.some((row) => sameStrategy(row.outcome.option, current.option))) tableRows.push({ outcome: current, tag: t("现在的做法", "Today's settings") });
  if (!tableRows.some((row) => sameStrategy(row.outcome.option, analysis.doNothing.option))) tableRows.push({ outcome: analysis.doNothing, tag: t("什么都不选", "Choosing nothing") });
  const table = `
    <table class="rp-verdict-table">
      <thead><tr>
        <th>${t("做法", "Strategy")}</th>
        <th>${t("钱够用（100 种里）", "Futures that last")}</th>
        <th>${t("第一个月领", "First payout")}</th>
        <th>${t("90 岁时（相当于今天的）", "At 90, today's money")}</th>
        <th>${t("开始领时手上的存款", "Savings when payouts start")}</th>
      </tr></thead>
      <tbody>${tableRows.map(({ outcome, tag }) => `
        <tr>
          <td><span class="rp-verdict-tag">${tag}</span> ${strategyLabel(outcome.option)}</td>
          <td>${outcome.okOf100} / 100</td>
          <td>${moneyRound(outcome.firstPayout)}</td>
          <td>${moneyRound(outcome.payoutAt90Today)}</td>
          <td>${moneyRound(outcome.liquidAtStart, 1000)}</td>
        </tr>`).join("")}</tbody>
    </table>`;

  const calibrated = profile.observedCpfPayout > 0;
  const basis = !calibrated
    ? t(
      "入息是根据公积金局公布的标准计划（男性）数字估算的，女性和其他计划的数字是推算出来的。在「资料和设定」填上公积金 app 显示的预计入息，会更准确。",
      "Payouts are estimated from the CPF Board's published Standard plan table for men; figures for women and the other plans are estimates. Enter the payout shown in your CPF app under Profile & settings to sharpen them.",
    )
    : analysis.calibrationClamped
      ? t(
        `你填的公积金预计入息（${money(profile.observedCpfPayout)}，${planNameLong(profile.observedCpfPlan)}）和按户头存款算出来的相差超过 25%，所以这里只调整了 25%。请核对一下，这个数字是不是公积金 app 里「65 岁起每月入息」那一项。`,
        `The CPF estimate you entered (${money(profile.observedCpfPayout)}, ${planNameLong(profile.observedCpfPlan)}) is more than 25% away from what your balances would buy, so payouts were adjusted by 25% only. Check that it is the “monthly payout from 65” figure in the CPF app.`,
      )
      : t(
        `入息已经按公积金 app 显示的 ${money(profile.observedCpfPayout)}（${planNameLong(profile.observedCpfPlan)}）调整过。`,
        `Payouts are scaled to the ${money(profile.observedCpfPayout)} (${planNameLong(profile.observedCpfPlan)}) shown in your CPF app.`,
      );
  const ongoingParts: string[] = [];
  if (analysis.ongoing.ownAnnual > 0) ongoingParts.push(t(`你自己每年填补 ${money(analysis.ongoing.ownAnnual)}`, `your own top-up of ${money(analysis.ongoing.ownAnnual)} a year`));
  if (analysis.ongoing.familyAnnual > 0) ongoingParts.push(t(`家人每年填补 ${money(analysis.ongoing.familyAnnual)}`, `the family's top-ups of ${money(analysis.ongoing.familyAnnual)} a year`));
  if (analysis.ongoing.supportMonthly > 0) ongoingParts.push(t(`家人每个月给 ${money(analysis.ongoing.supportMonthly)} 家用`, `family support of ${money(analysis.ongoing.supportMonthly)} a month`));
  const ongoingNote = ongoingParts.length
    ? t(
      `每一种做法（包括「现在不转钱」和「什么都不选」）都已经把这些算进去了：${ongoingParts.join("、")}。`,
      `Every strategy here, including “nothing moved in now” and “choosing nothing”, also counts ${ongoingParts.length > 1 ? `${ongoingParts.slice(0, -1).join(", ")} and ${ongoingParts[ongoingParts.length - 1]}` : ongoingParts[0]}.`,
    )
    : "";

  // ---- The letter: what to do now, what it gains, what comes later, will it last ----
  const moves = option.oneOffTopup > 0;
  const startWord = t(`${option.payoutStartAge} 岁起`, `from ${option.payoutStartAge}`);
  const bankLeft = Math.max(0, profile.bankCash - rec.cashUsed);
  const parts: string[] = [];
  if (fromOa) parts.push(`<li><span class="rp-now-amount">${moneyRound(rec.oaUsed, 1000)}</span><span>${t("从公积金普通户头转过去", "moved across from the CPF Ordinary Account")}</span></li>`);
  if (fromCash) parts.push(`<li><span class="rp-now-amount">${moneyRound(rec.cashUsed, 1000)}</span><span>${t("从银行户头转进去", "paid in from the bank")}</span></li>`);
  const howSteps: string[] = [
    t("打开手机里的公积金 app（CPF Mobile），用 Singpass 登入。", "Open the CPF Mobile app and log in with Singpass."),
    t("按 Services，再按「SA/RA Top-Up」。", "Tap Services, then “SA/RA Top-Up”."),
  ];
  if (fromOa) howSteps.push(t(
    `普通户头的那一笔：选 CPF Transfer（公积金转账），转给自己，填 ${moneyRound(rec.oaUsed, 1000)}。`,
    `For the Ordinary Account money: choose CPF Transfer, to yourself, and enter ${moneyRound(rec.oaUsed, 1000)}.`,
  ));
  if (fromCash) howSteps.push(t(
    `银行的那一笔：选 Cash Top-Up（现金填补），填 ${moneyRound(rec.cashUsed, 1000)}，用 PayNow QR 转钱。银行 app 的 PayNow 每日限额通常不够，要先调高，或者分几天转。`,
    `For the bank money: choose Cash Top-Up, enter ${moneyRound(rec.cashUsed, 1000)} and pay by PayNow QR. The bank app's daily PayNow limit is usually too low for this: raise it first, or pay in over several days.`,
  ));
  const nowBlock = moves
    ? `
      <div class="rp-now">
        <div class="rp-now-kicker">${t("现在只要做一件事", "The one thing to do now")}</div>
        <h2 class="rp-now-headline">${t(
          `把 <b>${money(option.oneOffTopup)}</b> 转进公积金退休户头`,
          `Move <b>${money(option.oneOffTopup)}</b> into the CPF Retirement Account`,
        )}</h2>
        <ul class="rp-now-parts">${parts.join("")}</ul>
        ${fromCash ? `<p class="rp-now-left">${t(
          `转了以后，银行里还有大约 <b>${moneyRound(bankLeft, 1000)}</b>，要用随时可以拿。`,
          `Afterwards about <b>${moneyRound(bankLeft, 1000)}</b> is still in the bank, free to use at any time.`,
        )}</p>` : ""}
        <p class="rp-now-caution"><b>${t("要先知道：", "Know this first:")}</b>${t(
          "钱转进去以后就不能再拿出来，只能每个月领。万一人不在了，还没领完的钱会留给家人。",
          " money moved in cannot be taken out again. It comes back as a monthly payout. If you die early, whatever has not been paid out goes to your family.",
        )}</p>
        <details class="rp-verdict-more rp-how">
          <summary>${t("怎么做（请孩子陪你一起办）", "How to do it (do it together with your child)")}</summary>
          <ol class="rp-verdict-list">${howSteps.map((item) => `<li>${item}</li>`).join("")}</ol>
          <div class="rp-verdict-note">${t("app 里的字眼可能有点不一样。", "The wording in the app may differ a little.")}</div>
        </details>
      </div>`
    : `
      <div class="rp-now">
        <div class="rp-now-kicker">${t("现在要做的事", "What to do now")}</div>
        <h2 class="rp-now-headline">${t("现在不用转钱，什么都不必做", "Nothing to move now: there is nothing to do yet")}</h2>
        <p class="rp-now-left">${reasons[0] ? reasons[0].replace(/<div class="rp-verdict-reason-h">.*?<\/div>/, "").replace(/^<div class="rp-verdict-reason">|<\/div>$/g, "") : ""}</p>
      </div>`;

  const most = Math.max(rec.firstPayout, noTopup.firstPayout, 1);
  const gainBlock = moves
    ? `
      <div class="rp-block">
        <div class="rp-block-h">${t(`这样做，${startWord}每个月可以领多少`, `What it pays each month ${startWord}`)}</div>
        <div class="rp-bars">
          <div class="rp-bar-row"><span class="rp-bar-label">${t("不转", "Without it")}</span><span class="rp-bar"><i style="width:${Math.round((noTopup.firstPayout / most) * 100)}%"></i></span><span class="rp-bar-value">${moneyRound(noTopup.firstPayout)}</span></div>
          <div class="rp-bar-row on"><span class="rp-bar-label">${t("转了", "With it")}</span><span class="rp-bar"><i style="width:${Math.round((rec.firstPayout / most) * 100)}%"></i></span><span class="rp-bar-value">${moneyRound(rec.firstPayout)}</span></div>
        </div>
        <p>${t(
          `每个月多领 <b>${moneyRound(rec.firstPayout - noTopup.firstPayout)}</b>，活多久就领多久${option.cpfPlan === "escalating" ? "，以后每年还会增加 2%" : ""}。`,
          `That is <b>${moneyRound(rec.firstPayout - noTopup.firstPayout)}</b> more every month, for as long as you live${option.cpfPlan === "escalating" ? ", rising 2% each year after that" : ""}.`,
        )}</p>
      </div>`
    : `
      <div class="rp-block">
        <div class="rp-block-h">${t(`${startWord}每个月可以领多少`, `What it pays each month ${startWord}`)}</div>
        <p>${t(`大约 <b>${moneyRound(rec.firstPayout)}</b>，活多久就领多久。`, `About <b>${moneyRound(rec.firstPayout)}</b>, for as long as you live.`)}</p>
      </div>`;

  // When CPF writes: about six months before the start age.
  const born = new Date(profile.birthDate);
  // CPF writes about six months before 65, whatever start age is chosen in the end.
  const letter = new Date(born.getFullYear() + 65, born.getMonth() - 6, 1);
  const letterSoon = Number.isNaN(letter.getTime()) || letter.getTime() < Date.now();
  const letterWhen = letterSoon
    ? t("很快", "Soon")
    : t(`${letter.getFullYear()} 年 ${letter.getMonth() + 1} 月左右`, `Around ${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][letter.getMonth()]} ${letter.getFullYear()}`);
  const planEnglish = option.cpfPlan === "escalating" ? "Escalating Plan" : option.cpfPlan === "standard" ? "Standard Plan" : "Basic Plan";
  const laterBlock = `
      <div class="rp-block">
        <div class="rp-block-h">${t("这些以后才决定，现在不用管", "To decide later, not now")}</div>
        <ul class="rp-timeline">
          <li><b>${letterWhen}</b><span>${t(
            `公积金局会寄信来，问你要几岁开始领、选哪一种计划。以现在的数字来看，建议 ${option.payoutStartAge} 岁开始领，选「${planNameLong(option.cpfPlan)}」（${planEnglish}）。到时候先回来看看这一页，再决定。`,
            `CPF will write to ask when you want payouts to start and on which plan. On today's figures, start at ${option.payoutStartAge} on the ${planNameLong(option.cpfPlan)}. Come back to this page before deciding.`,
          )}</span></li>
          <li><b>${t("每年一次", "Once a year")}</b><span>${t("请孩子帮忙更新数字，再回来看看这一页。", "Ask your child to update the figures, and read this page again.")}</span></li>
        </ul>
      </div>`;

  const shortOf100 = 100 - rec.okOf100;
  const dots = Array.from({ length: 100 }, (_, index) => `<i class="${index < rec.okOf100 ? "" : "tight"}"></i>`).join("");
  const spendWord = moneyRound(analysis.comparedAtSpendMonthly, 50);
  const whenShort = shortOf100 === 0
    ? ""
    : rec.medianBreachAge && rec.longLifeRedOf100 * 2 >= shortOf100
      ? t(
        `另外 ${shortOf100} 种，多半是因为很长寿，大约 ${rec.medianBreachAge} 岁以后存款会剩下不多。到那时候，公积金每个月还是照样发，大约相当于今天的 ${moneyRound(rec.payoutAt90Today)}。`,
        `In the other ${shortOf100}, mostly because of a long life, savings run low after about ${rec.medianBreachAge}. Even then CPF keeps paying every month: about ${moneyRound(rec.payoutAt90Today)} at today's prices.`,
      )
      : t(
        `另外 ${shortOf100} 种，到了${rec.medianBreachAge ? `大约 ${rec.medianBreachAge} 岁` : "晚年"}，存款会剩下不多。到那时候，公积金每个月还是照样发，大约相当于今天的 ${moneyRound(rec.payoutAt90Today)}。`,
        `In the other ${shortOf100}, savings run low${rec.medianBreachAge ? ` at about ${rec.medianBreachAge}` : " late in life"}. Even then CPF keeps paying every month: about ${moneyRound(rec.payoutAt90Today)} at today's prices.`,
      );
  const safer = safe > 0 && safe < analysis.comparedAtSpendMonthly - 25
    ? `<p class="rp-tip">${t(
      `<b>想更稳一点的话：</b>每个月花 ${moneyRound(safe, 50)}（现在是 ${spendWord}），钱够用的情况就有 90 种。`,
      `<b>To be safer:</b> spend ${moneyRound(safe, 50)} a month instead of ${spendWord}, and the money lasts in 90 of the 100.`,
    )}</p>`
    : "";
  const enoughBlock = `
      <div class="rp-block">
        <div class="rp-block-h">${t("钱够不够用到老", "Will the money last")}</div>
        ${loweredNote}
        <div class="rp-dots" role="img" aria-label="${t(`100 种情况里，${rec.okOf100} 种钱够用`, `The money lasts in ${rec.okOf100} of 100 futures`)}">${dots}</div>
        <div class="rp-dots-legend"><span><i></i>${t(`钱一直够用：${rec.okOf100} 种情况`, `Lasts: ${rec.okOf100}`)}</span>${shortOf100 > 0 ? `<span><i class="tight"></i>${t(`晚年存款剩下不多：${shortOf100} 种情况`, `Savings run low late: ${shortOf100}`)}</span>` : ""}</div>
        <p>${t(
          `我们算了 100 种可能的情况：活多久、物价涨多少、看病花多少，每一种都不一样。每个月花 ${spendWord} 的话，其中 <b>${rec.okOf100} 种</b>钱一直够用${applied || !moves ? "" : `（不转的话是 ${current.okOf100} 种）`}。`,
          `We worked through 100 possible futures: how long you live, how fast prices rise and what health care costs differ in each. Spending ${spendWord} a month, the money lasts all the way in <b>${rec.okOf100}</b> of them${applied || !moves ? "" : ` (${current.okOf100} without the move)`}.`,
        )}</p>
        ${whenShort ? `<p>${whenShort}</p>` : ""}
        ${safer}
      </div>`;

  const figures: Array<[string, string]> = [
    [t("出生", "Born"), monthInWords(profile.birthDate.slice(0, 7)) + t(`（现在 ${analysis.currentAge} 岁）`, ` (${analysis.currentAge} now)`)],
    [t("银行存款", "Bank savings"), money(profile.bankCash)],
    [t("投资（股票、基金）", "Investments"), money(profile.marketAssets)],
    [t("公积金普通户头", "CPF Ordinary Account"), money(profile.oa)],
    [t("公积金退休户头", "CPF Retirement Account"), money(profile.ra)],
    [t("公积金保健储蓄户头", "CPF MediSave"), money(profile.ma)],
    [t("用公积金做的投资", "Investments bought with CPF"), money(profile.cpfInvestments)],
    [t("每个月开销", "Spending each month"), moneyRound(analysis.spendNowMonthly, 50)],
  ];
  if (analysis.ongoing.familyAnnual > 0) figures.push([t("孩子每年帮忙填补公积金", "Children's CPF top-up each year"), money(analysis.ongoing.familyAnnual)]);
  if (analysis.ongoing.supportMonthly > 0) figures.push([t("孩子每个月给的家用", "From the children each month"), money(analysis.ongoing.supportMonthly)]);
  if (profile.observedCpfPayout > 0) figures.push([t("公积金局估计的每月入息", "CPF's own estimate of the monthly payout"), money(profile.observedCpfPayout)]);
  const glossary: Array<[string, string]> = [
    [t("普通户头（Ordinary Account，OA）", "Ordinary Account (OA)"), t("公积金里可以用来买屋子的户头，年利率 2.5%。", "The CPF account that can be used for housing. It earns 2.5% a year.")],
    [t("退休户头（Retirement Account，RA）", "Retirement Account (RA)"), t("55 岁时开的户头，年利率 4%。到了开始领的年龄，每个月的钱就是从这里发的。", "The account opened at 55. It earns 4% a year, and the monthly payouts come from it.")],
    [t("公积金终身入息（CPF LIFE）", "CPF LIFE"), t("到了开始领的年龄，公积金局每个月发钱给你，活多久就发多久。", "From the start age CPF pays you every month, for as long as you live.")],
    [t("递增计划（Escalating Plan）", "Escalating Plan"), t("一开始领得少一点，以后每年增加 2%，跟得上物价。", "Starts a little lower, then rises 2% every year, which keeps up with prices.")],
    [t("标准计划（Standard Plan）", "Standard Plan"), t("每个月领的钱都一样，不会增加。", "Pays the same amount every month. It does not rise.")],
  ];
  const applyControl = applied
    ? `<span class="rp-verdict-applied">${t("下面「想自己试试看？」的图，已经是照建议的做法画的", "The try-it picture below already uses the advice")}</span>`
    : `<button type="button" class="rp-btn soft" id="rp-verdict-apply">${t("用建议的做法", "Use the advice")}</button>`;

  return `
    <section class="rp-verdict rp-letter" id="rp-verdict" data-apply="${escapeAttr(applyControl)}">
      ${nowBlock}
      ${gainBlock}
      ${laterBlock}
      ${enoughBlock}
      <div class="rp-verdict-stress" id="rp-verdict-stress">${run.stress ? renderStress(analysis, run.stress) : ""}</div>
      <details class="rp-verdict-more">
        <summary>${t("为什么这样建议", "Why this advice")}</summary>
        <div class="rp-verdict-reasons">${reasons.join("")}</div>
      </details>
      <details class="rp-verdict-more">
        <summary>${t("这些名词是什么意思", "What the words mean")}</summary>
        <dl class="rp-glossary">${glossary.map(([term, meaning]) => `<dt>${term}</dt><dd>${meaning}</dd>`).join("")}</dl>
      </details>
      <details class="rp-verdict-more" id="rp-figures-fold">
        <summary>${t("这一页用了哪些数字", "The figures this page used")}</summary>
        <dl class="rp-figures">${figures.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join("")}</dl>
        <div class="rp-verdict-note">${t("数字不对，或者已经不一样了？请孩子到这一页最下面的「给家人」里改，建议会重新算过。", "Wrong, or out of date? Ask your child to change them under “For family” at the bottom of this page. The advice is worked out again.")}</div>
      </details>
      <details class="rp-verdict-more">
        <summary>${t("详细比较（给家人看）", "Detailed comparison (for family)")}</summary>
        <ul class="rp-verdict-list">${changes.map((item) => `<li>${item}</li>`).join("")}</ul>
        <div class="rp-verdict-tablewrap">${table}</div>
        <div class="rp-verdict-note">${t(
          `我们一共比较了 ${analysis.ranked.length} 种做法。「一样稳」是指钱够用的情况相差不超过 3 种，差不多一样好。一样稳的做法当中，选的是 90 岁时每月入息最高的那一种。`,
          `${analysis.ranked.length} strategies were compared. “As safe” means within 3 futures of the best, which the simulation cannot tell apart. Among those, the one with the highest payout at 90 is chosen.`,
        )}</div>
        <div class="rp-verdict-note">${ongoingNote} ${basis} ${t(
          `假设物价每年上涨 ${Math.round(SPENDING_INFLATION * 100)}%，银行存款年利率 ${Math.round(CASH_YIELD * 100)}%。`,
          `Assumes prices rise ${Math.round(SPENDING_INFLATION * 100)}% a year and bank savings earn ${Math.round(CASH_YIELD * 100)}%.`,
        )}</div>
      </details>
      <div class="rp-verdict-note">${t("这是根据上面的数字估算的，不是公积金局给的数字。", "This is an estimate from the figures above, not a quotation from the CPF Board.")}</div>
    </section>`;
}

function bindVerdict(): void {
  const slot = app.querySelector<HTMLElement>("#rp-apply-slot");
  const letter = app.querySelector<HTMLElement>("#rp-verdict");
  if (slot) slot.innerHTML = letter?.dataset.apply ?? "";
  const button = app.querySelector<HTMLButtonElement>("#rp-verdict-apply");
  if (!button) return;
  button.addEventListener("click", async () => {
    if (!state || !decisionRun) return;
    const analysis = decisionRun.search.result();
    if (!analysis) return;
    const plan = getActivePlan(state);
    const option = analysis.recommended.option;
    plan.cpfPlan = option.cpfPlan;
    plan.payoutStartAge = option.payoutStartAge;
    plan.oneOffTopup = option.oneOffTopup;
    plan.topupSource = "oa-first";
    syncActivePlanConstraints(state);
    showToast("success", t("已经照建议设好了，随时可以再改", "Applied. Change it any time."));
    await persist();
  });
}

function renderDecisionRail(bundle: PlanBundle, profile: ProfileData): string {
  const plan = bundle.plan;
  // OA savings count toward what can be locked in, unless the plan says cash only.
  const maxLock = Math.max(0, bundle.result.constraints.topupFundingCap);
  const planTiles = (["standard", "escalating", "basic"] as const).map((kind) => {
    const payout = computeCpfLifeInitial(profile, { ...plan, cpfPlan: kind });
    const label = kind === "standard" ? t("标准", "Standard") : kind === "escalating" ? t("递增", "Escalating") : t("基本", "Basic");
    const selected = plan.cpfPlan === kind;
    return `<button type="button" class="rp-rail-tile ${selected ? "sel" : ""}" data-rail-plan="${kind}" aria-pressed="${selected}">
      <span class="rp-rail-tile-top">${planSparkline(kind)}<b>${label}</b></span>
      <span class="rp-rail-tile-payout">${currency.format(Math.round(payout))}/${t("月", "mo")}</span>
    </button>`;
  }).join("");
  const life = buildLifestyleEquivalents(profile.discretionarySpendAnnual)[0];
  // Destination names (Japan, Europe…) are proper nouns and stay; only the structural
  // words ("day"/"trip") go through t() so the zh sentence isn't mixed-language.
  const dest = life ? DEFAULT_DESTINATION_COSTS[life.key] : undefined;
  const destZh = life ? (DESTINATION_LABELS_ZH[life.key] ?? dest?.label ?? "") : "";
  const lifeSub = life && dest
    ? t(`大约等于每年去${destZh} ${life.trips.toFixed(1)} 趟，每趟 ${dest.duration} 天`, `~${life.trips.toFixed(1)}× ${dest.duration}-day ${dest.label} trip/yr`)
    : "";

  return `
    <section class="rp-decision-rail" aria-label="${t("要决定的事", "Decisions")}">
      <div class="rp-rail-grid">
        <div class="rp-rail-card">
          <div class="rp-rail-card-head">
            <div class="rp-rail-card-title">${t("几岁开始领", "When to start")}</div>
            <span class="rp-rail-xn">↔ ${t("和「转多少进退休户头」互相影响", "linked to “how much to lock”")}</span>
          </div>
          <div class="rp-rail-value"><b id="rp-futures-age">${plan.payoutStartAge}</b> ${t("岁", "yrs")}</div>
          <input type="range" min="65" max="70" step="1" value="${plan.payoutStartAge}" id="rp-futures-age-slider" data-plan-field="plan.payoutStartAge">
          <div class="rp-futures-ticks"><span>65</span><span>66</span><span>67</span><span>68</span><span>69</span><span>70</span></div>
          ${renderAgeDelta(bundle, profile)}
          ${renderZoomRitual("age", bundle, profile, false)}
        </div>
        <div class="rp-rail-card">
          <div class="rp-rail-card-head">
            <div class="rp-rail-card-title">${t("选哪一种计划", "Which plan")}</div>
            <span class="rp-rail-xn">↔ ${t("和「每个月开销」互相影响", "linked to “monthly spend”")}</span>
          </div>
          <div class="rp-rail-tiles">${planTiles}</div>
          <div class="rp-rail-lock-note">🔒 ${t("加入后 30 天内可以改，过后就不能改了。", "Changeable for 30 days after enrolment, then final — a one-way door.")}</div>
          ${renderZoomRitual("plan", bundle, profile, true)}
        </div>
        <div class="rp-rail-card">
          <div class="rp-rail-card-head">
            <div class="rp-rail-card-title">${t("转多少进退休户头", "How much to lock into RA")}</div>
            <span class="rp-rail-xn">↔ ${t("和「几岁开始领」互相影响", "linked to “when to start”")}</span>
          </div>
          <div class="rp-rail-value"><b>${currency.format(plan.oneOffTopup || 0)}</b></div>
          <input type="range" min="0" max="${Math.max(10000, maxLock)}" step="10000" value="${Math.min(plan.oneOffTopup || 0, maxLock)}" data-plan-field="plan.oneOffTopup" ${maxLock <= 0 ? "disabled" : ""}>
          <div class="rp-rail-range-ends"><span>$0</span><span>${currency.format(maxLock)}</span></div>
          ${maxLock > 0
            ? renderLockDelta(bundle, profile, maxLock)
            : `<div class="rp-help">${t("现在没办法再转了（退休户头已经到顶，或者现金不够）。", "No room to lock right now (ERS full or low cash).")}</div>`}
          <div class="rp-rail-lock-note">${plan.topupSource === "cash"
            ? t("只用银行存款。", "Bank savings only.")
            : t("先用普通户头（OA）的钱，不够再用银行存款。", "Ordinary Account (OA) money first, then bank savings.")}</div>
          ${renderZoomRitual("lock", bundle, profile, false)}
        </div>
        <div class="rp-rail-card">
          <div class="rp-rail-card-head">
            <div class="rp-rail-card-title">${t("每个月开销", "Monthly spending")}</div>
            <span class="rp-rail-xn">↔ ${t("和「选哪一种计划」互相影响", "linked to “which plan”")}</span>
          </div>
          <div class="rp-rail-value"><b>${currency.format(profile.basicSpendMonthly)}</b> /${t("月", "mo")}</div>
          <input type="range" min="800" max="6000" step="100" value="${Math.min(6000, Math.max(800, profile.basicSpendMonthly))}" data-profile-field="profile.basicSpendMonthly">
          <div class="rp-rail-range-ends"><span>$800</span><span>$6,000</span></div>
          ${lifeSub ? `<div class="rp-rail-subtitle">${escapeHtml(lifeSub)}</div>` : ""}
          ${renderZoomRitual("spend", bundle, profile, false)}
        </div>
      </div>
    </section>`;
}

function bindDecisionRail(bundle: PlanBundle, profile: ProfileData): void {
  void bundle;
  void profile;
  if (!state) return;
  app.querySelectorAll<HTMLButtonElement>("[data-rail-plan]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!state) return;
    const kind = btn.dataset.railPlan;
    if (kind !== "standard" && kind !== "escalating" && kind !== "basic") return;
    getActivePlan(state).cpfPlan = kind;
    syncActivePlanConstraints(state);
    await persist();
  }));
  app.querySelectorAll<HTMLButtonElement>("[data-rail-commit]").forEach((btn) => btn.addEventListener("click", () => {
    if (btn.dataset.railPlanFinal) {
      const final = app.querySelector<HTMLElement>(`[data-rail-final="${btn.dataset.railCommit}"]`);
      if (final) final.hidden = false;
      return;
    }
    showToast("success", t("记下了，随时可以改", "Noted — change anytime"));
  }));
  app.querySelectorAll<HTMLButtonElement>("[data-rail-confirm]").forEach((btn) => btn.addEventListener("click", () => {
    showToast("success", t("记下了。加入 30 天以后就不能改", "Noted — final 30 days after enrolment"));
    const final = app.querySelector<HTMLElement>(`[data-rail-final="${btn.dataset.railConfirm}"]`);
    if (final) final.hidden = true;
  }));
  app.querySelectorAll<HTMLButtonElement>("[data-rail-park]").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.railPark;
    if (!id) return;
    const iso = new Date().toISOString().slice(0, 10);
    setParkedDate(id, iso);
    const chip = app.querySelector<HTMLElement>(`[data-rail-parkchip="${id}"]`);
    if (chip) {
      chip.hidden = false;
      chip.textContent = t(`以后再说 · ${iso}`, `Parked · ${iso}`);
    }
    showToast("info", t("好，以后再回来看", "Parked — revisit later"));
  }));
}

function renderPlainEnglishSummary(profileRecord: ProfileRecord, plan: PlanData, bundle: PlanBundle): string {
  const first = bundle.result.rows[0];
  if (!first) return "";
  const personLabel = "You";
  const verb = "are";
  const monthlyIncome = Math.round(first.grossIncomeAnnual / 12);
  const monthlyBasicSpend = Math.round(first.basicSpendAnnual / 12);
  const monthlyGap = monthlyIncome - monthlyBasicSpend;
  const actions = bundle.recommendations.slice(0, 3).map((item, index) => `${index + 1}. ${item.title}`).join(" ");
  const healthContext = profileRecord.profile.chronicConditions.length
    ? `Health planning matters because of ${profileRecord.profile.chronicConditions.join(", ")}.`
    : "Health planning still matters even without major recorded chronic conditions.";
  return `
    <div class="rp-alert rp-alert-info rp-plain-english-card">
      <strong>Your plan in plain English</strong>
      <div class="rp-plain-english-copy">
        ${monthlyGap < 0
          ? `${escapeHtml(personLabel)} ${verb} currently short by about ${currency.format(Math.abs(monthlyGap))}/month against basic spending.`
          : `${escapeHtml(personLabel)} ${verb} currently ahead of basic spending by about ${currency.format(monthlyGap)}/month.`}
        The current ${escapeHtml(plan.cpfPlan)} CPF LIFE setup starts around ${currency.format(bundle.result.cpfInitialPayout)}/month.
        ${healthContext}
      </div>
      <div class="rp-plain-english-actions"><strong>Top 3 actions:</strong> ${escapeHtml(actions)}</div>
    </div>
  `;
}

function renderInsuranceReviewAlert(profileRecord: ProfileRecord, bundle: PlanBundle): string {
  const profile = profileRecord.profile;
  const first = bundle.result.rows[0];
  if (!first) return "";
  const usingPublicBaseline = !profile.insurance.shieldProvider || profile.insurance.shieldProvider === "public" || !profile.insurance.shieldPlan;
  const age = getAgeFromBirthDate(profile.birthDate);
  if (!usingPublicBaseline || age < 55) return "";
  const conditions = profile.chronicConditions.length
    ? profile.chronicConditions.map((c) => diseaseLabel(c)).join("、")
    : t("你目前的健康状况", "your current health profile");
  return `
    <div class="rp-alert rp-alert-warning rp-insurance-review-card">
      <strong>${t("保险要尽快检查一下", "Insurance review is urgent")}</strong>
      <div>${t(
        `${age} 岁、有「${escapeHtml(conditions)}」，而且只有最基本的住院保障，以后住一次院，还是可能要自己付一大笔钱。目前估计，在没有大病的年份，每年要自己付大约 ${currency.format(first.medicalCash)}。`,
        `At age ${age}, with ${escapeHtml(conditions)} and only public-baseline hospital coverage selected, a future hospitalisation could still leave meaningful cash bills. The current model estimates about ${currency.format(first.medicalCash)}/year out of pocket before any major shock.`,
      )}</div>
      <div><strong>${t("接下来要做的：", "What to do Monday morning:")}</strong> ${t(
        "问问保险经纪或保险公司：现在还能买哪些综合健保计划（Integrated Shield Plan）、有哪些不受保的项目，还有在下一个生日之前投保，一年的保费是多少。",
        "Ask an insurance adviser or provider what Integrated Shield coverage is still available, what exclusions apply, and what the annual premium would be before your next birthday.",
      )}</div>
    </div>
  `;
}

function renderAiQuickActions(profileRecord: ProfileRecord, plan: PlanData, bundle: PlanBundle): string {
  const familyPrompt = buildAudienceBrief("family", profileRecord, plan, bundle.result);
  return `
    <div class="rp-ai-cta-strip">
      <div class="rp-ai-cta-copy">
        <strong>${t("用 AI 打开你的计划", "Open your plan in AI")}</strong>
        <div class="rp-card-subtitle">${t("会先把你现在的计划带过去，可以马上发问。", "Your current plan state will be preloaded so you can ask a real question immediately.")}</div>
      </div>
      <div class="rp-flex">
        <button class="rp-btn accent" data-ai-open="claude">${t("用 Claude 打开", "Open your plan in Claude")}</button>
        <button class="rp-btn soft" data-ai-open="chatgpt">${t("用 ChatGPT 打开", "Open your plan in ChatGPT")}</button>
        <button class="rp-btn soft" data-copy-text="${escapeAttr(familyPrompt)}">${t("复制给家人的摘要", "Copy family brief")}</button>
      </div>
    </div>
  `;
}

function renderProfileForm(profileRecord: ProfileRecord, plan: PlanData, constraints: ConstraintSet): string {
  void plan;
  const p = profileRecord.profile;
  const insurerMap = UNIFIED_INSURANCE_DB.insurers as Record<string, { plans: Record<string, unknown> }>;
  const providerOptions: Array<[string, string]> = [["public", "Public baseline"], ...Object.keys(insurerMap).map((provider) => [provider, provider] as [string, string])];
  const selectedProvider = (selectedProviderValue => providerOptions.some(([value]) => value === selectedProviderValue) ? selectedProviderValue : (providerOptions[0]?.[0] ?? ""))(p.insurance.shieldProvider);
  const planOptions: Array<[string, string]> = Object.keys(insurerMap[selectedProvider]?.plans ?? {}).map((label) => [label, label]);
  const defaultPlanForProvider = selectedProvider === "public" ? "medishield" : (planOptions[0]?.[0] ?? "");
  const selectedPlan = selectedProvider === "public"
    ? "medishield"
    : (planOptions.some(([value]) => value === p.insurance.shieldPlan) ? p.insurance.shieldPlan : defaultPlanForProvider);
  const riderOptions = getRiderOptions({ shieldProvider: selectedProvider, shieldPlan: selectedPlan }).map((item) => [item.id, item.label] as [string, string]);
  const fallbackRider = p.insurance.rider === "default"
    ? (riderOptions.find(([value]) => value !== "none")?.[0] ?? "none")
    : (riderOptions[0]?.[0] ?? "none");
  const selectedRider = riderOptions.some(([value]) => value === p.insurance.rider) ? p.insurance.rider : fallbackRider;
  const insurancePlan = resolveInsurancePlan({ shieldProvider: selectedProvider, shieldPlan: selectedPlan, rider: selectedRider }) as {
    deductible?: number;
    coinsurance?: number;
    annualLimit?: number;
    panelStrength?: string;
    targetCoverage?: string;
    preAuthorisationRequiredForBestTerms?: boolean;
    outpatientCancerMultiplier?: number;
    riderStopLossAnnual?: number;
    stopLossAnnual?: number;
    selectedRiderLabel?: string;
  };
  const insuranceCatalog = getInsuranceCatalogSummary(p);
  const diseaseEntries = SUPPORTED_DISEASES.map((item) => ({
    value: item.key,
    label: `${item.label} · ${item.category}`,
    searchText: [item.label, item.category, item.key, ...(item.aliases || []), ...(CONDITION_SYNONYMS[item.key] || [])].join(" ").toLowerCase(),
  }));
  return `
    <div class="rp-section-stack">
      <div class="rp-inline-section-title">Essentials</div>
      <div class="rp-form-grid three">
        ${field("Name", `<input class="rp-input" data-profile-field="name" value="${escapeAttr(profileRecord.name)}">`)}
        ${field("Birth date", `<input class="rp-input" type="date" data-profile-field="birthDate" value="${escapeAttr(p.birthDate)}">`)}
        ${field("Sex", select("profile.sex", p.sex, [["female", "Female"], ["male", "Male"]]))}
        ${field("Bank / cash", numberInput("profile.bankCash", p.bankCash))}
        ${field("OA", numberInput("profile.oa", p.oa), FIELD_HELP.oa)}
        ${field("SA", numberInput("profile.sa", p.sa), FIELD_HELP.sa)}
        ${field("RA", numberInput("profile.ra", p.ra), `ERS room ${currency.format(constraints.remainingErsRoom)}. ${FIELD_HELP.ra}`)}
        ${field("MA", numberInput("profile.ma", p.ma), `BHS ${currency.format(constraints.bhs)}. ${FIELD_HELP.ma}`)}
        ${field("Policy year", numberInput("profile.cpfCohortYear", p.cpfCohortYear), FIELD_HELP.policyYear)}
        ${field("CPF's own payout estimate / month", numberInput("profile.observedCpfPayout", p.observedCpfPayout), FIELD_HELP.observedCpfPayout)}
        ${field("…for which plan", select("profile.observedCpfPlan", p.observedCpfPlan, [["standard", "Standard"], ["escalating", "Escalating"], ["basic", "Basic"]]))}
        ${field("Already receiving CPF LIFE payouts?", select("profile.receivingCpfLife", Boolean(p.receivingCpfLife), [["false", "No"], ["true", "Yes"]]), FIELD_HELP.receivingCpfLife)}
        ${field("Basic spend / month", numberInput("profile.basicSpendMonthly", p.basicSpendMonthly))}
        ${field("Discretionary spend / year", numberInput("profile.discretionarySpendAnnual", p.discretionarySpendAnnual))}
        ${field("Market income / year", numberInput("profile.marketIncomeAnnual", p.marketIncomeAnnual))}
        ${field("Smoking", select("profile.smoking", p.smoking, [["never", "Never"], ["former", "Former"], ["current", "Current"]]))}
        ${field("Alcohol", select("profile.alcohol", p.alcohol, ALCOHOL_OPTIONS))}
        ${field("Exercise", select("profile.exerciseLevel", p.exerciseLevel, [["low", "Low"], ["moderate", "Moderate"], ["high", "High"]]))}
        ${field("Self-rated health", select("profile.selfRatedHealth", p.selfRatedHealth, [["poor", "Poor"], ["fair", "Fair"], ["good", "Good"]]))}
        ${field("Frailty", select("profile.frailty", p.frailty, [["robust", "Robust"], ["prefrail", "Prefrail"], ["frail", "Frail"]]))}
        ${field("Mobility", select("profile.mobility", p.mobility, MOBILITY_OPTIONS))}
        ${field("Cognition", select("profile.cognition", p.cognition, COGNITION_OPTIONS))}
        ${field("Family longevity", select("profile.familyLongevity", p.familyLongevity, FAMILY_LONGEVITY_OPTIONS))}
        ${field("Chronic conditions", searchableMultiSelect("profile.chronicConditions", p.chronicConditions || [], diseaseEntries), FIELD_HELP.chronicConditions)}
        ${field("Prior serious conditions", searchableMultiSelect("profile.priorSeriousConditions", p.priorSeriousConditions || [], diseaseEntries), FIELD_HELP.priorSeriousConditions)}
      </div>
      <div class="rp-form-section rp-form-span">
        <div class="rp-inline-section-title">Insurance coverage</div>
        <div class="rp-form-grid three">
          ${field("Shield provider", select("profile.insurance.shieldProvider", selectedProvider, providerOptions))}
          ${selectedProvider === "public"
            ? field("Shield plan", `<div class="rp-readonly-row">MediShield Life baseline</div>`)
            : field("Shield plan", select("profile.insurance.shieldPlan", selectedPlan, planOptions))}
          ${field("Rider", select("profile.insurance.rider", selectedRider, riderOptions))}
          ${field("Care preference", select("profile.insurance.carePreference", p.insurance.carePreference, [["public", "Public"], ["mixed", "Mixed"], ["private", "Private"]]))}
          ${field("MediShield Life", select("profile.insurance.medishield", String(p.insurance.medishield), [["true", "Yes"], ["false", "No"]]))}
          ${field("Accident policy", select("profile.insurance.accidentPolicy", String(p.insurance.accidentPolicy), [["true", "Yes"], ["false", "No"]]))}
          ${field("Long-term care", select("profile.insurance.longTermCareCover", p.insurance.longTermCareCover, LTC_COVER_OPTIONS))}
          ${field("Exclusions", `<input class="rp-input" data-profile-field="profile.insurance.exclusions" value="${escapeAttr(p.insurance.exclusions || "")}">`)}
        </div>
        ${renderInsuranceEstimateWarning(p)}
        <div class="rp-mini-list">
          <div class="rp-mini-item"><span>Selected rider</span><strong>${escapeHtml(insurancePlan.selectedRiderLabel || "No rider")}</strong></div>
          <div class="rp-mini-item"><span>Plan SKU</span><strong>${escapeHtml(insuranceCatalog.planSku)}</strong></div>
          <div class="rp-mini-item"><span>Rider SKU</span><strong>${escapeHtml(insuranceCatalog.riderSku)}</strong></div>
          <div class="rp-mini-item"><span>Target coverage</span><strong>${escapeHtml(insurancePlan.targetCoverage || "n/a")}</strong></div>
          <div class="rp-mini-item"><span>Deductible</span><strong>${currency.format(insurancePlan.deductible || 0)}</strong></div>
          <div class="rp-mini-item"><span>Co-insurance</span><strong>${((insurancePlan.coinsurance || 0) * 100).toFixed(0)}%</strong></div>
          <div class="rp-mini-item"><span>Annual limit</span><strong>${currency.format(insurancePlan.annualLimit || 0)}</strong></div>
          <div class="rp-mini-item"><span>Panel strength</span><strong>${escapeHtml(insurancePlan.panelStrength || "n/a")}</strong></div>
          <div class="rp-mini-item"><span>Pre-authorisation</span><strong>${insurancePlan.preAuthorisationRequiredForBestTerms ? "Required for best terms" : "Not required"}</strong></div>
          <div class="rp-mini-item"><span>Outpatient cancer factor</span><strong>${(insurancePlan.outpatientCancerMultiplier || 1).toFixed(2)}x</strong></div>
          <div class="rp-mini-item"><span>Stop-loss / rider cap</span><strong>${currency.format(insurancePlan.stopLossAnnual || insurancePlan.riderStopLossAnnual || 0)}</strong></div>
        </div>
      </div>
      <details class="rp-inspector-details">
        <summary>Advanced profile inputs</summary>
        <div class="rp-form-grid three rp-advanced-grid">
          ${field("CPF investments", numberInput("profile.cpfInvestments", p.cpfInvestments))}
        </div>
      </details>
    </div>
  `;
}

function renderPlanForm(plan: PlanData, profile: ProfileData, validation: ValidationResult): string {
  void profile;
  return `
    <div class="rp-form-grid three">
      ${field("Plan name", `<input class="rp-input" data-plan-field="name" value="${escapeAttr(plan.name)}">`)}
      ${field("CPF LIFE plan", select("plan.cpfPlan", plan.cpfPlan, [["standard", "Standard"], ["escalating", "Escalating"], ["basic", "Basic"]]))}
      ${field("Payout start age", numberInput("plan.payoutStartAge", plan.payoutStartAge))}
      ${field("One-off top-up", numberInput("plan.oneOffTopup", plan.oneOffTopup))}
      ${field("One-off top-up source", select("plan.topupSource", plan.topupSource === "cash" ? "cash" : "oa-first", [["oa-first", "OA first, then cash"], ["cash", "Cash only"]]))}
      ${field("Recurring top-up / year", numberInput("plan.recurringTopupAnnual", plan.recurringTopupAnnual))}
      ${field("Monthly support", numberInput("plan.monthlySupport", plan.monthlySupport))}
      ${field("Care setting", select("plan.careSetting", plan.careSetting, [["public", "Public"], ["mixed", "Mixed"], ["private", "Private"]]))}
      ${field("Medical scenario", select("plan.medicalScenario", plan.medicalScenario, [["insurance-default", "Insurance default"], ["conservative-downside", "Conservative downside"], ["private-stress", "Private stress"]]))}
      ${field("Objective", select("plan.objective", plan.objective, [["basic-certainty", "Basic certainty"], ["total-spend", "Total spend certainty"], ["bequest", "Bequest"], ["tax-efficient", "After-tax family utility"]]))}
    </div>
    <details class="rp-inspector-details">
      <summary><span>Advanced planner settings</span><span class="rp-chevron" aria-hidden="true">▾</span></summary>
      <div class="rp-form-grid three">
        ${field("Equity allocation %", numberInput("plan.equityAllocationPct", plan.equityAllocationPct))}
        ${field("Fixed income %", numberInput("plan.fixedIncomeAllocationPct", plan.fixedIncomeAllocationPct))}
        ${field("Child support strategy", select("plan.childSupportStrategy", plan.childSupportStrategy, [["tax-efficient", "Tax-efficient"], ["payout-efficient", "Payout-efficient"], ["split-evenly", "Split evenly"]]))}
      </div>
    </details>
    <div class="rp-details">
      ${validation.issues.length ? validation.issues.map((item) => `<div class="rp-constraint">${item}</div>`).join("") : `<div class="rp-alert rp-alert-success rp-constraint-success"><strong>CPF constraints satisfied</strong><div>Hard CPF constraints are currently satisfied for this plan.</div></div>`}
    </div>
  `;
}

function renderMedicalLifestyle(bundle: PlanBundle): string {
  const first = bundle.result.rows[0] ?? bundle.result.rows.at(-1);
  if (!first) return "";
  const sourcesCount = UNIFIED_INSURANCE_DB.sources.length;
  const providerCount = Object.keys(UNIFIED_INSURANCE_DB.insurers).length;
  const insuranceCatalog = getInsuranceCatalogSummary(getActiveProfile(requireState()).profile);
  return `
    <details class="rp-inspector-details">
      <summary>Medical, buffers, and lifestyle</summary>
      ${renderInsuranceEstimateWarning(getActiveProfile(requireState()).profile)}
      <div class="rp-medical-grid">
        <div class="rp-mini-list">
          <div class="rp-mini-item"><span>Coverage selection</span><strong>${escapeHtml(`${insuranceCatalog.providerLabel} · ${insuranceCatalog.planLabel}`)}</strong></div>
          <div class="rp-mini-item"><span>Rider</span><strong>${escapeHtml(insuranceCatalog.riderLabel)}</strong></div>
          <div class="rp-mini-item"><span>Catalog source</span><strong>${escapeHtml(insuranceCatalog.sourceLabel)}</strong></div>
          <div class="rp-mini-item"><span>Expected medical gross</span><strong>${currency.format(first.medicalGross)}</strong></div>
          <div class="rp-mini-item"><span>Insurer paid</span><strong>${currency.format(first.insurerPaid)}</strong></div>
          <div class="rp-mini-item"><span>Medisave paid</span><strong>${currency.format(first.medisavePaid)}</strong></div>
          <div class="rp-mini-item"><span>Cash out-of-pocket</span><strong>${currency.format(first.medicalCash)}</strong></div>
          <div class="rp-mini-item"><span>Recommended balanced emergency buffer</span><strong>${currency.format(first.emergencyBalanced)}</strong></div>
          <div class="rp-mini-item"><span>Local insurance DB coverage</span><strong>${providerCount} insurers · ${sourcesCount} source links · ${escapeHtml(insuranceCatalog.generatedAt)}</strong></div>
        </div>
        <div class="rp-section-stack">
          <div class="rp-card-title">Discretionary spend equivalents</div>
        <div class="rp-mini-list">
          ${bundle.result.lifestyle.map((item) => `<div class="rp-mini-item"><span>${item.label}</span><strong>${item.trips.toFixed(1)}x / year</strong></div>`).join("")}
        </div>
      </div>
      </div>
    </details>
  `;
}

function getInsuranceCatalogSummary(profile: ProfileData) {
  const insurerMap = UNIFIED_INSURANCE_DB.insurers as Record<string, { sourceId?: string; plans?: Record<string, unknown> }>;
  const providerKey = profile.insurance.shieldProvider === "public" ? "public" : profile.insurance.shieldProvider;
  const selectedPlan = providerKey === "public" ? "MediShield Life baseline" : (profile.insurance.shieldPlan || "Unspecified plan");
  const resolvedPlan = resolveInsurancePlan({
    shieldProvider: providerKey,
    shieldPlan: providerKey === "public" ? "medishield" : profile.insurance.shieldPlan,
    rider: profile.insurance.rider,
  }) as {
    sourceId?: string;
    selectedRiderLabel?: string;
    targetCoverage?: string;
    panelStrength?: string;
    preAuthorisationRequiredForBestTerms?: boolean;
    benefits?: Record<string, unknown>;
  };
  const { planEntry, riderEntry } = getInsuranceCatalogSelection({
    shieldProvider: providerKey,
    shieldPlan: providerKey === "public" ? "medishield" : profile.insurance.shieldPlan,
    rider: profile.insurance.rider,
  });
  const sourceId = resolvedPlan.sourceId || insurerMap[providerKey]?.sourceId || "";
  const source = UNIFIED_INSURANCE_DB.sources.find((item) => item.id === sourceId);
  return {
    providerLabel: providerKey === "public" ? "Public baseline" : providerKey || "Unspecified provider",
    planLabel: selectedPlan,
    riderLabel: resolvedPlan.selectedRiderLabel || (providerKey === "public" ? "Built-in public baseline" : "No rider"),
    planSku: planEntry?.skuId || "n/a",
    riderSku: riderEntry?.skuId || "n/a",
    planEffectiveFrom: planEntry?.effectiveFrom || "n/a",
    riderEffectiveFrom: riderEntry?.effectiveFrom || "n/a",
    planStatus: planEntry ? "catalog matched" : "derived",
    riderStatus: riderEntry ? "catalog matched" : "derived",
    planSourceRefs: planEntry?.sourceRefs || [],
    riderSourceRefs: riderEntry?.sourceRefs || [],
    compatibilityTags: [...(planEntry?.claimPathTags || []), ...(riderEntry?.claimPathTags || [])],
    sourceLabel: source?.label || source?.provider || sourceId || "Catalog source unavailable",
    sourceUrl: source?.url || "n/a",
    generatedAt: UNIFIED_INSURANCE_DB.generatedAt || "Catalog version unavailable",
    sourceCount: UNIFIED_INSURANCE_DB.sources.length,
    planCount: providerKey === "public" ? 1 : Object.keys(insurerMap[providerKey]?.plans || {}).length,
    benefitClassCount: Object.keys(resolvedPlan.benefits || {}).length,
    panelStrength: resolvedPlan.panelStrength || "n/a",
    preAuthSummary: resolvedPlan.preAuthorisationRequiredForBestTerms ? "Pre-authorisation required for best terms" : "No pre-authorisation uplift required",
    targetCoverage: resolvedPlan.targetCoverage || "n/a",
  };
}

function renderActions(actions: Recommendation[]): string {
  return actions.map((item) => `
    <details class="rp-action">
      <summary class="rp-action-top">
        <div>
          <strong>${item.title}</strong>
          <div class="rp-card-subtitle">${item.tag} · ${item.risk} risk · ${item.confidence} confidence</div>
        </div>
        <span class="rp-chip">${item.tag}</span>
        <span class="rp-chevron" aria-hidden="true">▾</span>
      </summary>
      <div class="rp-action-body">
        <div>${item.why}</div>
        <div class="rp-action-explainer"><strong>What this means:</strong> ${escapeHtml(explainRecommendation(item))}</div>
        <div class="rp-action-next-step"><strong>What to do Monday morning:</strong> ${escapeHtml(nextStepForRecommendation(item))}</div>
        <div class="rp-action-metrics">
          ${metric("Shortfall reduction", currency.format(item.shortfallReduction || 0))}
          ${metric("Liquidity impact", currency.format(item.liquidityImpact || 0))}
          ${metric("Estate impact", currency.format(item.estateImpact || 0))}
          ${metric("Confidence", item.confidence)}
        </div>
      </div>
    </details>
  `).join("");
}

function renderPolicyStatus(constraints: ConstraintSet): string {
  return `
    <div class="rp-mini-list">
      <div class="rp-mini-item"><span>Policy year</span><strong>${constraints.year}</strong></div>
      <div class="rp-mini-item"><span>Remaining ERS room</span><strong>${currency.format(constraints.remainingErsRoom)}</strong><button class="rp-inline-help" type="button" data-tooltip="${escapeAttr(FIELD_HELP.remainingErsRoom)}">?</button></div>
      <div class="rp-mini-item"><span>BHS</span><strong>${currency.format(constraints.bhs)}</strong><button class="rp-inline-help" type="button" data-tooltip="${escapeAttr(FIELD_HELP.bhs)}">?</button></div>
      <div class="rp-mini-item"><span>FRS</span><strong>${currency.format(constraints.frs)}</strong><button class="rp-inline-help" type="button" data-tooltip="${escapeAttr(FIELD_HELP.frs)}">?</button></div>
      <div class="rp-mini-item"><span>ERS</span><strong>${currency.format(constraints.ers)}</strong><button class="rp-inline-help" type="button" data-tooltip="${escapeAttr(FIELD_HELP.remainingErsRoom)}">?</button></div>
      <div class="rp-mini-item"><span>Current MA overflow</span><strong>${currency.format(constraints.maOverflow)}</strong></div>
    </div>
  `;
}

function getChartDefinitions(bundle: PlanBundle): Array<{
  id: string;
  title: string;
  takeaway: string;
  kind?: "line" | "bar";
  labels: Array<number | string>;
  series: Array<{ label: string; color: string; data: number[]; dashed?: boolean }>;
}> {
  const rows = bundle.result.rows.slice(0, 20);
  const labels = rows.map((row) => row.age);
  return [
    {
      id: "incomeSpend",
      title: "Income vs spend",
      takeaway: "Will she have enough every month?",
      labels,
      series: [
        { label: "Income / month", color: "#0f6a67", data: rows.map((row) => row.grossIncomeAnnual / 12) },
        { label: "Basic spend / month", color: "#1c5d95", data: rows.map((row) => row.basicSpendAnnual / 12), dashed: true },
        { label: "Total spend / month", color: "#8c661a", data: rows.map((row) => row.totalSpendAnnual / 12) },
        { label: "Net / month", color: "#a53b2f", data: rows.map((row) => row.netAnnual / 12) },
      ],
    },
    {
      id: "assetCpf",
      title: "Asset + CPF trajectory",
      takeaway: "What runs down, what stays protected, and what remains?",
      labels,
      series: [
        { label: "Bank", color: "#245c31", data: rows.map((row) => row.bank) },
        { label: "OA", color: "#1c5d95", data: rows.map((row) => row.oa) },
        { label: "RA", color: "#8c661a", data: rows.map((row) => row.ra) },
        { label: "MA", color: "#a53b2f", data: rows.map((row) => row.ma) },
        { label: "Estate equivalent", color: "#0f6a67", data: rows.map((row) => row.estateEquivalent) },
      ],
    },
    {
      id: "survivalFit",
      title: "Survival + CPF LIFE fit",
      takeaway: "Is this annuity worth it for her likely lifespan?",
      labels,
      series: [
        { label: "Survival %", color: "#241d12", data: rows.map((row) => row.survival * 100) },
        { label: "Cumulative payouts (k)", color: "#0f6a67", data: rows.map((row) => row.cumulativePayouts / 1000) },
        { label: "Premium equivalent (k)", color: "#8c661a", data: rows.map((row) => row.premiumEquivalent / 1000), dashed: true },
      ],
    },
    {
      id: "actionImpact",
      title: "Action ladder impact",
      takeaway: "What should we do next, in what order?",
      kind: "bar",
      labels: bundle.recommendations.map((item) => item.title.split(" ").slice(0, 2).join(" ")),
      series: [
        { label: "Shortfall reduction", color: "#0f6a67", data: bundle.recommendations.map((item) => item.shortfallReduction) },
        { label: "Liquidity impact", color: "#a53b2f", data: bundle.recommendations.map((item) => item.liquidityImpact) },
        { label: "Estate impact", color: "#1c5d95", data: bundle.recommendations.map((item) => item.estateImpact) },
      ],
    },
  ];
}

function renderChartCards(bundle: PlanBundle): string {
  const hidden = requireState().ui.chartHiddenSeries;
  const chartCards = getChartDefinitions(bundle)
    .filter((chart) => chart.id !== "actionImpact")
    .map(({ id, title, takeaway, series }) => `
    <div class="rp-card rp-chart-card">
      <div class="rp-card-header">
        <div>
          <div class="rp-card-title">${title}</div>
          <div class="rp-card-subtitle">${takeaway}</div>
        </div>
      </div>
      <div class="rp-chart-toolbar">
        <div class="rp-series-toggles">
          ${series.map((item) => {
            const off = (hidden[id] || []).includes(item.label);
            return `<button class="rp-series-toggle ${off ? "off" : "on"}" data-chart-toggle="${id}" data-chart-series="${escapeAttr(item.label)}"><span class="rp-chart-tooltip-dot" style="background:${item.color}"></span>${escapeHtml(item.label)}</button>`;
          }).join("")}
        </div>
        <div class="rp-chart-hint">Hover for values · click to pin · click again or Esc to clear</div>
      </div>
      <div class="rp-chart-stage"><canvas id="chart-${id}" width="760" height="320"></canvas></div>
    </div>
  `).join("");
  return `${chartCards}${renderActionLadder(bundle.recommendations)}`;
}

function renderActionLadder(actions: Recommendation[]): string {
  if (!actions.length) return "";
  return `
    <div class="rp-card rp-chart-card rp-action-ladder-card">
      <div class="rp-card-header">
        <div>
          <div class="rp-card-title">Action ladder</div>
          <div class="rp-card-subtitle">What to do next, in order, without making you read a chart.</div>
        </div>
      </div>
      <div class="rp-card-body">
        <div class="rp-action-ladder-list">
          ${actions.slice(0, 4).map((item, index) => `
            <div class="rp-action-ladder-row">
              <div class="rp-action-ladder-rank">Action ${index + 1}</div>
              <div class="rp-action-ladder-copy">
                <strong>${escapeHtml(item.title)}</strong>
                <div>${escapeHtml(explainRecommendation(item))}</div>
              </div>
              <div class="rp-action-ladder-metrics">
                <span>Shortfall ${currency.format(item.shortfallReduction || 0)}/m</span>
                <span>Liquidity ${currency.format(item.liquidityImpact || 0)}</span>
                <span>Estate ${currency.format(item.estateImpact || 0)}</span>
              </div>
            </div>
          `).join("")}
        </div>
      </div>
    </div>
  `;
}

function renderAppendix(rows: CashflowRow[], preset: AppendixPreset): string {
  const columns = {
    full: ["age", "yearOffset", "mortalityState", "survival", "grossIncomeAnnual", "basicSpendAnnual", "discretionaryAnnual", "medicalGross", "insurerPaid", "medisavePaid", "medicalCash", "emergencyExpected", "emergencyBalanced", "liquidityCoverageMonths", "emergencyCoverageRatio", "medicalShareOfSpend", "cpfShareOfIncome", "netAnnual", "oa", "sa", "ra", "ma", "bank", "familyTopup", "ownTopup", "extraInterestTotal", "ers", "frs", "bhs", "cumulativePayouts", "premiumEquivalent", "taxSavingsAnnual", "estateEquivalent", "estateMinusEmergency", "liquidAssets"],
    cpf: ["age", "cpfPayoutAnnual", "oa", "sa", "ra", "ma", "familyTopup", "ownTopup", "extraInterestTotal", "ers", "frs", "bhs", "cumulativePayouts", "premiumEquivalent"],
    medical: ["age", "medicalGross", "insurerPaid", "medisavePaid", "medicalCash", "medicalShareOfSpend", "emergencyExpected", "emergencyBalanced", "emergencyCoverageRatio", "emergencyConservative"],
    family: ["age", "supportAnnual", "familyTopup", "ownTopup", "taxSavingsAnnual", "cpfPayoutAnnual", "netAnnual"],
  }[preset];
  return `
    <div class="rp-table-wrap">
      <table class="rp-table">
        <thead>
          <tr>${columns.map((column) => `<th>${escapeHtml(APPENDIX_COLUMN_LABELS[column] || column)}</th>`).join("")}</tr>
        </thead>
        <tbody>
          ${rows.map((row) => `
            <tr class="${row.liquidAssets < row.emergencyBalanced ? "buffer-breach" : ""}">
              ${columns.map((column) => formatCell(column, row[column])).join("")}
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function bindActions(planResults: PlanBundle[], activeBundle: PlanBundle, comparisonBundle: PlanBundle | null): void {
  void planResults;
  if (!state) return;
  bindLangToggle(app);
  app.querySelectorAll<HTMLButtonElement>("[data-profile-switch]").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    state.activeProfileId = button.dataset.profileSwitch ?? null;
    state.activePlanId = state.activeProfileId ? getPlansForProfile(state, state.activeProfileId)[0]?.id ?? null : null;
    await persist();
  }));

  app.querySelectorAll<HTMLButtonElement>("[data-plan-switch]").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    state.activePlanId = button.dataset.planSwitch ?? null;
    await persist();
  }));

  app.querySelectorAll<HTMLButtonElement>("[data-profile-delete]").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    if (confirm("Delete this local profile?")) {
      deleteProfile(state, button.dataset.profileDelete ?? null);
      await persist();
    }
  }));

  app.querySelectorAll<HTMLButtonElement>("[data-plan-delete]").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    if (confirm("Delete this local plan?")) {
      deletePlan(state, button.dataset.planDelete ?? null);
      await persist();
    }
  }));

  app.querySelector<HTMLElement>("[data-action='new-profile']")?.addEventListener("click", async () => { if (!state) return; createProfile(state); await persist(); });
  app.querySelector<HTMLElement>("[data-action='duplicate-profile']")?.addEventListener("click", async () => { if (!state) return; duplicateProfile(state, state.activeProfileId); await persist(); });
  app.querySelector<HTMLElement>("[data-action='new-plan']")?.addEventListener("click", async () => { if (!state) return; createPlan(state, state.activeProfileId); await persist(); });
  app.querySelector<HTMLElement>("[data-action='duplicate-plan']")?.addEventListener("click", async () => { if (!state) return; duplicatePlan(state, state.activePlanId); await persist(); });
  app.querySelector("[data-action='wipe-all']")?.addEventListener("click", async () => {
    if (confirm("Wipe all local retirement planner data?")) {
      state = await wipeState();
      render();
    }
  });
  app.querySelector("[data-action='export-json']")?.addEventListener("click", () => {
    exportJson();
    showToast("success", "Plan data exported to JSON.");
  });
  app.querySelector("[data-action='big-text']")?.addEventListener("click", () => {
    try {
      window.localStorage.setItem(BIG_TEXT_KEY, isBigText() ? "0" : "1");
    } catch {
      /* private mode: applies to this visit only */
      document.documentElement.classList.toggle("rp-big");
      return;
    }
    applyBigText();
    render();
  });
  app.querySelector("[data-action='show-figures']")?.addEventListener("click", () => {
    const fold = app.querySelector<HTMLDetailsElement>("#rp-figures-fold");
    if (!fold) return;
    fold.open = true;
    fold.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  });
  app.querySelectorAll("[data-action='own-figures']").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    // A new profile, so the three questions never write over the one on screen.
    const record = createProfile(state);
    record.profile = structuredClone(SAMPLE_PROFILE.profile);
    await saveState(state);
    wizardOpen = true;
    render();
  }));
  app.querySelector("[data-action='copy-share-link']")?.addEventListener("click", async () => {
    if (!state) return;
    const record = getActiveProfile(state);
    const link = `${window.location.origin}${window.location.pathname}#${encodeShare(record.name, record.profile, getActivePlan(state))}`;
    await copyTextWithFeedback(link, t("已复制。链接里有这些数字，只发给家人。", "Copied. The link holds these figures: send it to family only."));
  });

  app.querySelectorAll<HTMLButtonElement>("[data-appendix]").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    state.ui.appendixPreset = (button.dataset.appendix as AppendixPreset | undefined) ?? state.ui.appendixPreset;
    await persist();
  }));

  app.querySelectorAll<HTMLButtonElement>("[data-ai-open]").forEach((button) => button.addEventListener("click", () => {
    if (!state) return;
    openHandoff(button.dataset.aiOpen, buildHandoffPrompt(getActiveProfile(state), getActivePlan(state), activeBundle.result));
  }));

  app.querySelectorAll<HTMLElement>("[data-copy-prompt='true']").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    await copyTextWithFeedback(buildHandoffPrompt(getActiveProfile(state), getActivePlan(state), activeBundle.result), "Expert prompt copied.");
  }));

  app.querySelectorAll<HTMLButtonElement>("[data-copy-brief]").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    const audience = button.dataset.copyBrief as Parameters<typeof buildAudienceBrief>[0] | undefined;
    if (!audience) return;
    await copyTextWithFeedback(buildAudienceBrief(audience, getActiveProfile(state), getActivePlan(state), activeBundle.result), `${capitalize(audience)} brief copied.`);
  }));

  app.querySelectorAll<HTMLElement>("[data-copy-payload='true']").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    await copyTextWithFeedback(buildStructuredPayload(getActiveProfile(state), getActivePlan(state), activeBundle.result), "Structured JSON copied.");
  }));

  app.querySelectorAll<HTMLElement>("[data-copy-diff='true']").forEach((button) => button.addEventListener("click", async () => {
    if (!state || !comparisonBundle) return;
    await copyTextWithFeedback(buildDiffPrompt(getActiveProfile(state), getActivePlan(state), activeBundle.result, comparisonBundle.plan, comparisonBundle.result), "Plan diff brief copied.");
  }));

  app.querySelectorAll<HTMLElement>("[data-copy-text]").forEach((button) => button.addEventListener("click", async () => {
    const text = button.dataset.copyText;
    if (!text) return;
    await copyTextWithFeedback(text, "Copied!");
  }));

  app.querySelectorAll<HTMLSelectElement>("[data-field='ui.aiMode']").forEach((select) => select.addEventListener("change", async () => {
    if (!state) return;
    state.ui.aiMode = select.value as AppState["ui"]["aiMode"];
    await persist();
  }));

  app.querySelectorAll<HTMLInputElement>("[data-api-config]").forEach((input) => input.addEventListener("change", () => {
    const key = input.dataset.apiConfig as keyof ApiConfigState | undefined;
    if (!key) return;
    apiConfig = { ...apiConfig, [key]: input.value };
    saveApiConfig(apiConfig);
    showToast("success", "API settings saved locally.");
  }));

  app.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-profile-field]").forEach((input) => input.addEventListener("change", async () => {
    if (!state) return;
    updateProfileField(getActiveProfile(state), input.dataset.profileField ?? "", getFieldValue(input));
    syncActivePlanConstraints(state);
    await persist();
  }));

  app.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-plan-field]").forEach((input) => input.addEventListener("change", async () => {
    if (!state) return;
    updatePlanField(getActivePlan(state), input.dataset.planField ?? "", getFieldValue(input));
    syncActivePlanConstraints(state);
    await persist();
  }));

  app.querySelectorAll<HTMLButtonElement>("[data-convenience]").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    const feedback = applyConvenience(button.dataset.convenience);
    syncActivePlanConstraints(state);
    await persist();
    if (feedback.highlightFields.length) highlightFields(feedback.highlightFields);
    showToast("success", feedback.message);
  }));

  app.querySelectorAll<HTMLButtonElement>("[data-chart-toggle]").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    const chartId = button.dataset.chartToggle;
    const seriesLabel = button.dataset.chartSeries;
    if (!chartId || !seriesLabel) return;
    const hidden = state.ui.chartHiddenSeries[chartId] || [];
    state.ui.chartHiddenSeries[chartId] = hidden.includes(seriesLabel)
      ? hidden.filter((item) => item !== seriesLabel)
      : [...hidden, seriesLabel];
    await persist();
  }));

  app.querySelectorAll<HTMLInputElement>("[data-multiselect-search]").forEach((input) => input.addEventListener("input", () => {
    const root = input.closest<HTMLElement>("[data-multiselect-root]");
    if (!root) return;
    const query = input.value.trim().toLowerCase();
    root.querySelectorAll<HTMLElement>("[data-token-option]").forEach((option) => {
      const labelNode = option.querySelector<HTMLElement>("[data-token-label]");
      const rawLabel = labelNode?.dataset.rawLabel || option.textContent || "";
      const searchText = option.dataset.searchText || rawLabel.toLowerCase();
      const matches = !query || searchText.includes(query);
      option.hidden = !matches;
      option.style.display = matches ? "" : "none";
      option.setAttribute("aria-hidden", matches ? "false" : "true");
      if (labelNode) {
        labelNode.innerHTML = matches && query
          ? highlightSubstring(rawLabel, query)
          : escapeHtml(rawLabel);
      }
    });
  }));

  app.querySelectorAll<HTMLButtonElement>("[data-token-remove]").forEach((button) => button.addEventListener("click", async () => {
    if (!state) return;
    const path = button.dataset.tokenRemove;
    const value = button.dataset.tokenValue;
    if (!path || !value) return;
    const profile = getActiveProfile(state);
    const targetPath = path.replace(/^profile\./, "");
    const source = profile.profile as unknown as Record<string, unknown>;
    const currentValue = source[targetPath.split(".")[0]!] as unknown;
    if (Array.isArray(currentValue) && targetPath.indexOf(".") === -1) {
      source[targetPath] = currentValue.filter((item) => item !== value);
    } else {
      const existing = getNestedArrayValue(source, targetPath);
      setNestedArrayValue(source, targetPath, existing.filter((item) => item !== value));
    }
    syncActivePlanConstraints(state);
    await persist();
  }));

  app.querySelectorAll<HTMLButtonElement>("[data-inline-ai-suggest]").forEach((button) => button.addEventListener("click", () => {
    inlineQuestionState.question = button.dataset.inlineAiSuggest === "family"
      ? "What should the family do in the next 6 months?"
      : "Explain this plan in plain English for the retiree.";
    inlineQuestionState.error = null;
    render();
  }));

  app.querySelector<HTMLElement>("[data-inline-ai-run='true']")?.addEventListener("click", async () => {
    if (!state) return;
    const questionInput = app.querySelector<HTMLTextAreaElement>("[data-inline-ai-question]");
    inlineQuestionState.question = questionInput?.value.trim() || inlineQuestionState.question.trim();
    if (!inlineQuestionState.question) {
      showToast("warning", "Enter a question first.");
      return;
    }
    inlineQuestionState.loading = true;
    inlineQuestionState.error = null;
    inlineQuestionState.answer = "";
    render();
    try {
      const answer = await answerInlineQuestion(requireState(), activeBundle, inlineQuestionState.question);
      inlineQuestionState.answer = answer;
      showToast("success", "AI answer ready.");
    } catch (error) {
      inlineQuestionState.error = error instanceof Error ? error.message : "AI answer failed.";
      showToast("error", inlineQuestionState.error);
    } finally {
      inlineQuestionState.loading = false;
      render();
    }
  });
}

function applyConvenience(id: string | undefined): { message: string; highlightFields: string[] } {
  if (!state) return { message: "No quick control applied.", highlightFields: [] };
  const profile = getActiveProfile(state).profile;
  const plan = getActivePlan(state);
  const constraints = getCpfConstraints(profile, plan);
  switch (id) {
    case "max-topup":
    case "remaining-ers":
      plan.oneOffTopup = constraints.remainingErsRoom;
      return { message: `One-off top-up set to ${currency.format(plan.oneOffTopup)}.`, highlightFields: ["plan.oneOffTopup"] };
    case "basic-gap": {
      const bundle = runPlan(profile, plan);
      const firstRow = bundle.rows[0];
      if (!firstRow) break;
      const gap = Math.max(0, firstRow.basicSpendAnnual - firstRow.grossIncomeAnnual);
      plan.oneOffTopup = Math.min(constraints.remainingErsRoom, gap * 4);
      return { message: `One-off top-up set to ${currency.format(plan.oneOffTopup)} for the basic-spend gap.`, highlightFields: ["plan.oneOffTopup"] };
    }
    case "discretionary-gap": {
      const bundle = runPlan(profile, plan);
      const firstRow = bundle.rows[0];
      if (!firstRow) break;
      const gap = Math.max(0, firstRow.totalSpendAnnual - firstRow.grossIncomeAnnual);
      plan.oneOffTopup = Math.min(constraints.remainingErsRoom, gap * 4);
      return { message: `One-off top-up set to ${currency.format(plan.oneOffTopup)} for the total-spend gap.`, highlightFields: ["plan.oneOffTopup"] };
    }
    case "ma-cap":
      profile.ma = constraints.bhs;
      return { message: `MA set to the BHS cap at ${currency.format(profile.ma)}.`, highlightFields: ["profile.ma"] };
    case "tax-efficient":
      plan.childSupportStrategy = "tax-efficient";
      return { message: "Child support strategy set to tax-efficient.", highlightFields: ["plan.childSupportStrategy"] };
    case "payout-efficient":
      plan.childSupportStrategy = "payout-efficient";
      return { message: "Child support strategy set to payout-efficient.", highlightFields: ["plan.childSupportStrategy"] };
    case "split-evenly":
      plan.childSupportStrategy = "split-evenly";
      return { message: "Child support strategy set to split evenly.", highlightFields: ["plan.childSupportStrategy"] };
    case "public":
      profile.insurance.carePreference = "public";
      plan.careSetting = "public";
      return { message: "Care setting switched to public care.", highlightFields: ["profile.insurance.carePreference", "plan.careSetting"] };
    case "private":
      profile.insurance.carePreference = "private";
      plan.careSetting = "private";
      return { message: "Care setting switched to private care.", highlightFields: ["profile.insurance.carePreference", "plan.careSetting"] };
    case "insured":
      plan.medicalScenario = "insurance-default";
      return { message: "Medical scenario set to insurance-default.", highlightFields: ["plan.medicalScenario"] };
    case "downside":
      plan.medicalScenario = "conservative-downside";
      return { message: "Medical scenario set to conservative downside.", highlightFields: ["plan.medicalScenario"] };
    case "buffer-min":
      plan.emergencyStyle = "minimum";
      return { message: "Reserve style set to minimum.", highlightFields: ["plan.emergencyStyle"] };
    case "buffer-balanced":
      plan.emergencyStyle = "balanced";
      return { message: "Reserve style set to balanced.", highlightFields: ["plan.emergencyStyle"] };
    case "buffer-conservative":
      plan.emergencyStyle = "conservative";
      return { message: "Reserve style set to conservative.", highlightFields: ["plan.emergencyStyle"] };
    default:
      return { message: "No quick control applied.", highlightFields: [] };
  }
  return { message: "No quick control applied.", highlightFields: [] };
}

let futuresPlayTimer: number | null = null;

function paintFuturesFan(bundle: PlanBundle, overlayPath?: { points: Array<{ age: number; liquid: number }>; ok: boolean }): void {
  const canvas = document.getElementById("chart-futures-fan") as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const bands = bundle.futures.bands;
  if (!bands.length) return;

  // Crisp on retina/desktop: size the bitmap to CSS width × devicePixelRatio.
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || canvas.parentElement?.clientWidth || 760;
  const h = Math.max(180, Math.round(w * 0.36));
  const bw = Math.round(w * dpr);
  const bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
    canvas.style.height = `${h}px`;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pad = { left: 56, right: 14, top: 14, bottom: 26 };
  ctx.clearRect(0, 0, w, h);

  const ages = bands.map((b) => b.age);
  const minAge = ages[0] ?? 0;
  const maxAge = ages[ages.length - 1] ?? 0;
  const values = bands.flatMap((b) => [b.p10, b.p90]);
  if (overlayPath) values.push(...overlayPath.points.map((p) => p.liquid));
  const minV = Math.min(0, ...values);
  const maxV = Math.max(...values);
  const x = (age: number) => pad.left + ((age - minAge) / Math.max(1, maxAge - minAge)) * (w - pad.left - pad.right);
  const y = (v: number) => pad.top + (1 - (v - minV) / Math.max(1, maxV - minV)) * (h - pad.top - pad.bottom);

  // axis + zero line
  ctx.strokeStyle = "rgba(0,0,0,0.15)";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(pad.left, y(0)); ctx.lineTo(w - pad.right, y(0)); ctx.stroke();
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.font = "12px system-ui";
  ctx.fillText(t(`${minAge}岁`, `Age ${minAge}`), pad.left, h - 8);
  ctx.fillText(t(`${maxAge}岁`, `Age ${maxAge}`), w - pad.right - 30, h - 8);
  ctx.fillText(t("存款", "Savings"), 8, pad.top + 10);

  // p10–p90 band
  ctx.beginPath();
  bands.forEach((b, i) => (i === 0 ? ctx.moveTo(x(b.age), y(b.p90)) : ctx.lineTo(x(b.age), y(b.p90))));
  for (let i = bands.length - 1; i >= 0; i -= 1) {
    const b = bands[i];
    if (b) ctx.lineTo(x(b.age), y(b.p10));
  }
  ctx.closePath();
  ctx.fillStyle = "rgba(10,125,108,0.16)";
  ctx.fill();

  // median line
  ctx.beginPath();
  bands.forEach((b, i) => (i === 0 ? ctx.moveTo(x(b.age), y(b.p50)) : ctx.lineTo(x(b.age), y(b.p50))));
  ctx.strokeStyle = "#0a7d6c";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  if (overlayPath) {
    ctx.beginPath();
    overlayPath.points.forEach((p, i) => (i === 0 ? ctx.moveTo(x(p.age), y(p.liquid)) : ctx.lineTo(x(p.age), y(p.liquid))));
    ctx.strokeStyle = overlayPath.ok ? "#2f9e57" : "#d4572e";
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
}

function bindFuturesPlayback(bundle: PlanBundle): void {
  const btn = document.getElementById("rp-futures-play");
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (futuresPlayTimer !== null) {
      window.clearInterval(futuresPlayTimer);
      futuresPlayTimer = null;
      btn.textContent = futuresPlayLabel();
      paintFuturesFan(bundle);
      return;
    }
    const paths = bundle.futures.samplePaths;
    if (!paths.length) return;
    let index = 0;
    btn.textContent = t("⏸ 停", "⏸ Stop");
    futuresPlayTimer = window.setInterval(() => {
      const path = paths[index % paths.length];
      if (path) paintFuturesFan(bundle, path);
      index += 1;
      if (index >= Math.min(paths.length, 40)) {
        window.clearInterval(futuresPlayTimer as number);
        futuresPlayTimer = null;
        btn.textContent = futuresPlayLabel();
        paintFuturesFan(bundle);
      }
    }, 450);
  });
}

function paintCharts(bundle: PlanBundle): void {
  const hidden = requireState().ui.chartHiddenSeries;
  getChartDefinitions(bundle).forEach((chart) => {
    const visibleSeries = chart.series.filter((item) => !(hidden[chart.id] || []).includes(item.label));
    renderChart(document.getElementById(`chart-${chart.id}`), {
      labels: chart.labels,
      series: visibleSeries.length ? visibleSeries : chart.series,
    });
  });
}

function updateProfileField(profileRecord: ProfileRecord, path: string, rawValue: string | string[]): void {
  if (path === "name") {
    profileRecord.name = Array.isArray(rawValue) ? rawValue.join(", ") : rawValue;
    return;
  }
  const target = profileRecord.profile;
  assignPath(target as unknown as Record<string, unknown>, path.replace(/^profile\./, ""), normalizeValue(path, rawValue));
  // Someone has just brought a figure up to date.
  target.figuresAsOf = new Date().toISOString().slice(0, 7);
  if (path === "profile.insurance.shieldProvider") {
    const insurerMap = UNIFIED_INSURANCE_DB.insurers as Record<string, { plans: Record<string, unknown> }>;
    const selectedProvider = String(normalizeValue(path, rawValue));
    const nextPlans = Object.keys(insurerMap[selectedProvider]?.plans ?? {});
    target.insurance.shieldPlan = selectedProvider === "public" ? "medishield" : (nextPlans[0] ?? "");
    target.insurance.rider = getRiderOptions({ shieldProvider: selectedProvider, shieldPlan: target.insurance.shieldPlan })[0]?.id ?? "none";
  }
  if (path === "profile.insurance.shieldPlan") {
    target.insurance.rider = getRiderOptions({ shieldProvider: target.insurance.shieldProvider, shieldPlan: String(normalizeValue(path, rawValue)) })[0]?.id ?? "none";
  }
}

function updatePlanField(plan: PlanData, path: string, rawValue: string | string[]): void {
  assignPath(plan as unknown as Record<string, unknown>, path.replace(/^plan\./, ""), normalizeValue(path, rawValue));
}

function syncActivePlanConstraints(currentState: AppState): void {
  const profileRecord = getActiveProfile(currentState);
  const plan = getActivePlan(currentState);
  const normalized = normalizePlanToConstraints(profileRecord.profile, plan);
  profileRecord.profile = normalized.profile;
  Object.assign(plan, normalized.plan);
}

function assignPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let pointer: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]!;
    const next = pointer[key];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      pointer[key] = {};
    }
    pointer = pointer[key] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1]!;
  if (Array.isArray(pointer[last])) {
    pointer[last] = String(value).split(",").map((item) => item.trim()).filter(Boolean);
  } else {
    pointer[last] = value;
  }
}

function getNestedArrayValue(target: Record<string, unknown>, path: string): string[] {
  const parts = path.split(".");
  let pointer: unknown = target;
  for (const key of parts) {
    if (!pointer || typeof pointer !== "object" || Array.isArray(pointer)) return [];
    pointer = (pointer as Record<string, unknown>)[key];
  }
  return Array.isArray(pointer) ? pointer.map((item) => String(item)) : [];
}

function setNestedArrayValue(target: Record<string, unknown>, path: string, value: string[]): void {
  const parts = path.split(".");
  let pointer: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]!;
    const next = pointer[key];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      pointer[key] = {};
    }
    pointer = pointer[key] as Record<string, unknown>;
  }
  pointer[parts[parts.length - 1]!] = value;
}

function normalizeValue(path: string, value: string | string[]): string | number | boolean | string[] {
  if (["profile.chronicConditions", "profile.priorSeriousConditions"].includes(path)) {
    return Array.isArray(value)
      ? value.map((item) => String(item).trim()).filter(Boolean)
      : String(value).split(",").map((item) => item.trim()).filter(Boolean);
  }
  if (["profile.insurance.medishield", "profile.insurance.accidentPolicy", "profile.receivingCpfLife"].includes(path)) return String(value) === "true";
  if (path === "profile.insurance.rider") {
    if (typeof value === "boolean") return value ? "default" : "none";
    const normalized = Array.isArray(value) ? value[0] || "none" : String(value || "none");
    return normalized === "true" ? "default" : normalized === "false" ? "none" : normalized;
  }
  if (NUMERIC_FIELD_PATHS.has(path)) {
    const raw = Array.isArray(value) ? value[0] || 0 : value || 0;
    return parseFormattedNumber(raw);
  }
  return Array.isArray(value) ? value.join(", ") : value;
}

async function persist(): Promise<void> {
  if (!state) return;
  await saveState(state);
  render();
}

function exportJson(): void {
  if (!state) return;
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "retirement-planning-data.json";
  anchor.click();
  URL.revokeObjectURL(url);
}

function renderInsuranceEstimateWarning(profile: ProfileData): string {
  const usingDefault = !profile.insurance.shieldProvider || profile.insurance.shieldProvider === "public" || !profile.insurance.shieldPlan;
  if (!usingDefault) return "";
  return `
    <div class="rp-alert rp-alert-warning">
      <strong>Insurance estimate warning</strong>
      <div>These medical cost estimates use MediShield Life or public-baseline defaults. Update your actual shield plan and rider above for more accurate results.</div>
    </div>
  `;
}

function field(label: string, control: string, help = ""): string {
  return `
    <div class="rp-field">
      <label class="rp-field-label">
        <span>${label}</span>
        ${help ? `<button class="rp-field-hint" type="button" aria-label="${escapeAttr(help)}" data-tooltip="${escapeAttr(help)}">?</button>` : ""}
      </label>
      ${control}
    </div>
  `;
}

function numberInput(path: string, value: number): string {
  return `<input class="rp-input" type="text" inputmode="numeric" data-${path.startsWith("plan.") ? "plan" : "profile"}-field="${path}" value="${escapeAttr(formatEditableNumber(value ?? 0, path))}">`;
}

function select(path: string, current: string | number | boolean, entries: Array<[string, string]>): string {
  return `<select class="rp-select" data-${path.startsWith("plan.") ? "plan" : "profile"}-field="${path}">${entries.map(([value, label]) => `<option value="${value}" ${String(current) === String(value) ? "selected" : ""}>${label}</option>`).join("")}</select>`;
}

function searchableMultiSelect(path: string, current: string[], entries: Array<[string, string]> | Array<{ value: string; label: string; searchText?: string }>, help = ""): string {
  const hint = help ? ` title="${escapeAttr(help)}"` : "";
  const normalizedEntries = entries.map((item) => Array.isArray(item) ? { value: item[0], label: item[1], searchText: item[1].toLowerCase() } : item);
  const selected = normalizedEntries.filter((item) => current.includes(item.value));
  const chips = selected.length
    ? selected.map(({ value, label }) => `<span class="rp-token-chip">${escapeHtml(label)}<button type="button" class="rp-token-remove" data-token-remove="${path}" data-token-value="${escapeAttr(value)}" aria-label="Remove ${escapeAttr(label)}">×</button></span>`).join("")
    : `<span class="rp-token-empty">No conditions selected</span>`;
  return `
    <div class="rp-token-picker" data-multiselect-root="${path}"${hint}>
      <div class="rp-token-list">${chips}</div>
      <input class="rp-input rp-token-search" type="search" placeholder="Search conditions (for example: knee pain, sugar, memory)" data-multiselect-search="${path}">
      <div class="rp-token-options">
        ${normalizedEntries.map(({ value, label, searchText }) => `
          <label class="rp-token-option" data-token-option data-search-text="${escapeAttr(searchText || label.toLowerCase())}">
            <input type="checkbox" value="${escapeAttr(value)}" data-${path.startsWith("plan.") ? "plan" : "profile"}-field="${path}" ${current.includes(value) ? "checked" : ""}>
            <span data-token-label data-raw-label="${escapeAttr(label)}">${escapeHtml(label)}</span>
          </label>
        `).join("")}
      </div>
    </div>
  `;
}

function highlightSubstring(label: string, query: string): string {
  const lower = label.toLowerCase();
  const index = lower.indexOf(query.toLowerCase());
  if (index === -1) return escapeHtml(label);
  const before = escapeHtml(label.slice(0, index));
  const match = escapeHtml(label.slice(index, index + query.length));
  const after = escapeHtml(label.slice(index + query.length));
  return `${before}<mark>${match}</mark>${after}`;
}

function getFieldValue(input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string | string[] {
  if (input instanceof HTMLInputElement && input.type === "checkbox") {
    const field = input.dataset.profileField ?? input.dataset.planField;
    const root = field ? input.closest<HTMLElement>(`[data-multiselect-root="${field}"]`) : null;
    if (root && field) {
      return Array.from(root.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][data-${field.startsWith("plan.") ? "plan" : "profile"}-field="${field}"]:checked`)).map((item) => item.value);
    }
  }
  if (input instanceof HTMLSelectElement && input.multiple) {
    return Array.from(input.selectedOptions).map((option) => option.value);
  }
  return input.value;
}

function metric(label: string, value: string): string {
  return `<div class="rp-metric-pill"><span>${label}</span><strong>${value}</strong></div>`;
}

function formatInspectorDelta(value: number, unit: string): string {
  if (!Number.isFinite(value)) return "n/a";
  if (unit === "years") return `${value >= 0 ? "+" : ""}${value.toFixed(1)} years`;
  if (unit === "percent") return `${(value * 100).toFixed(0)}%`;
  if (unit === "currency") return currency.format(value);
  if (unit === "currency-monthly") return `${currency.format(value)}/m`;
  if (unit === "monthly-currency") return `${currency.format(value)}/m`;
  return String(value);
}

function lookupByAge(rows: CashflowRow[], age: number): CashflowRow | null {
  return rows.reduce<CashflowRow | null>((closest, row) => {
    if (!closest) return row;
    return Math.abs(row.age - age) < Math.abs(closest.age - age) ? row : closest;
  }, null);
}

function formatCell(column: string, value: CashflowRow[keyof CashflowRow]): string {
  if (typeof value === "boolean") return `<td>${value ? "Yes" : "No"}</td>`;
  if (column === "age" || column === "mortalityState") return `<td>${value}</td>`;
  if (column === "survival" && typeof value === "number") return `<td>${percent.format(value)}</td>`;
  if (typeof value === "number") {
    const classes = value < 0 ? "is-negative" : value > 0 ? "is-positive" : "";
    return `<td class="${classes}">${currency.format(value)}</td>`;
  }
  return `<td>${value ?? ""}</td>`;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeAttr(value: unknown): string {
  return escapeHtml(value).replaceAll('"', "&quot;");
}

function showToast(kind: UiToastState["kind"], message: string): void {
  activeToast = { kind, message };
  if (toastTimer) window.clearTimeout(toastTimer);
  renderToastIntoRoot();
  toastTimer = window.setTimeout(() => {
    activeToast = null;
    renderToastIntoRoot();
  }, 2000);
}

function highlightFields(paths: string[]): void {
  highlightedFieldPaths = new Set(paths);
  if (highlightTimer) window.clearTimeout(highlightTimer);
  render();
  highlightTimer = window.setTimeout(() => {
    highlightedFieldPaths.clear();
    render();
  }, 1800);
}

function paintTransientUi(): void {
  app.querySelectorAll<HTMLElement>("[data-profile-field],[data-plan-field]").forEach((input) => {
    const path = input.getAttribute("data-profile-field") || input.getAttribute("data-plan-field");
    const field = input.closest<HTMLElement>(".rp-field");
    if (!path || !field) return;
    field.classList.toggle("rp-field-flash", highlightedFieldPaths.has(path));
  });
}

function sanitizeLoadedState(currentState: AppState): void {
  const policyYear = getCurrentPolicyYear();
  currentState.profiles.forEach((profileRecord) => {
    // The ledger starts from this year. A profile saved in an earlier year would
    // otherwise keep measuring top-up room against that year's retirement sums.
    // A year far ahead is a mistake too, and the policy tables are walked year by year.
    if (!(profileRecord.profile.cpfCohortYear >= policyYear && profileRecord.profile.cpfCohortYear <= policyYear + 2)) profileRecord.profile.cpfCohortYear = policyYear;
    profileRecord.profile.insurance.rider = sanitizeRiderValue(profileRecord.profile.insurance.rider);
    profileRecord.profile.insurance.carePreference = sanitizeCarePreferenceValue(profileRecord.profile.insurance.carePreference);
  });
}

function sanitizeRiderValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "default" : "none";
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!normalized || normalized === "false") return "none";
  if (normalized === "true") return "default";
  return String(value ?? "none");
}

function sanitizeCarePreferenceValue(value: unknown): ProfileData["insurance"]["carePreference"] {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "public" || normalized === "mixed" || normalized === "private") return normalized;
  return "public";
}

async function copyTextWithFeedback(text: string, successMessage: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast("success", successMessage);
  } catch {
    showToast("error", "Clipboard access failed. Select the preview text and copy it manually.");
  }
}

function explainRecommendation(item: Recommendation): string {
  if (item.tag.includes("CPF")) return "This shifts more of the plan into guaranteed CPF income so monthly cashflow becomes less fragile.";
  if (item.tag.includes("Family")) return "This uses allowed family top-ups to improve the retiree's position while also improving tax efficiency.";
  if (item.tag.includes("Liquidity")) return "This keeps enough cash accessible so medical or living-cost shocks do not force a bad decision.";
  if (item.tag.includes("Lifestyle")) return "This turns discretionary spending into a deliberate choice instead of an invisible leak.";
  return "This is meant to improve the plan after CPF certainty and liquidity are addressed.";
}

function nextStepForRecommendation(item: Recommendation): string {
  if (item.tag.includes("CPF")) return "Log in to My CPF, check how much more you can still add to your Retirement Account (RA) before hitting the Enhanced Retirement Sum, then decide whether to top up now or in stages.";
  if (item.tag.includes("Family")) return "Call the family contributors, agree on support amounts, and confirm the top-up route.";
  if (item.tag.includes("Liquidity")) return "Set aside the emergency reserve in accessible cash before making longer-term commitments.";
  if (item.tag.includes("Lifestyle")) return "List the discretionary items worth preserving and cut the ones that do not matter.";
  if (item.tag.includes("Insurance")) return "Ask an insurer or adviser what hospital coverage is still available for your current conditions, what exclusions apply, and what annual premium you would pay before your next birthday.";
  return "Review the numbers with a planner and convert this recommendation into one concrete next action.";
}

function formatEditableNumber(value: number, path = ""): string {
  if (!Number.isFinite(value)) return "0";
  if (path === "profile.cpfCohortYear") return String(Math.trunc(value));
  return new Intl.NumberFormat("en-SG", { maximumFractionDigits: 0 }).format(value);
}

function parseFormattedNumber(value: string | number): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const cleaned = String(value).replace(/[^\d.-]/g, "");
  const parsed = Number(cleaned || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isGenericProfileName(name: string): boolean {
  return /^profile\s+\d+$/i.test(name.trim());
}

function getPersonLabel(name: string): string {
  if (isGenericProfileName(name)) return "You";
  return firstName(name);
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "You";
}

function getAgeFromBirthDate(birthDate: string): number {
  const date = new Date(birthDate);
  if (Number.isNaN(date.getTime())) return 0;
  const now = new Date();
  let age = now.getFullYear() - date.getFullYear();
  const monthDiff = now.getMonth() - date.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < date.getDate())) age -= 1;
  return Math.max(0, age);
}

function capitalize(value: string): string {
  return value ? value[0]!.toUpperCase() + value.slice(1) : value;
}

async function answerInlineQuestion(currentState: AppState, bundle: PlanBundle, question: string): Promise<string> {
  const mode = currentState.ui.aiMode;
  const prompt = `${buildHandoffPrompt(getActiveProfile(currentState), getActivePlan(currentState), bundle.result)}\n\nUser question: ${question}\n\nAnswer plainly for a Singapore retiree and supporting family.`;
  if (mode === "chatgpt" || mode === "claude" || mode === "off") {
    openHandoff(mode === "off" ? "claude" : mode, prompt);
    return "Opened this question in the selected AI handoff flow.";
  }
  if (mode === "browser") {
    return runBrowserAi(prompt);
  }
  if (mode === "api") {
    return runApiAi(prompt);
  }
  throw new Error("Select a supported AI mode.");
}

async function runBrowserAi(prompt: string): Promise<string> {
  const browserWindow = window as Window & { LanguageModel?: unknown; ai?: Record<string, unknown> };
  const ai = browserWindow.ai as Record<string, unknown> | undefined;
  const sessionFactory = typeof ai?.createTextSession === "function"
    ? ai.createTextSession
    : typeof (ai?.languageModel as { create?: unknown } | undefined)?.create === "function"
      ? (ai?.languageModel as { create: () => Promise<{ prompt: (input: string) => Promise<string>; destroy?: () => void }> }).create
      : typeof (browserWindow.LanguageModel as { create?: unknown } | undefined)?.create === "function"
        ? (browserWindow.LanguageModel as { create: () => Promise<{ prompt: (input: string) => Promise<string>; destroy?: () => void }> }).create
        : null;
  if (typeof ai?.prompt === "function") {
    return String(await (ai.prompt as (input: string) => Promise<string>)(prompt));
  }
  if (!sessionFactory) {
    throw new Error("Local Browser AI is not available in this browser. Use Claude or ChatGPT handoff.");
  }
  const session = await (sessionFactory as () => Promise<{ prompt: (input: string) => Promise<string>; destroy?: () => void }>)();
  try {
    return String(await session.prompt(prompt));
  } finally {
    session.destroy?.();
  }
}

function loadApiConfig(): ApiConfigState {
  try {
    const raw = window.localStorage.getItem("retirement-planning-ai-config-v1");
    if (!raw) return apiConfig;
    const parsed = JSON.parse(raw) as Partial<ApiConfigState>;
    return {
      endpoint: parsed.endpoint || apiConfig.endpoint,
      model: parsed.model || apiConfig.model,
      apiKey: parsed.apiKey || "",
    };
  } catch {
    return apiConfig;
  }
}

function saveApiConfig(next: ApiConfigState): void {
  window.localStorage.setItem("retirement-planning-ai-config-v1", JSON.stringify(next));
}

async function runApiAi(prompt: string): Promise<string> {
  if (!apiConfig.apiKey.trim()) {
    throw new Error("Add an API key in Bring Your Own API mode before asking a question.");
  }
  const response = await fetch(apiConfig.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiConfig.apiKey}`,
    },
    body: JSON.stringify({
      model: apiConfig.model,
      input: prompt,
    }),
  });
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`API request failed: ${response.status} ${errorText.slice(0, 180)}`);
  }
  const data = await response.json() as {
    output_text?: string;
    choices?: Array<{ message?: { content?: Array<{ text?: string }> | string } }>;
    output?: Array<{ content?: Array<{ text?: string }> }>;
  };
  const outputText = data.output_text
    || data.output?.flatMap((item) => item.content || []).map((item) => item.text || "").join("\n").trim()
    || data.choices?.flatMap((choice) => {
      const content = choice.message?.content;
      if (typeof content === "string") return [content];
      return (content || []).map((item) => item.text || "");
    }).join("\n").trim();
  if (!outputText) {
    throw new Error("The API responded without readable text output.");
  }
  return outputText;
}
