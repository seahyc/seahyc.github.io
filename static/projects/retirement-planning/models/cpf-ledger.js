import { getCurrentPolicyYear, resolveCpfYear } from "../policy/cpf-years.js";
import { CPF_INTEREST, computeExtraInterest } from "../policy/cpf-interest.js";
import { CPF_LIFE_PLANS, isReceivingCpfLife, premiumBehindReceivedPayout } from "../policy/cpf-life-plans.js";
import { getCpfConstraints, retirementSavingsSetAside } from "../policy/cpf-validation.js";
import { CPF_LIFE_MAX_START_AGE, CPF_LIFE_MIN_START_AGE, calibrationFactor, cpfLifeStartPayout, getExactAge, payoutForYear, payoutFromLateInflow } from "./cpf-life.js";
import { normalizeFamilyTopups } from "./family-topups.js";
// One row per year from today. Row 0 is the coming twelve months, and `age` is the age
// at the start of that row. Payouts begin on the birthday chosen, which usually falls
// part-way through a row: that row gets the matching share of a year's payouts.
export function buildCpfLedger(profile, plan, mortalityYears = 35, familyRows = [], now = new Date(), 
// Rows from this index on make no yearly top-up from the member's own cash. The
// ledger does not see spending, so the cashflow model tells it when the cash is gone.
ownTopupsStopAtRow = Number.POSITIVE_INFINITY) {
    const baseYear = profile.cpfCohortYear || getCurrentPolicyYear();
    const exactAge = getExactAge(profile.birthDate, now);
    const ageNow = getAge(profile.birthDate, now);
    const startAge = Math.min(CPF_LIFE_MAX_START_AGE, Math.max(CPF_LIFE_MIN_START_AGE, plan.payoutStartAge, Math.min(CPF_LIFE_MAX_START_AGE, exactAge)));
    // A member already receiving payouts (see isReceivingCpfLife): the figure entered is
    // the payout being received, on the plan it was entered for, and payouts run from
    // today. The choice of plan and start age is closed for such a member.
    const alreadyReceiving = isReceivingCpfLife(profile, exactAge);
    // Counts against the ERS on top of the RA balance: the premium already paid.
    const setAsideBefore = alreadyReceiving ? retirementSavingsSetAside(profile, Math.max(0, profile.ra), now) - Math.max(0, profile.ra) : 0;
    const cpfPlan = alreadyReceiving ? (profile.observedCpfPlan || plan.cpfPlan) : plan.cpfPlan;
    const calibration = alreadyReceiving ? 1 : calibrationFactor(profile, now);
    const planConfig = CPF_LIFE_PLANS[cpfPlan];
    const startOffset = alreadyReceiving ? 0 : Math.max(0, startAge - exactAge);
    const isBasic = planConfig.type === "basic";
    const annuityShare = planConfig.annuityShare ?? 0.15;
    const oaFirst = plan.topupSource !== "cash";
    let bank = profile.bankCash;
    let oa = profile.oa;
    let sa = profile.sa;
    let ra = profile.ra;
    let ma = profile.ma;
    let cpfInvestments = profile.cpfInvestments;
    let started = false;
    let startRow = -1;
    let initialPayout = 0;
    let premiumAtStart = 0;
    // Total paid into CPF LIFE (the capital CPF guarantees to return as payouts or bequest).
    let premiumPaid = 0;
    // Standard and Escalating: premium not yet paid out, returned to beneficiaries on death.
    let premiumBalance = 0;
    // Basic: the part of the premium held back for payouts after 90.
    let annuityPremium = 0;
    let cumulativePayouts = 0;
    const rows = [];
    const policyTrace = [];
    for (let i = 0; i <= mortalityYears; i += 1) {
        const year = baseYear + i;
        const policyForYear = resolveCpfYear(year);
        if (!policyTrace.length || policyTrace[policyTrace.length - 1]?.year !== policyForYear.year) {
            policyTrace.push({
                year: policyForYear.year ?? year,
                sourceIds: (policyForYear.sources ?? []).map((source) => source.id),
                note: policyForYear.note ?? `Resolved CPF policy for ${year}.`,
            });
        }
        const age = ageNow + i;
        // Top-ups land at the start of the row. Room is measured against the Enhanced
        // Retirement Sum (ERS) of that year.
        // The member's own top-up takes the room first, so the amount chosen is the amount
        // moved; the family's top-up that year gets what room is left.
        let room = Math.max(0, policyForYear.ers - (started ? premiumPaid : ra + setAsideBefore));
        const ownRequested = Math.max(0, i === 0 ? (plan.oneOffTopup || 0) : (i < ownTopupsStopAtRow ? (plan.recurringTopupAnnual || 0) : 0));
        // A one-off top-up takes Ordinary Account (OA) money first: it earns 2.5% there
        // against 4% in the RA. Cash makes up the rest. "cash" keeps the OA untouched.
        const oaTransfer = i === 0 && oaFirst ? Math.min(room, Math.max(0, oa), ownRequested) : 0;
        const cashTopup = Math.min(room - oaTransfer, Math.max(0, bank), ownRequested - oaTransfer);
        const ownTopup = oaTransfer + cashTopup;
        room -= ownTopup;
        const familyRequested = familyRows.reduce((sum, row) => sum + (i < (row.activeYears || 0) ? (row.allowedTopup || 0) : 0), 0);
        const familyTopup = Math.min(room, familyRequested);
        const inflow = familyTopup + ownTopup;
        oa -= oaTransfer;
        bank = Math.max(0, bank - cashTopup);
        const extra = computeExtraInterest({ oa, ra, ma });
        const oaInterest = oa * CPF_INTEREST.oa + extra.allocations.oa;
        const saInterest = sa * CPF_INTEREST.ra;
        const maInterest = ma * CPF_INTEREST.ma + extra.allocations.ma;
        const cpfInvestmentGrowth = cpfInvestments * ((profile.cpfInvestmentReturnPct || CPF_INTEREST.cpfInvestments * 100) / 100);
        let raInterest = 0;
        let payoutMonthly = 0;
        let payoutAnnual = 0;
        if (!started && startOffset < i + 1) {
            // Payouts begin in this row, after `before` of a year.
            const before = Math.min(1, Math.max(0, startOffset - i));
            ra += inflow;
            const interestBefore = (ra * CPF_INTEREST.ra + extra.allocations.ra) * before;
            ra += interestBefore;
            raInterest = interestBefore;
            premiumAtStart = ra;
            premiumPaid = ra + setAsideBefore;
            // For a member already receiving payouts the premium already paid is not known:
            // the RA holds only what arrived since. Money moved in now buys a higher payout
            // on top of the one being received.
            initialPayout = alreadyReceiving
                ? profile.observedCpfPayout + payoutFromLateInflow(cpfPlan, inflow, Math.min(CPF_LIFE_MAX_START_AGE, exactAge), profile.sex)
                : cpfLifeStartPayout(cpfPlan, premiumAtStart, startAge, profile.sex, calibration);
            started = true;
            startRow = i;
            payoutMonthly = initialPayout;
            payoutAnnual = initialPayout * 12 * (1 - before);
            if (isBasic) {
                // A member already on the Basic plan paid the annuity part when payouts began;
                // only money arriving now has a share taken from it.
                const deducted = (alreadyReceiving ? inflow : premiumAtStart) * annuityShare;
                annuityPremium = alreadyReceiving ? premiumBehindReceivedPayout(profile) * annuityShare + deducted : deducted;
                const stays = premiumAtStart - deducted;
                const interestAfter = stays * CPF_INTEREST.ra * (1 - before);
                raInterest += interestAfter;
                ra = Math.max(0, stays + interestAfter - payoutAnnual);
            }
            else {
                premiumBalance = Math.max(0, premiumAtStart - payoutAnnual);
                ra = premiumBalance;
            }
        }
        else if (started) {
            if (inflow > 0) {
                // Money reaching the RA after payouts began buys a higher payout at once.
                const bump = payoutFromLateInflow(cpfPlan, inflow, Math.min(CPF_LIFE_MAX_START_AGE, age), profile.sex, calibration);
                const growth = cpfPlan === "escalating" ? Math.pow(1 + (planConfig.growth ?? 0.02), i - startRow) : 1;
                initialPayout += bump / growth;
                premiumPaid += inflow;
            }
            payoutMonthly = payoutForYear(initialPayout, cpfPlan, i - startRow, alreadyReceiving ? exactAge : startAge);
            payoutAnnual = payoutMonthly * 12;
            if (isBasic) {
                annuityPremium += inflow * annuityShare;
                const stays = ra + inflow * (1 - annuityShare);
                raInterest = stays * CPF_INTEREST.ra + extra.allocations.ra;
                const afterPayout = stays + raInterest - payoutAnnual;
                if (afterPayout < 0)
                    annuityPremium = Math.max(0, annuityPremium + afterPayout);
                ra = Math.max(0, afterPayout);
            }
            else {
                // The premium earns interest for the pool, not for the member: what the member's
                // beneficiaries get back is the premium less the payouts already made.
                premiumBalance = Math.max(0, premiumBalance + inflow - payoutAnnual);
                ra = premiumBalance;
            }
        }
        else {
            ra += inflow;
            raInterest = ra * CPF_INTEREST.ra + extra.allocations.ra;
            ra += raInterest;
        }
        oa += oaInterest;
        sa += saInterest;
        ma += maInterest;
        let maOverflow = 0;
        const maOverflowToRa = 0;
        let maOverflowToSa = 0;
        let maOverflowToOa = 0;
        if (ma > policyForYear.bhs) {
            maOverflow = ma - policyForYear.bhs;
            ma = policyForYear.bhs;
            if (age < 55) {
                const saRoom = Math.max(0, policyForYear.frs - sa);
                maOverflowToSa = Math.min(maOverflow, saRoom);
                sa += maOverflowToSa;
                maOverflowToOa = Math.max(0, maOverflow - maOverflowToSa);
                oa += maOverflowToOa;
            }
            else {
                maOverflowToOa = maOverflow;
                oa += maOverflowToOa;
            }
        }
        cumulativePayouts += payoutAnnual;
        cpfInvestments += cpfInvestmentGrowth;
        // What CPF LIFE and the RA would return to beneficiaries if the member died now.
        const premiumEquivalent = started ? (isBasic ? ra + annuityPremium : premiumBalance) : ra;
        rows.push({
            age,
            oa,
            sa,
            ra,
            ma,
            bank,
            cpfInvestments,
            familyTopup,
            ownTopup,
            oaTransfer,
            payoutMonthly,
            payoutAnnual,
            cumulativePayouts,
            premiumEquivalent,
            cpfLifePremium: started ? premiumPaid : 0,
            ers: policyForYear.ers,
            frs: policyForYear.frs,
            bhs: policyForYear.bhs,
            policyYear: policyForYear.year ?? year,
            policySourceIds: (policyForYear.sources ?? []).map((source) => source.id),
            policyNote: policyForYear.note,
            extraInterestTotal: extra.totalExtra,
            oaInterest,
            saInterest,
            raInterest,
            maInterest,
            maOverflow,
            maOverflowToRa,
            maOverflowToSa,
            maOverflowToOa,
            payoutDeductionAnnual: payoutAnnual,
            raPayoutDeduction: payoutAnnual,
        });
    }
    // First payout (before any later top-ups), the premium behind it, and how far the
    // member's own CPF figure moved the model.
    const firstPayout = startRow >= 0 ? (rows[startRow]?.payoutMonthly ?? 0) : 0;
    return { initialPayout: firstPayout, premiumAtStart, startAge, calibration, alreadyReceiving, rows, policyTrace };
}
// First monthly CPF LIFE payout for this profile and plan, with every top-up the plan
// makes before the start age counted in.
export function computeCpfLifeInitial(profile, plan, now = new Date()) {
    const constraints = getCpfConstraints(profile, plan);
    const familyTopups = normalizeFamilyTopups(profile, plan, constraints.remainingErsRoom);
    const horizon = Math.max(1, Math.ceil(CPF_LIFE_MAX_START_AGE - getExactAge(profile.birthDate, now)) + 1);
    return buildCpfLedger(profile, plan, horizon, familyTopups, now).initialPayout;
}
function getAge(birthDate, now = new Date()) {
    const birth = new Date(birthDate);
    let age = now.getFullYear() - birth.getFullYear();
    const monthDiff = now.getMonth() - birth.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate()))
        age -= 1;
    return age;
}
