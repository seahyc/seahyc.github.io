# Retirement Planning Data

This directory holds locally bundled source data used by the retirement planning tool.

## Files

- `insurance-db.js`: normalized local insurance/scheme database used at runtime.
- `sources/`: downloaded official source documents and pages.

## Refreshing source documents

Run:

```bash
node scripts/refresh-retirement-planning-data.mjs
```

This downloads the source manifest declared in `insurance-db.js` into `data/sources/` so the browser app can remain local-first while still preserving a source trail for future rule updates.

## CPF LIFE payout figures

The payout model in `policy/cpf-life-plans.ts` is fitted to the CPF Board's own table in
[How much CPF payouts can I get every month?](https://www.cpf.gov.sg/service/article/how-much-cpf-payouts-can-i-get-every-month)
(read 23 Dec 2026). That table covers men on the Standard plan. It is read as premium at
the start age against monthly payout, because the premium on the day payouts start is
what sets the payout, not the balance at 55.

Three things in the model are estimates, because the CPF Board does not publish them as
tables: payouts for women (about 7% lower), the Escalating plan's first payout (about 20%
below Standard, per the CPF Board) and the Basic plan's (about 9% below). A member's own
figure from the CPF app, entered in the profile, rescales all of them.

When the CPF Board updates the table (it does so about once a year), update
`CPF_STANDARD_MALE_TABLE`, refit `STANDARD_MALE_FIT`, and run
`npm run verify:retirement-planning`, which checks the fit against every row. The yearly
retirement sums and Basic Healthcare Sum live in `policy/cpf-years.ts`.
