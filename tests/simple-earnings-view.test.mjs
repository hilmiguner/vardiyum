import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSimpleSetup,
  parseSimpleHours,
  loadSimpleEarningsViewFromSources,
} from '../src/domain/simple-earnings-view.ts';

const draft = {
  birthDate: '1980-01-01',
  startedOn: '2016-07-01',
  leaveBalanceAsOf: '2026-07-01',
  remainingDays: '10',
  annualOverride: '',
  effectiveFrom: '2026-01-01',
  unit: 'monthly',
  agreement: 'fixed_net',
  net: '45000',
  gross: '67500',
  weeklyHours: '45',
  paidMonthlyHours: '225',
  holidayPolicy: null,
  deductionPolicy: null,
  serviceConfirmed: true,
  benefits: '0',
  compensationDays: '',
};
const setup = buildSimpleSetup(draft, '2026-07-25');
const stored = {
  revision: 1,
  inputs: {
    profile: setup.profile,
    overtime: [],
    leave: [],
    holidayPolicy: null,
    deductionPolicy: null,
  },
  qualifyingLeaveServiceConfirmed: setup.qualifyingLeaveServiceConfirmed,
  severance: setup.severance,
};
const source = (startDay = 1, value = stored) => ({
  readStartDay: async () => startDay,
  readJournal: async () => value,
});

test('setup draft uses exact kurus and decimal hours without guessed divisor', () => {
  const result = buildSimpleSetup(
    { ...draft, net: '45000,25', weeklyHours: '37,5', paidMonthlyHours: '', benefits: '' },
    '2026-07-25',
  );
  assert.equal(result.profile.rates[0].netMinorUnits, 4_500_025);
  assert.equal(result.profile.rates[0].weeklyMinutes, 2250);
  assert.equal(result.profile.rates[0].paidMonthlyMinutes, null);
  assert.equal(result.severance.monthlyBenefitsMinorUnits, null);
  assert.equal(result.holidayPolicy, null);
  assert.equal(result.severance.termination, 'hypothetical');
});

test('invalid hours, dates, negative balances or gross below net cannot save', () => {
  for (const change of [
    { weeklyHours: '37.01' },
    { weeklyHours: '' },
    { net: '1.000,00' },
    { gross: '100' },
    { remainingDays: '-1' },
    { leaveBalanceAsOf: '2026-08-01' },
    { birthDate: '2026-02-30' },
    { benefits: '-1' },
    { compensationDays: '29' },
  ]) {
    assert.throws(() => buildSimpleSetup({ ...draft, ...change }, '2026-07-25'));
  }
  assert.equal(parseSimpleHours('1,25'), 75);
});

test('explicit zero opening days and benefits are retained, unknown service stays unknown', () => {
  const result = buildSimpleSetup(
    { ...draft, remainingDays: '0', serviceConfirmed: false },
    '2026-07-25',
  );
  assert.equal(result.profile.employment.remainingAnnualLeaveDays, 0);
  assert.equal(result.severance.monthlyBenefitsMinorUnits, 0);
  assert.equal(result.severance.qualifyingServiceConfirmed, false);
});

test('shared view reads only the selected simple journal and saved current period', async () => {
  const view = await loadSimpleEarningsViewFromSources('2026-07-25', source(26));
  assert.equal(view.status, 'ready');
  assert.equal(view.period.periodKey, '2026-06');
  assert.equal(view.report.earnings.total.netMinorUnits, 4_500_000);
  assert.equal(view.report.annualLeave.remainingDays, 10);
  const historical = await loadSimpleEarningsViewFromSources(
    '2026-07-25',
    source(26),
    '2026-05',
  );
  assert.equal(historical.period.periodKey, '2026-05');
  assert.equal(historical.report.asOf, '2026-07-25');
});

test('no setup yields no earnings number and does not read legacy reports', async () => {
  assert.deepEqual(await loadSimpleEarningsViewFromSources('2026-07-25', source(1, null)), {
    status: 'unconfigured',
    startDay: 1,
  });
});

test('read failure and changed period setting cannot publish stale money', async () => {
  await assert.rejects(
    () =>
      loadSimpleEarningsViewFromSources('2026-07-25', {
        readStartDay: async () => 1,
        readJournal: async () => {
          throw Error('SQLITE');
        },
      }),
    /SQLITE/,
  );
  let calls = 0;
  await assert.rejects(
    () =>
      loadSimpleEarningsViewFromSources('2026-07-25', {
        readStartDay: async () => (++calls === 1 ? 1 : 26),
        readJournal: async () => stored,
      }),
    /STALE_PAY_PERIOD/,
  );
});

test('missing severance benefits never removes a valid monthly wage', async () => {
  const value = {
    ...stored,
    severance: { ...stored.severance, monthlyBenefitsMinorUnits: null },
  };
  const view = await loadSimpleEarningsViewFromSources('2026-07-25', source(1, value));
  assert.equal(view.report.earnings.status, 'estimated');
  assert.equal(view.report.severance.reason, 'benefits');
});
