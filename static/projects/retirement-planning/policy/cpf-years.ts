import type { CpfPolicyResolution, CpfPolicySource } from "../types.js";

export interface CpfPolicyYear {
  brs: number;
  frs: number;
  ers: number;
  bhs: number;
  year?: number;
  sources?: CpfPolicySource[];
  note?: string;
}

export function getCurrentPolicyYear(): number {
  return new Date().getFullYear();
}

export const CPF_POLICY_SOURCES: Record<number, CpfPolicySource[]> = {
  2025: [
    {
      id: "cpf-retirement-sum-2025",
      label: "CPF retirement sum anchor",
      url: "https://www.cpf.gov.sg/member/infohub/educational-resources/what-is-the-cpf-retirement-sum",
    },
    {
      id: "cpf-life-2025",
      label: "CPF LIFE overview",
      url: "https://www.cpf.gov.sg/member/retirement-income/monthly-payouts/cpf-life",
    },
  ],
  2026: [
    {
      id: "cpf-retirement-sum-2026",
      label: "CPF retirement sum anchor",
      url: "https://www.cpf.gov.sg/member/infohub/educational-resources/what-is-the-cpf-retirement-sum",
    },
    {
      id: "cpf-life-2026",
      label: "CPF LIFE overview",
      url: "https://www.cpf.gov.sg/member/retirement-income/monthly-payouts/cpf-life",
    },
    {
      id: "cpf-payout-table-2026",
      label: "CPF Board: how much CPF payouts can I get every month (Standard Plan table)",
      url: "https://www.cpf.gov.sg/service/article/how-much-cpf-payouts-can-i-get-every-month",
    },
  ],
  2027: [
    {
      id: "cpf-retirement-sum-2027",
      label: "CPF retirement sum anchor",
      url: "https://www.cpf.gov.sg/member/infohub/educational-resources/what-is-the-cpf-retirement-sum",
    },
    {
      id: "cpf-bhs-2027",
      label: "CPF Board news release, 15 Dec 2026: Basic Healthcare Sum for 2027",
      url: "https://www.cpf.gov.sg/member/infohub/news/news-releases/cpf-interest-rates-from-1-january-to-31-march-2027-and-basic-healthcare-sum-for-2027",
    },
    {
      id: "cpf-payout-table-2026",
      label: "CPF Board: how much CPF payouts can I get every month (Standard Plan table)",
      url: "https://www.cpf.gov.sg/service/article/how-much-cpf-payouts-can-i-get-every-month",
    },
  ],
};

export const CPF_POLICY_BY_YEAR: Record<number, CpfPolicyYear> = {
  2025: { brs: 106500, frs: 213000, ers: 426000, bhs: 75500, year: 2025, sources: [...(CPF_POLICY_SOURCES[2025] ?? [])], note: "Published CPF retirement sum anchors used for current planning." },
  2026: { brs: 110200, frs: 220400, ers: 440800, bhs: 79000, year: 2026, sources: [...(CPF_POLICY_SOURCES[2026] ?? [])], note: "Published CPF retirement sums and Basic Healthcare Sum (BHS) for 2026." },
  // 2027 retirement sums were fixed in Budget 2022 (BRS up 3.5% a year to 2027; ERS is
  // 4x BRS since 2025). The 2027 BHS of $83,000 was announced on 15 Dec 2026.
  2027: { brs: 114100, frs: 228200, ers: 456400, bhs: 83000, year: 2027, sources: [...(CPF_POLICY_SOURCES[2027] ?? [])], note: "Published CPF retirement sums and Basic Healthcare Sum (BHS) for 2027." },
};

const GROWTH_ASSUMPTIONS = {
  brs: 1.0347,
  frs: 1.0347,
  ers: 1.0347,
  bhs: 1.0464,
} as const;

export function resolveCpfYear(year: number): CpfPolicyYear {
  const exactPolicy = CPF_POLICY_BY_YEAR[year];
  if (exactPolicy) {
    const sources = exactPolicy.sources ?? CPF_POLICY_SOURCES[year] ?? [];
    return { ...exactPolicy, year, sources: [...sources] };
  }
  const knownYears = Object.keys(CPF_POLICY_BY_YEAR).map(Number).sort((a, b) => a - b);
  const baseYear = knownYears.at(-1) ?? getCurrentPolicyYear();
  const basePolicy = CPF_POLICY_BY_YEAR[baseYear] ?? CPF_POLICY_BY_YEAR[getCurrentPolicyYear()] ?? Object.values(CPF_POLICY_BY_YEAR)[0];
  if (!basePolicy) {
    return { brs: 0, frs: 0, ers: 0, bhs: 0, year, sources: [], note: "No CPF policy anchors available." };
  }
  if (year <= baseYear) {
    const sources = basePolicy.sources ?? CPF_POLICY_SOURCES[baseYear] ?? [];
    return {
      ...basePolicy,
      year: baseYear,
      sources: [...sources],
      note: basePolicy.note ?? "Resolved from nearest available CPF policy year.",
    };
  }
  let current: CpfPolicyYear = { ...basePolicy };
  for (let currentYear = baseYear + 1; currentYear <= year; currentYear += 1) {
    current = {
      brs: roundCpf(current.brs * GROWTH_ASSUMPTIONS.brs),
      frs: roundCpf(current.frs * GROWTH_ASSUMPTIONS.frs),
      ers: roundCpf(current.ers * GROWTH_ASSUMPTIONS.ers),
      bhs: roundCpf(current.bhs * GROWTH_ASSUMPTIONS.bhs),
    };
  }
  return {
    ...current,
    year,
    sources: [...(basePolicy.sources ?? CPF_POLICY_SOURCES[baseYear] ?? [])],
    note: `Derived from ${baseYear} policy anchors using rounded annual growth assumptions.`,
  };
}

export function resolveCpfPolicyTrace(year: number): CpfPolicyResolution[] {
  const resolved = resolveCpfYear(year);
  return [
    {
      year: resolved.year ?? year,
      sourceIds: (resolved.sources ?? []).map((source) => source.id),
      note: resolved.note ?? "Resolved from CPF policy anchors.",
    },
  ];
}

function roundCpf(value: number): number {
  return Math.round(value / 100) * 100;
}

// Full Retirement Sum (called the Minimum Sum before 2016) for the year a member
// turned 55. It decides what must stay in the RA before Ordinary Account (OA) savings
// can be withdrawn, and it is fixed for the cohort.
const COHORT_FULL_RETIREMENT_SUM: Record<number, number> = {
  2009: 117000, 2010: 123000, 2011: 131000, 2012: 139000, 2013: 148000, 2014: 155000,
  2015: 161000, 2016: 161000, 2017: 166000, 2018: 171000, 2019: 176000, 2020: 181000,
  2021: 186000, 2022: 192000, 2023: 198800, 2024: 205800, 2025: 213000, 2026: 220400,
  2027: 228200,
};

export function cohortFullRetirementSum(birthYear: number): number {
  const year = birthYear + 55;
  const known = Object.keys(COHORT_FULL_RETIREMENT_SUM).map(Number).sort((a, b) => a - b);
  const first = known[0] ?? year;
  const last = known[known.length - 1] ?? year;
  if (year <= first) return COHORT_FULL_RETIREMENT_SUM[first] ?? 0;
  if (year >= last) return resolveCpfYear(year).frs;
  return COHORT_FULL_RETIREMENT_SUM[year] ?? resolveCpfYear(year).frs;
}
