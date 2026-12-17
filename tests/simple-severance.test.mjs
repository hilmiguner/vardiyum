import assert from 'node:assert/strict';
import test from 'node:test';

import { estimateSimpleSeverance } from '../src/domain/simple-severance.ts';

const rate = {
  effectiveFrom: '2025-01-01',
  unit: 'monthly',
  agreement: 'gross_based',
  netMinorUnits: 3_000_000,
  grossMinorUnits: 4_000_000,
  weeklyMinutes: 2700,
  paidMonthlyMinutes: 13_500,
};
const profile = {
  employment: {
    birthDate: '1980-01-01',
    startedOn: '2016-07-01',
    leaveBalanceAsOf: '2025-01-01',
    remainingAnnualLeaveDays: 10,
    annualLeaveDaysOverride: null,
  },
  rates: [rate],
};
const input = {
  asOf: '2026-07-01',
  qualifyingServiceConfirmed: true,
  termination: 'hypothetical',
  monthlyBenefitsMinorUnits: 500_000,
  compensationDaysPerYear: 30,
};

function estimate(changes = {}, source = profile) {
  return estimateSimpleSeverance(source, { ...input, ...changes });
}

test('exact full anniversaries use last dressed gross and not historical net', () => {
  const result = estimate();
  assert.equal(result.completedYears, 10);
  assert.equal(result.partialDays, 0);
  assert.equal(result.grossMinorUnits, 45_000_000);
  assert.equal(result.basis, 'conditional_gross_not_entitlement');
});

test('official half-year caps apply on the termination civil date', () => {
  const high = {
    ...profile,
    rates: [{ ...rate, grossMinorUnits: 10_000_000 }],
  };
  assert.equal(estimate({ asOf: '2026-06-30' }, high).annualCapMinorUnits, 6_494_877);
  const july = estimate({}, high);
  assert.equal(july.annualCapMinorUnits, 7_372_987);
  assert.equal(july.grossMinorUnits, 73_729_870);
});

test('unknown future or earlier cap never reuses a stale amount', () => {
  assert.deepEqual(estimate({ asOf: '2027-01-01' }), { status: 'blocked', reason: 'cap' });
  assert.equal(estimate({ asOf: '2025-12-31' }).reason, 'cap');
});

test('partial year uses actual anniversary interval and rounds once', () => {
  const result = estimate({ asOf: '2026-07-02' });
  assert.equal(result.partialDays, 1);
  assert.equal(result.partialYearDays, 365);
  assert.equal(result.grossMinorUnits, 45_012_329);
});

test('minimum service requires a full anniversary', () => {
  const source = {
    ...profile,
    employment: {
      ...profile.employment,
      startedOn: '2025-07-01',
      leaveBalanceAsOf: '2025-07-01',
    },
    rates: [{ ...rate, effectiveFrom: '2025-07-01' }],
  };
  assert.equal(estimate({ asOf: '2026-06-30' }, source).reason, 'under_one_year');
  assert.equal(estimate({}, source).grossMinorUnits, 4_500_000);
});

test('unknown service or nonqualifying termination never gives a guaranteed payment', () => {
  assert.equal(estimate({ qualifyingServiceConfirmed: false }).reason, 'service_history');
  assert.deepEqual(estimate({ termination: 'not_qualifying' }), {
    status: 'not_eligible',
    reason: 'termination',
  });
});

test('benefits must be known including an explicit zero', () => {
  assert.equal(estimate({ monthlyBenefitsMinorUnits: null }).reason, 'benefits');
  assert.equal(estimate({ monthlyBenefitsMinorUnits: 0 }).grossMinorUnits, 40_000_000);
});

test('dated raises apply on their effective date only', () => {
  const source = {
    ...profile,
    rates: [rate, { ...rate, effectiveFrom: '2026-07-01', grossMinorUnits: 5_000_000 }],
  };
  assert.equal(estimate({}, source).grossMinorUnits, 55_000_000);
  assert.equal(
    estimate({ asOf: '2026-06-30' }, source).dressedMonthlyGrossMinorUnits,
    4_500_000,
  );
});

test('hourly rate requires confirmed paid monthly minutes', () => {
  const hourly = {
    ...rate,
    unit: 'hourly',
    netMinorUnits: 15_000,
    grossMinorUnits: 20_000,
  };
  assert.equal(estimate({}, { ...profile, rates: [hourly] }).grossMinorUnits, 50_000_000);
  assert.equal(
    estimate({}, { ...profile, rates: [{ ...hourly, paidMonthlyMinutes: null }] }).reason,
    'missing_paid_hours',
  );
});

test('more generous contractual days remain subject to annual cap', () => {
  assert.equal(estimate({ compensationDaysPerYear: 40 }).grossMinorUnits, 60_000_000);
  assert.equal(estimate({ compensationDaysPerYear: 60 }).grossMinorUnits, 73_729_870);
});

test('invalid inputs and monetary overflow fail closed', () => {
  assert.throws(() => estimate({ monthlyBenefitsMinorUnits: -1 }), /INVALID_SEVERANCE_MONEY/);
  assert.throws(() => estimate({ compensationDaysPerYear: 29 }), /INVALID_SEVERANCE_DAYS/);
  assert.throws(() => estimate({ asOf: '2026-02-30' }), /INVALID_DATE/);
  assert.throws(() => estimate({ asOf: '2015-01-01' }), /SEVERANCE_BEFORE_EMPLOYMENT/);
  assert.throws(
    () => estimate({ monthlyBenefitsMinorUnits: 1_000_000_000_000 }),
    /SEVERANCE_OVERFLOW/,
  );
});

test('fixed daily gross severance uses thirty daily wages plus monthly benefits, not planned shifts', () => {
  const daily = {
    ...rate,
    unit: 'daily',
    netMinorUnits: 100000,
    grossMinorUnits: 150000,
    paidMonthlyMinutes: null,
    paidDailyMinutes: 450,
  };
  const source = { ...profile, rates: [daily] };
  const result = estimate({}, source);
  assert.equal(result.dressedMonthlyGrossMinorUnits, 5000000);
  assert.equal(result.grossMinorUnits, 50000000);
  assert.equal(estimate({ compensationDaysPerYear: 60 }, source).grossMinorUnits, 73729870);
  assert.equal(estimate({ monthlyBenefitsMinorUnits: null }, source).reason, 'benefits');
});

test('unknown gross and unknown hire date never become a severance entitlement estimate', () => {
  const unknownGross = {
    ...profile,
    rates: [{ ...rate, grossMinorUnits: rate.netMinorUnits, grossKnown: false }],
  };
  assert.equal(estimate({}, unknownGross).reason, 'missing_gross');
  const unknownStart = {
    ...profile,
    employment: { ...profile.employment, startedOnKnown: false, birthDate: null },
  };
  assert.equal(estimate({}, unknownStart).reason, 'service_history');
});
