import assert from 'node:assert/strict';
import test from 'node:test';

import { estimateSimpleOvertime } from '../src/domain/simple-overtime.ts';
import { appendSimplePayRate } from '../src/domain/simple-pay-profile.ts';

const rate = {
  effectiveFrom: '2026-11-01',
  unit: 'hourly',
  agreement: 'fixed_net',
  netMinorUnits: 20_000,
  grossMinorUnits: 30_000,
  weeklyMinutes: 2700,
  paidMonthlyMinutes: 13_500,
};

const profile = {
  employment: {
    birthDate: '1976-05-10',
    startedOn: '2015-06-15',
    leaveBalanceAsOf: '2026-11-30',
    remainingAnnualLeaveDays: 18,
    annualLeaveDaysOverride: null,
  },
  rates: [rate],
};

function entry(id, kind, minutes, date = '2026-11-15') {
  return { id, kind, minutes, date };
}

function estimate(entries, policy = 'double_additional', source = profile) {
  return estimateSimpleOvertime(source, '2026-11', 1, entries, policy);
}

test('no overtime means zero additional pay without requiring a holiday policy', () => {
  assert.deepEqual(estimate([], null).total, { netMinorUnits: 0, grossMinorUnits: 0 });
});

test('two explicit overtime types calculate 1.5x and 2x additions in net and gross', () => {
  const result = estimate([entry('a', 'extra', 480), entry('b', 'holiday', 240)]);
  assert.equal(result.status, 'estimated');
  assert.deepEqual(result.extra, { netMinorUnits: 240_000, grossMinorUnits: 360_000 });
  assert.deepEqual(result.holiday, { netMinorUnits: 160_000, grossMinorUnits: 240_000 });
  assert.deepEqual(result.total, { netMinorUnits: 400_000, grossMinorUnits: 600_000 });
});

test('holiday base already paid is not counted a second time', () => {
  const rows = [entry('a', 'holiday', 480)];
  assert.equal(estimate(rows, 'double_total_base_paid').total.netMinorUnits, 160_000);
  assert.equal(estimate(rows).total.netMinorUnits, 320_000);
  assert.deepEqual(estimate(rows, null), { status: 'blocked', reason: 'holiday_policy' });
});

test('monthly rate uses confirmed monthly paid hours, never guessed weekly conversion', () => {
  const monthly = {
    ...rate,
    unit: 'monthly',
    netMinorUnits: 4_500_000,
    grossMinorUnits: 6_750_000,
  };
  const rows = [entry('a', 'extra', 60)];
  assert.equal(
    estimate(rows, null, { ...profile, rates: [monthly] }).total.netMinorUnits,
    30_000,
  );
  const unknown = { ...monthly, paidMonthlyMinutes: null };
  assert.deepEqual(estimate(rows, null, { ...profile, rates: [unknown] }), {
    status: 'blocked',
    reason: 'missing_paid_hours',
  });
});

test('custom 26 to 25 period includes each entered date exactly once', () => {
  const rows = [
    entry('a', 'extra', 60, '2026-11-25'),
    entry('b', 'extra', 60, '2026-11-26'),
    entry('c', 'extra', 60, '2026-12-25'),
    entry('d', 'extra', 60, '2026-12-26'),
  ];
  const result = estimateSimpleOvertime(profile, '2026-11', 26, rows, null);
  assert.equal(result.total.netMinorUnits, 60_000);
});

test('raise applies from its effective day and preserves earlier overtime rates', () => {
  const raised = appendSimplePayRate(profile, {
    ...rate,
    effectiveFrom: '2026-11-16',
    netMinorUnits: 24_000,
    grossMinorUnits: 36_000,
  });
  const rows = [entry('a', 'extra', 60), entry('b', 'extra', 60, '2026-11-16')];
  assert.equal(estimate(rows, null, raised).total.netMinorUnits, 66_000);
  assert.equal(estimate(rows, null).total.netMinorUnits, 60_000);
});

test('missing dated rate prevents a misleading overtime estimate', () => {
  const rows = [entry('a', 'extra', 60, '2026-10-31')];
  assert.deepEqual(estimateSimpleOvertime(profile, '2026-10', 1, rows, null), {
    status: 'blocked',
    reason: 'missing_rate',
  });
});

test('round once per effective rate and type; splitting minutes does not inflate pay', () => {
  const source = {
    ...profile,
    rates: [{ ...rate, netMinorUnits: 101, grossMinorUnits: 103 }],
  };
  const whole = estimate([entry('a', 'extra', 60)], null, source);
  const split = estimate([entry('a', 'extra', 30), entry('b', 'extra', 30)], null, source);
  assert.deepEqual(whole.total, { netMinorUnits: 152, grossMinorUnits: 155 });
  assert.deepEqual(split.total, whole.total);
});

test('invalid or duplicate entries and impossible daily durations are rejected', () => {
  const a = entry('a', 'extra', 60);
  assert.throws(() => estimate([a, a]), /DUPLICATE_OVERTIME_ENTRY/);
  assert.throws(
    () => estimate([entry('a', 'extra', 900), entry('b', 'holiday', 900)]),
    /OVERTIME_DAILY_LIMIT/,
  );
  assert.throws(() => estimate([entry('a', 'extra', -1)]), /INVALID_OVERTIME_MINUTES/);
  assert.throws(() => estimate([entry('a', 'other', 60)]), /INVALID_OVERTIME_KIND/);
  assert.throws(() => estimate([entry('a', 'extra', 60, '2026-11-31')]), /INVALID_DATE/);
  assert.throws(
    () => estimate([entry('a', 'extra', 60, '2015-06-14')]),
    /OVERTIME_BEFORE_EMPLOYMENT/,
  );
});
