import assert from 'node:assert/strict';
import test from 'node:test';

import {
  appendSimplePayRate,
  estimateSimpleMonthlyBase,
  simplePayRateOn,
  validateSimpleEmployment,
  validateSimplePayProfile,
  validateSimplePayRate,
} from '../src/domain/simple-pay-profile.ts';

const employment = {
  birthDate: '1976-05-10',
  startedOn: '2015-06-15',
  leaveBalanceAsOf: '2026-11-30',
  remainingAnnualLeaveDays: 18,
  annualLeaveDaysOverride: null,
};

const monthly = {
  effectiveFrom: '2026-11-01',
  unit: 'monthly',
  agreement: 'fixed_net',
  netMinorUnits: 4_000_000,
  grossMinorUnits: 5_500_000,
  weeklyMinutes: 2700,
  paidMonthlyMinutes: null,
};

const profile = { employment, rates: [monthly] };

test('simple setup keeps net and gross separately and preserves opening leave balance', () => {
  assert.deepEqual(validateSimplePayProfile(profile), profile);
  assert.notEqual(validateSimplePayProfile(profile).rates[0], monthly);
});

test('monthly base is independent of attendance records or a guessed hours divisor', () => {
  assert.deepEqual(estimateSimpleMonthlyBase(monthly), {
    status: 'estimated',
    netMinorUnits: 4_000_000,
    grossMinorUnits: 5_500_000,
    basis: 'known_net_rate_not_payroll',
  });
});

test('gross-based agreement uses known net rate, not a fabricated tax calculation', () => {
  assert.deepEqual(
    estimateSimpleMonthlyBase({ ...monthly, agreement: 'gross_based' }),
    estimateSimpleMonthlyBase(monthly),
  );
});

test('hourly setup requires confirmed paid monthly hours for a monthly estimate', () => {
  const hourly = {
    ...monthly,
    unit: 'hourly',
    netMinorUnits: 20_000,
    grossMinorUnits: 30_000,
  };
  assert.deepEqual(estimateSimpleMonthlyBase(hourly), { status: 'needs_paid_hours' });
  assert.deepEqual(estimateSimpleMonthlyBase({ ...hourly, paidMonthlyMinutes: 13_500 }), {
    status: 'estimated',
    netMinorUnits: 4_500_000,
    grossMinorUnits: 6_750_000,
    basis: 'known_net_rate_not_payroll',
  });
});

test('hourly monthly base rounds kurus once without floating point drift', () => {
  const result = estimateSimpleMonthlyBase({
    ...monthly,
    unit: 'hourly',
    netMinorUnits: 101,
    grossMinorUnits: 103,
    paidMonthlyMinutes: 30,
  });
  assert.equal(result.netMinorUnits, 51);
  assert.equal(result.grossMinorUnits, 52);
});

test('dated wage raise does not alter previous rate or original profile', () => {
  const next = {
    ...monthly,
    effectiveFrom: '2026-12-15',
    netMinorUnits: 4_500_000,
    grossMinorUnits: 6_000_000,
  };
  const updated = appendSimplePayRate(profile, next);
  assert.equal(profile.rates.length, 1);
  assert.deepEqual(simplePayRateOn(updated, '2026-12-14'), monthly);
  assert.deepEqual(simplePayRateOn(updated, '2026-12-15'), next);
  assert.deepEqual(simplePayRateOn(updated, '2027-01-01'), next);
  assert.equal(simplePayRateOn(updated, '2026-10-31'), null);
});

test('changes to pay agreement and weekly hours are also dated snapshots', () => {
  const next = {
    ...monthly,
    effectiveFrom: '2027-01-01',
    agreement: 'gross_based',
    weeklyMinutes: 2400,
  };
  const updated = appendSimplePayRate(profile, next);
  assert.equal(simplePayRateOn(updated, '2026-12-31').weeklyMinutes, 2700);
  assert.equal(simplePayRateOn(updated, '2027-01-01').weeklyMinutes, 2400);
});

test('duplicate or backdated wage revision cannot overwrite earlier rate', () => {
  assert.throws(() => appendSimplePayRate(profile, monthly), /NON_INCREASING_RATE_DATE/);
  assert.throws(
    () => appendSimplePayRate(profile, { ...monthly, effectiveFrom: '2026-10-01' }),
    /NON_INCREASING_RATE_DATE/,
  );
});

test('invalid or missing initial wage history fails closed', () => {
  assert.throws(
    () => validateSimplePayProfile({ ...profile, rates: [] }),
    /SIMPLE_PAY_RATE_REQUIRED/,
  );
  assert.throws(
    () =>
      validateSimplePayProfile({
        ...profile,
        rates: [{ ...monthly, effectiveFrom: '2015-06-14' }],
      }),
    /INVALID_INITIAL_RATE_DATE/,
  );
  assert.throws(
    () =>
      validateSimplePayProfile({
        ...profile,
        rates: [{ ...monthly, effectiveFrom: '2026-12-01' }],
      }),
    /INVALID_INITIAL_RATE_DATE/,
  );
});

test('invalid rate, gross/net ordering and durations are rejected', () => {
  for (const value of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => validateSimplePayRate({ ...monthly, netMinorUnits: value }));
  }
  assert.throws(
    () => validateSimplePayRate({ ...monthly, grossMinorUnits: 1 }),
    /NET_RATE_EXCEEDS_GROSS/,
  );
  assert.throws(() => validateSimplePayRate({ ...monthly, weeklyMinutes: 0 }));
  assert.throws(() => validateSimplePayRate({ ...monthly, paidMonthlyMinutes: 0 }));
  assert.throws(() => validateSimplePayRate({ ...monthly, unit: 'weekly' }));
  assert.throws(() => validateSimplePayRate({ ...monthly, agreement: 'tax_exempt' }));
});

test('valid civil dates and coherent employment/leave opening dates are required', () => {
  assert.throws(() => validateSimpleEmployment({ ...employment, birthDate: '1976-02-30' }));
  assert.throws(() => validateSimpleEmployment({ ...employment, birthDate: '2020-01-01' }));
  assert.throws(() => validateSimpleEmployment({ ...employment, startedOn: '2026-12-01' }));
  assert.throws(() =>
    validateSimpleEmployment({ ...employment, remainingAnnualLeaveDays: -1 }),
  );
  assert.throws(() => validateSimpleEmployment({ ...employment, annualLeaveDaysOverride: 0 }));
});

test('excessive hourly base fails closed rather than returning an unsafe total', () => {
  assert.throws(
    () =>
      estimateSimpleMonthlyBase({
        ...monthly,
        unit: 'hourly',
        netMinorUnits: 1_000_000_000_000,
        grossMinorUnits: 1_000_000_000_000,
        paidMonthlyMinutes: 120,
      }),
    /SIMPLE_BASE_OVERFLOW/,
  );
});

test('daily rate has an explicit paid day and never infers a monthly equivalent', () => {
  const daily = { ...monthly, unit: 'daily', paidDailyMinutes: 450 };
  assert.equal(validateSimplePayRate(daily).paidDailyMinutes, 450);
  assert.deepEqual(estimateSimpleMonthlyBase(daily), { status: 'needs_paid_hours' });
  assert.throws(() => validateSimplePayRate({ ...daily, paidDailyMinutes: undefined }));
  assert.throws(() => validateSimplePayRate({ ...daily, paidDailyMinutes: 1441 }));
  assert.throws(() => validateSimplePayRate({ ...daily, paidMonthlyMinutes: 13500 }));
  assert.throws(() => validateSimplePayRate({ ...monthly, paidDailyMinutes: 450 }));
});
