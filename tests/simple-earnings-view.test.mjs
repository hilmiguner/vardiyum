import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSimpleSetup,
  parseSimpleHours,
  loadSimpleEarningsViewFromSources,
} from '../src/domain/simple-earnings-view.ts';
import {
  fullDayEntryDuration,
  previewSimpleEntryImpact,
  previewAnnualLeaveImpact,
} from '../src/domain/simple-entry-view.ts';
import { DEFAULT_TEMPLATES } from '../src/domain/shift-engine.ts';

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

test('calendar date selects its own custom pay period, while leave and severance stay as-of today', async () => {
  const view = await loadSimpleEarningsViewFromSources(
    '2026-07-25',
    source(26),
    undefined,
    '2026-07-26',
  );
  assert.equal(view.period.periodKey, '2026-07');
  assert.equal(view.report.asOf, '2026-07-25');
});

test('full-day shortcut deducts shift break and never infers rest-day overtime duration', () => {
  const morning = DEFAULT_TEMPLATES.find((row) => row.id === 'morning');
  const night = DEFAULT_TEMPLATES.find((row) => row.id === 'night');
  const rest = DEFAULT_TEMPLATES.find((row) => row.id === 'off');
  assert.deepEqual(fullDayEntryDuration({ ...morning, breakMinutes: 30 }), {
    hours: '7',
    minutes: '30',
  });
  assert.deepEqual(fullDayEntryDuration({ ...night, breakMinutes: 45 }), {
    hours: '7',
    minutes: '15',
  });
  assert.equal(fullDayEntryDuration(rest), null);
  assert.equal(fullDayEntryDuration(null), null);
});

test('calendar entry preview uses the same period estimate and replaces rather than duplicates', async () => {
  const view = await loadSimpleEarningsViewFromSources('2026-07-25', source());
  const draft = {
    type: 'overtime',
    date: '2026-07-24',
    kind: 'extra',
    hours: '2',
    minutes: '0',
  };
  assert.deepEqual(previewSimpleEntryImpact(stored, view.period, '2026-07-25', draft), {
    netDeltaMinorUnits: 60000,
    netTotalMinorUnits: 4560000,
  });
  const withEntry = {
    ...stored,
    inputs: {
      ...stored.inputs,
      overtime: [{ id: 'ot_2', date: draft.date, kind: 'extra', minutes: 120 }],
    },
  };
  assert.deepEqual(
    previewSimpleEntryImpact(
      withEntry,
      view.period,
      '2026-07-25',
      { ...draft, hours: '3' },
      'ot_2',
    ),
    { netDeltaMinorUnits: 30000, netTotalMinorUnits: 4590000 },
  );
  assert.throws(() =>
    previewSimpleEntryImpact(stored, view.period, '2026-07-25', {
      ...draft,
      date: '2026-07-26',
    }),
  );
});

test('hourly current period projection uses planned shifts minus breaks, not historical estimates', async () => {
  const hourly = {
    ...stored,
    inputs: {
      ...stored.inputs,
      profile: {
        ...stored.inputs.profile,
        rates: [
          {
            ...stored.inputs.profile.rates[0],
            unit: 'hourly',
            netMinorUnits: 20000,
            grossMinorUnits: 30000,
            paidMonthlyMinutes: null,
          },
        ],
      },
      deductionPolicy: 'confirmed_paid_minutes',
    },
  };
  const schedule = {
    pattern: { anchorDate: '2026-07-01', days: ['morning'] },
    templates: DEFAULT_TEMPLATES.map((row) =>
      row.id === 'morning' ? { ...row, breakMinutes: 30 } : row,
    ),
    overrides: {},
    timeZone: 'Europe/Istanbul',
  };
  const sources = { ...source(1, hourly), readSchedule: async () => schedule };
  const view = await loadSimpleEarningsViewFromSources('2026-07-25', sources);
  assert.equal(view.plannedHours.totalMinutes, 31 * 450);
  assert.equal(view.report.earnings.basis, 'planned_schedule_not_payroll');
  assert.equal(view.report.earnings.total.netMinorUnits, 4650000);
  const draft = {
    type: 'leave',
    date: '2026-07-24',
    kind: 'unpaid',
    hours: '7',
    minutes: '30',
  };
  assert.deepEqual(
    previewSimpleEntryImpact(
      hourly,
      view.period,
      '2026-07-25',
      draft,
      undefined,
      view.plannedHours,
    ),
    { netDeltaMinorUnits: -150000, netTotalMinorUnits: 4500000 },
  );
  assert.equal(
    previewSimpleEntryImpact(
      hourly,
      view.period,
      '2026-07-25',
      { ...draft, hours: '8' },
      undefined,
      view.plannedHours,
    ),
    null,
  );
  const past = await loadSimpleEarningsViewFromSources('2026-07-25', sources, '2026-06');
  assert.equal(past.plannedHours, null);
  assert.equal(past.report.earnings.reason, 'missing_paid_hours');
});

test('monthly fixed base stays unchanged when the current schedule supplies an estimated divisor', async () => {
  const monthly = {
    ...stored,
    inputs: {
      ...stored.inputs,
      profile: {
        ...stored.inputs.profile,
        rates: [{ ...stored.inputs.profile.rates[0], paidMonthlyMinutes: null }],
      },
      holidayPolicy: 'double_additional',
      deductionPolicy: 'confirmed_paid_minutes',
    },
  };
  const schedule = {
    pattern: { anchorDate: '2026-07-01', days: ['morning'] },
    templates: DEFAULT_TEMPLATES.map((row) =>
      row.id === 'morning' ? { ...row, breakMinutes: 30 } : row,
    ),
    overrides: {},
    timeZone: 'Europe/Istanbul',
  };
  const sources = { ...source(1, monthly), readSchedule: async () => schedule };
  const view = await loadSimpleEarningsViewFromSources('2026-07-25', sources);
  assert.equal(view.report.earnings.total.netMinorUnits, 4500000);
  assert.equal(view.report.earnings.basis, 'planned_monthly_divisor_not_payroll');
  assert.equal(view.stored.inputs.profile.rates[0].paidMonthlyMinutes, null);
  const draft = {
    type: 'overtime',
    date: '2026-07-24',
    kind: 'extra',
    hours: '2',
    minutes: '0',
  };
  assert.deepEqual(
    previewSimpleEntryImpact(
      monthly,
      view.period,
      '2026-07-25',
      draft,
      undefined,
      view.plannedHours,
    ),
    { netDeltaMinorUnits: 58065, netTotalMinorUnits: 4558065 },
  );
  const past = await loadSimpleEarningsViewFromSources('2026-07-25', sources, '2026-06');
  assert.equal(past.plannedHours, null);
  assert.equal(past.report.earnings.total.netMinorUnits, 4500000);
  assert.equal(past.report.earnings.basis, 'estimated_monthly_divisor_not_payroll');
});

test('new setup on today enables independent annual leave preview even without service confirmation', () => {
  const today = '2026-07-25';
  const result = buildSimpleSetup(
    { ...draft, leaveBalanceAsOf: today, serviceConfirmed: false },
    today,
    true,
  );
  assert.equal(result.profile.employment.openingDayEntriesExcluded, true);
  assert.equal(setup.profile.employment.openingDayEntriesExcluded, undefined);
  assert.throws(() => buildSimpleSetup(draft, today, true));
  const initial = {
    ...stored,
    inputs: { ...stored.inputs, profile: result.profile },
    qualifyingLeaveServiceConfirmed: false,
  };
  const viewPeriod = {
    periodKey: '2026-07',
    startDay: 1,
  };
  // Canonical period bounds are resolved by the shared entry builder.
  const entry = { type: 'leave', date: today, kind: 'annual', hours: '', minutes: '' };
  assert.deepEqual(previewAnnualLeaveImpact(initial, viewPeriod, today, entry), {
    days: 9,
    basis: 'recorded',
  });
  assert.deepEqual(initial.inputs.leave, []);
});

test('annual leave preview does not use stale service review after changing a reconciled unpaid entry', () => {
  const today = '2026-07-25';
  const reviewed = {
    ...stored,
    inputs: {
      ...stored.inputs,
      serviceReconciledThrough: today,
      leave: [{ id: 'unpaid_1', date: '2026-07-24', kind: 'unpaid', unpaidMinutes: 60 }],
    },
  };
  const entry = { type: 'leave', date: '2026-07-24', kind: 'annual', hours: '', minutes: '' };
  assert.equal(
    previewAnnualLeaveImpact(
      reviewed,
      { periodKey: '2026-07', startDay: 1 },
      today,
      entry,
      'unpaid_1',
    ),
    null,
  );
});

test('daily pay counts workdays and deducts a full shorter shift as one wage', async () => {
  const dailySetup = buildSimpleSetup(
    {
      ...draft,
      unit: 'daily',
      net: '1500',
      gross: '2000',
      dailyHours: '7,5',
      holidayPolicy: 'double_additional',
      deductionPolicy: 'confirmed_paid_minutes',
    },
    '2026-07-25',
  );
  const daily = {
    ...stored,
    inputs: {
      ...stored.inputs,
      profile: dailySetup.profile,
      holidayPolicy: dailySetup.holidayPolicy,
      deductionPolicy: dailySetup.deductionPolicy,
      overtime: [
        { id: 'normal', date: '2026-07-25', kind: 'extra', minutes: 120 },
        { id: 'holiday', date: '2026-07-24', kind: 'holiday', minutes: 120 },
      ],
      leave: [{ id: 'dayoff', date: '2026-07-23', kind: 'unpaid', unpaidMinutes: 420 }],
    },
  };
  const schedule = {
    pattern: { anchorDate: '2026-07-01', days: ['morning', 'off'] },
    templates: DEFAULT_TEMPLATES.map((row) =>
      row.id === 'morning' ? { ...row, breakMinutes: 60 } : row,
    ),
    overrides: {},
    timeZone: 'Europe/Istanbul',
  };
  const sources = { ...source(1, daily), readSchedule: async () => schedule };
  const view = await loadSimpleEarningsViewFromSources('2026-07-25', sources);
  assert.equal(view.plannedHours.totalMinutes, 16 * 420);
  const report = view.report.earnings;
  assert.equal(report.basis, 'planned_daily_wages_not_payroll');
  assert.equal(report.base.netMinorUnits, 2400000);
  assert.equal(report.extra.netMinorUnits, 60000);
  assert.equal(report.holiday.netMinorUnits, 80000);
  assert.equal(report.unpaidDeduction.netMinorUnits, 150000);
  assert.equal(report.total.netMinorUnits, 2390000);
  assert.equal(view.report.severance.status, 'blocked');
  const restLeave = {
    type: 'leave',
    date: '2026-07-22',
    kind: 'unpaid',
    hours: '1',
    minutes: '0',
  };
  assert.equal(
    previewSimpleEntryImpact(
      daily,
      view.period,
      '2026-07-25',
      restLeave,
      undefined,
      view.plannedHours,
    ),
    null,
  );
  const past = await loadSimpleEarningsViewFromSources('2026-07-25', sources, '2026-06');
  assert.equal(past.plannedHours, null);
  assert.equal(past.report.earnings.reason, 'missing_paid_hours');
});

test('historical hourly report uses recorded plan instead of revised current schedule', async () => {
  const { nextPeriodPlan } = await import('../src/domain/simple-planned-hours.ts');
  const schedule = {
    pattern: { anchorDate: '2026-07-01', days: ['morning'] },
    templates: DEFAULT_TEMPLATES.map((row) =>
      row.id === 'morning' ? { ...row, breakMinutes: 30 } : row,
    ),
    overrides: {},
    timeZone: 'Europe/Istanbul',
  };
  const july = nextPeriodPlan([], schedule, '2026-07-31', 1);
  const hourly = {
    ...stored,
    inputs: {
      ...stored.inputs,
      profile: {
        ...stored.inputs.profile,
        rates: [
          {
            ...stored.inputs.profile.rates[0],
            unit: 'hourly',
            netMinorUnits: 20000,
            grossMinorUnits: 30000,
            paidMonthlyMinutes: null,
          },
        ],
      },
      recordedPlans: [july],
      deductionPolicy: 'confirmed_paid_minutes',
    },
  };
  const revised = {
    ...schedule,
    templates: schedule.templates.map((row) =>
      row.id === 'morning' ? { ...row, breakMinutes: 60 } : row,
    ),
  };
  const sources = { ...source(1, hourly), readSchedule: async () => revised };
  const past = await loadSimpleEarningsViewFromSources('2026-08-02', sources, '2026-07');
  assert.equal(past.planObservedOn, '2026-07-31');
  assert.equal(past.report.earnings.total.netMinorUnits, 4650000);
  assert.equal(past.plannedHours.totalMinutes, 31 * 450);
  const current = await loadSimpleEarningsViewFromSources('2026-08-02', sources);
  assert.equal(current.report.earnings.total.netMinorUnits, 4340000);
  assert.equal(current.planObservedOn, undefined);
  const unrelated = await loadSimpleEarningsViewFromSources(
    '2026-08-02',
    source(26, hourly),
    '2026-07',
  );
  assert.equal(unrelated.plannedHours, null);
});

test('recorded monthly divisor remains stable after later break changes and allows a deliberate entry edit', async () => {
  const { nextPeriodPlan } = await import('../src/domain/simple-planned-hours.ts');
  const schedule = {
    pattern: { anchorDate: '2026-07-01', days: ['morning'] },
    templates: DEFAULT_TEMPLATES.map((row) =>
      row.id === 'morning' ? { ...row, breakMinutes: 30 } : row,
    ),
    overrides: {},
    timeZone: 'Europe/Istanbul',
  };
  const plan = nextPeriodPlan([], schedule, '2026-07-25', 1);
  const monthly = {
    ...stored,
    inputs: {
      ...stored.inputs,
      profile: {
        ...stored.inputs.profile,
        rates: [{ ...stored.inputs.profile.rates[0], paidMonthlyMinutes: null }],
      },
      recordedPlans: [plan],
      deductionPolicy: 'confirmed_paid_minutes',
      overtime: [{ id: 'old_ot', date: '2026-07-24', kind: 'extra', minutes: 120 }],
    },
  };
  const past = await loadSimpleEarningsViewFromSources(
    '2026-08-02',
    {
      ...source(1, monthly),
      readSchedule: async () => {
        throw Error('HISTORICAL_READ_OF_LIVE_SCHEDULE');
      },
    },
    '2026-07',
  );
  assert.equal(past.report.earnings.total.netMinorUnits, 4558065);
  const change = {
    type: 'overtime',
    date: '2026-07-24',
    kind: 'extra',
    hours: '4',
    minutes: '0',
  };
  assert.deepEqual(
    previewSimpleEntryImpact(
      monthly,
      past.period,
      '2026-08-02',
      change,
      'old_ot',
      past.plannedHours,
    ),
    { netDeltaMinorUnits: 58064, netTotalMinorUnits: 4616129 },
  );
});

test('mid-period new hire gets a shared plan estimate for a custom 26 to 25 pay period', async () => {
  const hired = buildSimpleSetup(
    {
      ...draft,
      startedOn: '2026-08-15',
      effectiveFrom: '2026-08-15',
      leaveBalanceAsOf: '2026-08-15',
      unit: 'hourly',
      net: '200',
      gross: '300',
      paidMonthlyHours: '',
    },
    '2026-08-20',
  );
  const value = { ...stored, inputs: { ...stored.inputs, profile: hired.profile } };
  const schedule = {
    pattern: { anchorDate: '2026-08-15', days: ['morning'] },
    templates: DEFAULT_TEMPLATES.map((row) =>
      row.id === 'morning' ? { ...row, breakMinutes: 30 } : row,
    ),
    overrides: {},
    timeZone: 'Europe/Istanbul',
  };
  const sources = { ...source(26, value), readSchedule: async () => schedule };
  const view = await loadSimpleEarningsViewFromSources('2026-08-20', sources);
  assert.equal(view.period.periodKey, '2026-07');
  assert.equal(view.report.earnings.basis, 'planned_partial_employment_not_payroll');
  assert.equal(view.report.earnings.base.netMinorUnits, 11 * 150000);
  const past = await loadSimpleEarningsViewFromSources(
    '2026-09-01',
    {
      ...sources,
      readSchedule: async () => {
        throw Error('HISTORICAL_READ_OF_LIVE_SCHEDULE');
      },
    },
    '2026-07',
  );
  assert.equal(past.plannedHours, null);
  assert.equal(past.report.earnings.status, 'blocked');
  assert.equal(past.report.earnings.reason, 'missing_paid_hours');
});

test('minimal setup requires only the net wage and keeps missing personal facts explicit', () => {
  const result = buildSimpleSetup(
    {
      ...draft,
      birthDate: '',
      startedOn: '',
      effectiveFrom: '',
      remainingDays: '',
      gross: '',
      weeklyHours: '',
      paidMonthlyHours: '',
      serviceConfirmed: false,
      benefits: '',
      leaveBalanceAsOf: '2026-07-25',
      holidayPolicy: 'double_additional',
      deductionPolicy: 'confirmed_paid_minutes',
    },
    '2026-07-25',
    true,
    26,
  );
  assert.equal(result.profile.employment.startedOn, '2026-06-26');
  assert.equal(result.profile.employment.startedOnKnown, false);
  assert.equal(result.profile.employment.birthDate, null);
  assert.equal(result.profile.employment.openingBalanceKnown, false);
  assert.equal(result.profile.rates[0].grossKnown, false);
  assert.equal(result.profile.rates[0].paidMonthlyMinutes, null);
  assert.equal(result.profile.rates[0].netMinorUnits, 4500000);
  assert.equal(result.severance.qualifyingServiceConfirmed, false);
});
