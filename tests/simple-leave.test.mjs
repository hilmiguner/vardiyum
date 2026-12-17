import assert from 'node:assert/strict';
import test from 'node:test';

import {
  annualEntitlementDays,
  displayedAnnualLeaveBalance,
  estimateAnnualLeaveBalance,
  estimateSimpleLeaveDeduction,
} from '../src/domain/simple-leave.ts';

const employment = {
  birthDate: '1980-06-15',
  startedOn: '2020-06-15',
  leaveBalanceAsOf: '2025-06-15',
  remainingAnnualLeaveDays: 10,
  annualLeaveDaysOverride: null,
};
const rate = {
  effectiveFrom: '2025-01-01',
  unit: 'monthly',
  agreement: 'fixed_net',
  netMinorUnits: 4_500_000,
  grossMinorUnits: 6_750_000,
  weeklyMinutes: 2700,
  paidMonthlyMinutes: 13_500,
};
const profile = { employment, rates: [rate] };

function leave(id, date, kind = 'annual', unpaidMinutes = null) {
  return { id, date, kind, unpaidMinutes };
}

function balance(rows = [], date = '2026-06-15', source = employment, confirmed = true) {
  return estimateAnnualLeaveBalance(source, rows, date, confirmed);
}

function deduction(rows, policy = 'confirmed_paid_minutes', source = profile) {
  return estimateSimpleLeaveDeduction(source, '2026-06', 1, rows, policy);
}

test('statutory estimate boundaries and age floor never reduce a better override', () => {
  assert.equal(annualEntitlementDays(1, 40, null), 14);
  assert.equal(annualEntitlementDays(5, 49, null), 14);
  assert.equal(annualEntitlementDays(6, 49, null), 20);
  assert.equal(annualEntitlementDays(14, 49, null), 20);
  assert.equal(annualEntitlementDays(15, 49, null), 26);
  assert.equal(annualEntitlementDays(1, 50, null), 20);
  assert.equal(annualEntitlementDays(1, 18, null), 20);
  assert.equal(annualEntitlementDays(1, 19, null), 14);
  assert.equal(annualEntitlementDays(15, 50, 14), 26);
  assert.equal(annualEntitlementDays(1, 40, 30), 30);
});

test('first grant is at the service anniversary, never January 1', () => {
  const source = {
    ...employment,
    startedOn: '2025-06-15',
    leaveBalanceAsOf: '2025-06-15',
    remainingAnnualLeaveDays: 0,
  };
  assert.equal(balance([], '2026-06-14', source).remainingDays, 0);
  assert.equal(balance([], '2026-06-15', source).remainingDays, 14);
});

test('opening snapshot is inclusive, repeat launch and offline catch-up are deterministic', () => {
  const rows = [leave('old', '2025-06-15'), leave('new', '2026-06-15')];
  const result = balance(rows, '2027-06-15');
  assert.equal(result.accruedDays, 40);
  assert.equal(result.usedDays, 1);
  assert.equal(result.remainingDays, 49);
  assert.deepEqual(balance(rows, '2027-06-15'), result);
  assert.equal(employment.remainingAnnualLeaveDays, 10);
});

test('age 50 on entitlement day raises the minimum', () => {
  const source = {
    ...employment,
    birthDate: '1976-06-15',
    startedOn: '2024-06-15',
  };
  assert.equal(balance([], '2026-06-15', source).accruedDays, 20);
});

test('February 29 non-leap anniversary convention is explicit', () => {
  const source = {
    ...employment,
    startedOn: '2024-02-29',
    leaveBalanceAsOf: '2024-02-29',
    birthDate: '1980-02-29',
  };
  assert.equal(balance([], '2025-02-27', source).accruedDays, 0);
  assert.equal(balance([], '2025-02-28', source).accruedDays, 14);
});

test('only charged annual days reduce balance; future leave does not reduce today', () => {
  const rows = [
    leave('a', '2026-06-01'),
    leave('b', '2026-06-02', 'paid_other'),
    leave('c', '2026-07-01'),
  ];
  assert.equal(balance(rows).remainingDays, 29);
  assert.deepEqual(deduction(rows, null), {
    status: 'estimated',
    netMinorUnits: 0,
    grossMinorUnits: 0,
  });
});

test('unknown service and unpaid absence block accrual rather than invent service', () => {
  assert.deepEqual(balance([], '2026-06-15', employment, false), {
    status: 'blocked',
    reason: 'service_history',
  });
  assert.equal(balance([leave('a', '2026-06-01', 'unpaid', 480)]).reason, 'service_history');
  assert.equal(balance([], '2025-06-14').reason, 'before_opening_balance');
});

test('later accrual cannot retrospectively cover an unsupported negative balance', () => {
  const source = { ...employment, remainingAnnualLeaveDays: 0 };
  assert.equal(
    balance([leave('a', '2026-06-14')], '2026-06-15', source).reason,
    'insufficient_days',
  );
});

test('unpaid deductions use confirmed monthly minutes and exact known net/gross', () => {
  const rows = [leave('a', '2026-06-01', 'unpaid', 480)];
  assert.deepEqual(deduction(rows), {
    status: 'estimated',
    netMinorUnits: 160_000,
    grossMinorUnits: 240_000,
  });
  assert.equal(deduction(rows, null).reason, 'deduction_policy');
  assert.equal(
    deduction(rows, 'confirmed_paid_minutes', {
      ...profile,
      rates: [{ ...rate, paidMonthlyMinutes: null }],
    }).reason,
    'missing_paid_hours',
  );
});

test('hourly deduction uses the dated rate and exact custom period boundaries', () => {
  const hourly = { ...rate, unit: 'hourly', netMinorUnits: 20_000, grossMinorUnits: 30_000 };
  const source = {
    ...profile,
    rates: [
      hourly,
      {
        ...hourly,
        effectiveFrom: '2026-07-01',
        netMinorUnits: 24_000,
        grossMinorUnits: 36_000,
      },
    ],
  };
  const rows = [
    leave('a', '2026-06-25', 'unpaid', 60),
    leave('b', '2026-06-26', 'unpaid', 60),
    leave('c', '2026-07-25', 'unpaid', 60),
    leave('d', '2026-07-26', 'unpaid', 60),
  ];
  const result = estimateSimpleLeaveDeduction(
    source,
    '2026-06',
    26,
    rows,
    'confirmed_paid_minutes',
  );
  assert.equal(result.netMinorUnits, 44_000);
  assert.equal(result.grossMinorUnits, 66_000);
});

test('missing historical rate blocks deductions', () => {
  const rows = [leave('a', '2024-06-01', 'unpaid', 60)];
  assert.equal(
    estimateSimpleLeaveDeduction(profile, '2024-06', 1, rows, 'confirmed_paid_minutes').reason,
    'missing_rate',
  );
});

test('invalid dates, duplicate days or ids and contradictory paid minutes are rejected', () => {
  const a = leave('a', '2026-06-01');
  assert.throws(() => balance([a, a]), /DUPLICATE_LEAVE/);
  assert.throws(() => balance([a, leave('b', a.date, 'paid_other')]), /DUPLICATE_LEAVE/);
  assert.throws(() => balance([leave('a', '2026-06-31')]), /INVALID_DATE/);
  assert.throws(() => balance([leave('a', '2019-06-01')]), /LEAVE_BEFORE_EMPLOYMENT/);
  assert.throws(
    () => deduction([leave('a', '2026-06-01', 'unpaid', 0)]),
    /INVALID_UNPAID_MINUTES/,
  );
  assert.throws(
    () => deduction([leave('a', '2026-06-01', 'annual', 60)]),
    /PAID_LEAVE_CANNOT_DEDUCT/,
  );
});

test('new opening balance counts newly entered same-day leave but not the already included grant', () => {
  const source = { ...employment, openingDayEntriesExcluded: true };
  const rows = [leave('same', source.leaveBalanceAsOf)];
  const result = balance(rows, source.leaveBalanceAsOf, source);
  assert.equal(result.remainingDays, 9);
  assert.equal(result.accruedDays, 0);
  assert.equal(balance(rows, source.leaveBalanceAsOf).remainingDays, 10);
});

test('unconfirmed service can track recorded balance without inventing accruals', () => {
  const source = { ...employment, openingDayEntriesExcluded: true };
  const rows = [
    leave('old', '2025-06-14'),
    leave('same', '2025-06-15'),
    leave('next', '2025-06-16'),
    leave('future', '2027-01-01'),
  ];
  assert.deepEqual(displayedAnnualLeaveBalance(source, rows, '2026-06-15', false), {
    days: 8,
    basis: 'recorded',
  });
  assert.equal(displayedAnnualLeaveBalance(employment, rows, '2026-06-15', false), null);
  assert.equal(
    displayedAnnualLeaveBalance(
      { ...source, remainingAnnualLeaveDays: 1 },
      rows,
      '2026-06-15',
      false,
    ),
    null,
  );
});
