import assert from 'node:assert/strict';
import test from 'node:test';

import {
  estimateSimpleDashboard,
  estimateSimpleEarningsPeriod,
} from '../src/domain/simple-earnings.ts';

import { confirmSimplePeriodBase } from '../src/domain/simple-period-base.ts';

const rate = {
  effectiveFrom: '2026-01-01',
  unit: 'monthly',
  agreement: 'fixed_net',
  netMinorUnits: 4_500_000,
  grossMinorUnits: 6_750_000,
  weeklyMinutes: 2700,
  paidMonthlyMinutes: 13_500,
};
const employment = {
  birthDate: '1980-01-01',
  startedOn: '2016-07-01',
  leaveBalanceAsOf: '2026-01-01',
  remainingAnnualLeaveDays: 10,
  annualLeaveDaysOverride: null,
};
const profile = { employment, rates: [rate] };
const input = {
  profile,
  overtime: [],
  leave: [],
  holidayPolicy: null,
  deductionPolicy: null,
};
const severance = {
  qualifyingServiceConfirmed: true,
  termination: 'hypothetical',
  monthlyBenefitsMinorUnits: 0,
  compensationDaysPerYear: 30,
};

function period(changes = {}, key = '2026-07', day = 1) {
  return estimateSimpleEarningsPeriod({ ...input, ...changes }, key, day);
}

function overtime(id, date, kind, minutes) {
  return { id, date, kind, minutes };
}

function leave(id, date, kind, unpaidMinutes = null) {
  return { id, date, kind, unpaidMinutes };
}

test('full monthly base needs no attendance records or unrelated policies', () => {
  const result = period();
  assert.equal(result.status, 'estimated');
  assert.deepEqual(result.total, { netMinorUnits: 4_500_000, grossMinorUnits: 6_750_000 });
  assert.equal(result.currency, 'TRY');
  assert.equal(result.basis, 'full_period_known_rates_not_payroll');
});

test('base plus two overtime types minus unpaid leave exactly once', () => {
  const result = period({
    overtime: [
      overtime('a', '2026-07-02', 'extra', 480),
      overtime('b', '2026-07-03', 'holiday', 240),
    ],
    leave: [
      leave('c', '2026-07-04', 'unpaid', 480),
      leave('d', '2026-07-05', 'annual'),
      leave('e', '2026-07-06', 'paid_other'),
    ],
    holidayPolicy: 'double_additional',
    deductionPolicy: 'confirmed_paid_minutes',
  });
  assert.deepEqual(result.extra, { netMinorUnits: 240_000, grossMinorUnits: 360_000 });
  assert.deepEqual(result.holiday, { netMinorUnits: 160_000, grossMinorUnits: 240_000 });
  assert.deepEqual(result.unpaidDeduction, {
    netMinorUnits: 160_000,
    grossMinorUnits: 240_000,
  });
  assert.deepEqual(result.total, { netMinorUnits: 4_740_000, grossMinorUnits: 7_110_000 });
});

test('holiday paid base is not duplicated and unpaid policy must be confirmed', () => {
  const rows = [overtime('a', '2026-07-02', 'holiday', 480)];
  assert.equal(period({ overtime: rows }).reason, 'holiday_policy');
  assert.equal(
    period({ overtime: rows, holidayPolicy: 'double_total_base_paid' }).total.netMinorUnits,
    4_660_000,
  );
  assert.equal(
    period({ leave: [leave('b', '2026-07-03', 'unpaid', 480)] }).reason,
    'deduction_policy',
  );
});

test('hourly base uses confirmed full paid minutes and unpaid minutes are subtracted once', () => {
  const hourly = { ...rate, unit: 'hourly', netMinorUnits: 20_000, grossMinorUnits: 30_000 };
  const source = { ...profile, rates: [hourly] };
  const result = period({
    profile: source,
    leave: [leave('a', '2026-07-03', 'unpaid', 480)],
    deductionPolicy: 'confirmed_paid_minutes',
  });
  assert.equal(result.total.netMinorUnits, 4_340_000);
  assert.equal(
    period({ profile: { ...source, rates: [{ ...hourly, paidMonthlyMinutes: null }] } }).reason,
    'missing_paid_hours',
  );
});

test('monthly base without divisor estimates adjustments using the 225-hour fallback', () => {
  const source = { ...profile, rates: [{ ...rate, paidMonthlyMinutes: null }] };
  assert.equal(period({ profile: source }).total.netMinorUnits, 4_500_000);
  assert.equal(
    period({ profile: source, overtime: [overtime('a', '2026-07-02', 'extra', 60)] }).total
      .netMinorUnits,
    4_530_000,
  );
});

test('26 to 25 boundaries attribute explicit records to exactly one period', () => {
  const changes = {
    overtime: [
      overtime('a', '2026-07-25', 'extra', 60),
      overtime('b', '2026-07-26', 'extra', 60),
      overtime('c', '2026-08-25', 'extra', 60),
      overtime('d', '2026-08-26', 'extra', 60),
    ],
  };
  assert.equal(period(changes, '2026-06', 26).extra.netMinorUnits, 30_000);
  assert.equal(period(changes, '2026-07', 26).extra.netMinorUnits, 60_000);
  assert.equal(period(changes, '2026-08', 26).extra.netMinorUnits, 30_000);
});

test('raise on period start changes only subsequent full periods', () => {
  const source = {
    ...profile,
    rates: [rate, { ...rate, effectiveFrom: '2026-07-26', netMinorUnits: 5_000_000 }],
  };
  assert.equal(period({ profile: source }, '2026-06', 26).total.netMinorUnits, 4_500_000);
  assert.equal(period({ profile: source }, '2026-07', 26).total.netMinorUnits, 5_000_000);
  assert.equal(period({ profile: source }).total.netMinorUnits, 4_596_774);
});

test('partial employment and unknown opening rates never invent a full salary', () => {
  const source = {
    employment: { ...employment, startedOn: '2026-07-15', leaveBalanceAsOf: '2026-07-15' },
    rates: [{ ...rate, effectiveFrom: '2026-07-15' }],
  };
  assert.equal(period({ profile: source }).total.netMinorUnits, 2_467_742);
  assert.equal(period({}, '2025-12').reason, 'missing_rate');
});

test('same day whole leave and overtime require review', () => {
  assert.equal(
    period({
      overtime: [overtime('a', '2026-07-02', 'extra', 60)],
      leave: [leave('b', '2026-07-02', 'annual')],
    }).reason,
    'leave_overtime_conflict',
  );
});

test('deduction cannot exceed full base even if overtime would hide the deficit', () => {
  const source = { ...profile, rates: [{ ...rate, paidMonthlyMinutes: 60 }] };
  assert.equal(
    period({
      profile: source,
      overtime: [overtime('a', '2026-07-02', 'extra', 60)],
      leave: [leave('b', '2026-07-03', 'unpaid', 120)],
      deductionPolicy: 'confirmed_paid_minutes',
    }).reason,
    'deduction_exceeds_base',
  );
});

test('dashboard uses current civil period and keeps severance outside earnings', () => {
  const report = estimateSimpleDashboard(input, '2026-07-25', 26, true, severance);
  assert.equal(report.earnings.periodKey, '2026-06');
  assert.equal(report.earnings.total.netMinorUnits, 4_500_000);
  assert.equal(report.annualLeave.remainingDays, 30);
  assert.equal(report.severance.status, 'estimated');
  assert.ok(report.severance.grossMinorUnits > report.earnings.total.grossMinorUnits);
  assert.deepEqual(estimateSimpleDashboard(input, '2026-07-25', 26, true, severance), report);
});

test('unknown leave service or severance benefits never hide valid wage estimate', () => {
  const report = estimateSimpleDashboard(input, '2026-07-25', 1, false, {
    ...severance,
    monthlyBenefitsMinorUnits: null,
  });
  assert.equal(report.earnings.status, 'estimated');
  assert.equal(report.annualLeave.reason, 'service_history');
  assert.equal(report.severance.reason, 'benefits');
});

test('unpaid leave blocks uncertain service but not a valid salary deduction', () => {
  const source = {
    ...input,
    leave: [leave('a', '2026-07-03', 'unpaid', 480)],
    deductionPolicy: 'confirmed_paid_minutes',
  };
  const report = estimateSimpleDashboard(source, '2026-07-25', 1, true, severance, '2026-07');
  assert.equal(report.earnings.total.netMinorUnits, 4_340_000);
  assert.equal(report.annualLeave.reason, 'service_history');
  assert.equal(report.severance.reason, 'service_history');
});

test('malformed source and out of range combined amount fail closed', () => {
  const a = overtime('a', '2026-07-02', 'extra', 60);
  assert.throws(() => period({ overtime: [a, a] }), /DUPLICATE_OVERTIME_ENTRY/);
  const high = {
    ...profile,
    rates: [{ ...rate, netMinorUnits: 900_000_000_000, grossMinorUnits: 900_000_000_000 }],
  };
  assert.equal(
    period({ profile: high, overtime: [overtime('a', '2026-07-02', 'extra', 1440)] }).reason,
    'amount_out_of_range',
  );
});

test('new hire hourly and daily first period uses only planned days from employment start', () => {
  const source = {
    employment: { ...employment, startedOn: '2026-07-15', leaveBalanceAsOf: '2026-07-15' },
    rates: [
      {
        ...rate,
        effectiveFrom: '2026-07-15',
        unit: 'hourly',
        netMinorUnits: 20000,
        grossMinorUnits: 30000,
        paidMonthlyMinutes: null,
      },
    ],
  };
  const dailyMinutes = Object.fromEntries(
    Array.from({ length: 31 }, (_, i) => ['2026-07-' + String(i + 1).padStart(2, '0'), 420]),
  );
  const plan = { periodKey: '2026-07', startDay: 1, dailyMinutes, totalMinutes: 31 * 420 };
  const hourly = estimateSimpleEarningsPeriod(
    { ...input, profile: source },
    '2026-07',
    1,
    plan,
  );
  assert.equal(hourly.basis, 'planned_partial_employment_not_payroll');
  assert.equal(hourly.base.netMinorUnits, 17 * 7 * 20000);
  const daily = {
    ...source,
    rates: [{ ...source.rates[0], unit: 'daily', paidDailyMinutes: 450 }],
  };
  const report = estimateSimpleEarningsPeriod({ ...input, profile: daily }, '2026-07', 1, plan);
  assert.equal(report.basis, 'planned_partial_employment_not_payroll');
  assert.equal(report.base.netMinorUnits, 17 * 20000);
  assert.equal(
    estimateSimpleEarningsPeriod({ ...input, profile: daily }, '2026-07', 1, {
      ...plan,
      totalMinutes: 1,
    }).reason,
    'amount_out_of_range',
  );
  const confirmed = confirmSimplePeriodBase(source, '2026-07', 1, {
    netMinorUnits: 100000,
    grossMinorUnits: 150000,
    paidMinutes: 600,
  });
  assert.equal(
    estimateSimpleEarningsPeriod(
      { ...input, profile: source, confirmedBases: [confirmed] },
      '2026-07',
      1,
      plan,
    ).base.netMinorUnits,
    100000,
  );
});

test('first known rate mid-period never invents the opening wage but permits a confirmed base', () => {
  const source = {
    employment: { ...employment, leaveBalanceAsOf: '2026-07-15' },
    rates: [{ ...rate, effectiveFrom: '2026-07-15' }],
  };
  assert.equal(period({ profile: source }).total.netMinorUnits, 2_467_742);
  const confirmed = confirmSimplePeriodBase(source, '2026-07', 1, {
    netMinorUnits: 4200000,
    grossMinorUnits: 6300000,
    paidMinutes: 12000,
  });
  assert.equal(
    period({ profile: source, confirmedBases: [confirmed] }).base.netMinorUnits,
    4200000,
  );
  assert.equal(
    period({
      profile: source,
      confirmedBases: [confirmed],
      overtime: [overtime('old', '2026-07-14', 'extra', 60)],
    }).reason,
    'missing_rate',
  );
  assert.equal(
    period({
      profile: { ...source, rates: [{ ...source.rates[0], effectiveFrom: '2026-07-14' }] },
      confirmedBases: [confirmed],
    }).total.netMinorUnits,
    2_612_903,
  );
  assert.equal(
    period({ profile: source, confirmedBases: [confirmed] }, '2026-06').reason,
    'missing_rate',
  );
});

test('transition automatically weights monthly rates by the current or recorded shift plan', () => {
  const dailyMinutes = Object.fromEntries(
    Array.from({ length: 31 }, (_, i) => [
      '2026-07-' + String(i + 1).padStart(2, '0'),
      i < 14 ? 420 : 0,
    ]),
  );
  const plan = { periodKey: '2026-07', startDay: 1, dailyMinutes, totalMinutes: 14 * 420 };
  const source = {
    ...profile,
    rates: [
      rate,
      {
        ...rate,
        effectiveFrom: '2026-07-15',
        netMinorUnits: 5_400_000,
        grossMinorUnits: 8_100_000,
      },
    ],
  };
  const result = estimateSimpleEarningsPeriod(
    { ...input, profile: source },
    '2026-07',
    1,
    plan,
  );
  assert.equal(result.basis, 'automatic_transition_not_payroll');
  assert.equal(result.total.netMinorUnits, 4_500_000);
});

test('mixed hourly and daily rates estimate from plan without a mandatory confirmation', () => {
  const dailyMinutes = Object.fromEntries(
    Array.from({ length: 31 }, (_, i) => ['2026-07-' + String(i + 1).padStart(2, '0'), 420]),
  );
  const plan = { periodKey: '2026-07', startDay: 1, dailyMinutes, totalMinutes: 31 * 420 };
  const source = {
    ...profile,
    rates: [
      {
        ...rate,
        unit: 'hourly',
        netMinorUnits: 20000,
        grossMinorUnits: 30000,
        paidMonthlyMinutes: null,
      },
      {
        ...rate,
        effectiveFrom: '2026-07-15',
        unit: 'daily',
        netMinorUnits: 150000,
        grossMinorUnits: 220000,
        paidMonthlyMinutes: null,
        paidDailyMinutes: 420,
      },
    ],
  };
  const result = estimateSimpleEarningsPeriod(
    { ...input, profile: source },
    '2026-07',
    1,
    plan,
  );
  assert.equal(result.basis, 'automatic_transition_not_payroll');
  assert.equal(result.total.netMinorUnits, 14 * 7 * 20000 + 17 * 150000);
});
