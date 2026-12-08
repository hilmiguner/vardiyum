import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Buffer } from 'node:buffer';
import { utf8ByteLength } from '../src/domain/utf8-size.ts';

import {
  INITIAL_SCHEMA,
  MIGRATION_2_SQL,
  MIGRATION_3_SQL,
  MIGRATION_4_SQL,
  MIGRATION_5_SQL,
  MIGRATION_6_SQL,
  MIGRATION_7_SQL,
  MIGRATION_8_SQL,
} from '../src/data/schema.ts';
import {
  estimateSimpleEarningsPeriod,
  estimateSimpleDashboard,
} from '../src/domain/simple-earnings.ts';
import {
  buildEmploymentCorrection,
  buildRateCorrection,
  employmentCorrectionDraft,
} from '../src/domain/simple-correction-view.ts';
import { displayedAnnualLeaveBalance } from '../src/domain/simple-leave.ts';
import {
  buildMvpPaySetup,
  buildMvpPayChanges,
  mvpLeaveDays,
} from '../src/domain/simple-mvp-pay.ts';
import { confirmSimplePeriodBase } from '../src/domain/simple-period-base.ts';
import { customPayPeriodBounds } from '../src/domain/pay-period.ts';
import {
  buildRateChange,
  buildPolicyChange,
  buildPeriodBaseChange,
  durationInput,
  parsePayDuration,
  rateDraft,
} from '../src/domain/simple-pay-settings-view.ts';
import {
  adjacentSimplePeriod,
  buildSimpleEntryChange,
  parseEntryDuration,
  previewMvpAnnualLeaveImpact,
  simpleEntryDraft,
  simplePeriodEntries,
} from '../src/domain/simple-entry-view.ts';
import {
  appendSimpleEarningsChange,
  appendSimpleEarningsChanges,
  readSimpleEarnings,
  SIMPLE_EARNINGS_PREFIX,
  SIMPLE_JOURNAL_MAX_BACKUP_BYTES,
  SIMPLE_JOURNAL_MAX_EVENTS,
  simpleJournalBackupBytes,
  decodeSimpleEarningsJournal,
} from '../src/domain/simple-earnings-store.ts';

const rate = {
  effectiveFrom: '2026-01-01',
  unit: 'monthly',
  agreement: 'fixed_net',
  netMinorUnits: 4_500_000,
  grossMinorUnits: 6_750_000,
  weeklyMinutes: 2700,
  paidMonthlyMinutes: 13_500,
};
const setup = {
  kind: 'setup',
  setup: {
    profile: {
      employment: {
        birthDate: '1980-01-01',
        startedOn: '2016-07-01',
        leaveBalanceAsOf: '2026-01-01',
        remainingAnnualLeaveDays: 10,
        annualLeaveDaysOverride: null,
      },
      rates: [rate],
    },
    holidayPolicy: 'double_additional',
    deductionPolicy: 'confirmed_paid_minutes',
    qualifyingLeaveServiceConfirmed: true,
    severance: {
      qualifyingServiceConfirmed: true,
      termination: 'hypothetical',
      monthlyBenefitsMinorUnits: 0,
      compensationDaysPerYear: 30,
    },
  },
};

function open() {
  const db = new DatabaseSync(':memory:');
  for (const sql of [
    INITIAL_SCHEMA,
    MIGRATION_2_SQL,
    MIGRATION_3_SQL,
    MIGRATION_4_SQL,
    MIGRATION_5_SQL,
    MIGRATION_6_SQL,
    MIGRATION_7_SQL,
    MIGRATION_8_SQL,
  ])
    db.exec('BEGIN IMMEDIATE;' + sql + 'COMMIT;');
  return db;
}

function store(db, failHead = false) {
  return {
    async withExclusiveTransaction(operation) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await operation({
          async getAllAsync(sql, ...args) {
            return db.prepare(sql).all(...args);
          },
          async runAsync(sql, ...args) {
            if (failHead && args[0] === SIMPLE_EARNINGS_PREFIX + 'head')
              throw Error('INJECTED_HEAD_FAILURE');
            return db.prepare(sql).run(...args);
          },
        });
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

function rows(db) {
  return db.prepare('SELECT key,value FROM app_settings ORDER BY key').all();
}
function putOvertime(minutes = 60, id = 'o1', date = '2026-07-02') {
  return { kind: 'put_overtime', entry: { id, date, kind: 'extra', minutes } };
}
function putLeave(date = '2026-07-03') {
  return { kind: 'put_leave', entry: { id: 'l1', date, kind: 'unpaid', unpaidMinutes: 480 } };
}
function fixture(t) {
  const db = open();
  t.after(() => db.close());
  return db;
}

test('legacy v8 has no new profile until explicit setup and keeps every old table', async (t) => {
  const db = fixture(t);
  db.prepare('INSERT INTO app_settings VALUES (?,?)').run('legacy', 'unchanged');
  const before = rows(db);
  assert.equal(await readSimpleEarnings(store(db)), null);
  assert.deepEqual(rows(db), before);
  await appendSimpleEarningsChange(store(db), 0, setup);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      )
      .get().n,
    18,
  );
  assert.equal(
    db.prepare("SELECT value FROM app_settings WHERE key='legacy'").get().value,
    'unchanged',
  );
});

test('reopened SQLite replays exact setup, overtime and leave into the shared estimate', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  await appendSimpleEarningsChange(store(db), 1, putOvertime());
  const saved = await appendSimpleEarningsChange(store(db), 2, putLeave());
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    4_370_000,
  );
});

test('dated raise appends and retains original setup bytes and old period rates', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const original = rows(db).find((row) => row.key.endsWith('00000001')).value;
  const saved = await appendSimpleEarningsChange(store(db), 1, {
    kind: 'raise',
    rate: { ...rate, effectiveFrom: '2026-08-01', netMinorUnits: 5_000_000 },
  });
  assert.equal(rows(db).find((row) => row.key.endsWith('00000001')).value, original);
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    4_500_000,
  );
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-08', 1).total.netMinorUnits,
    5_000_000,
  );
});

test('edit and remove append history without overwriting original entries', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  await appendSimpleEarningsChange(store(db), 1, putOvertime());
  const original = rows(db).find((row) => row.key.endsWith('00000002')).value;
  const edited = await appendSimpleEarningsChange(store(db), 2, putOvertime(120));
  assert.equal(edited.inputs.overtime[0].minutes, 120);
  const removed = await appendSimpleEarningsChange(store(db), 3, {
    kind: 'remove_overtime',
    id: 'o1',
  });
  assert.deepEqual(removed.inputs.overtime, []);
  assert.equal(rows(db).find((row) => row.key.endsWith('00000002')).value, original);
  assert.equal(rows(db).length, 5);
});

test('stale revision, duplicate setup and contradictory records write nothing', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  await appendSimpleEarningsChange(store(db), 1, putOvertime());
  const before = rows(db);
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db), 1, putOvertime()),
    /STALE_SIMPLE_REVISION/,
  );
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db), 2, setup),
    /SIMPLE_SETUP_EXISTS/,
  );
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db), 2, putLeave('2026-07-02')),
    /SIMPLE_LEAVE_OVERTIME_CONFLICT/,
  );
  assert.deepEqual(rows(db), before);
});

test('head write fault rolls back event atomically', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const before = rows(db);
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db, true), 1, putOvertime()),
    /INJECTED_HEAD_FAILURE/,
  );
  assert.deepEqual(rows(db), before);
  assert.equal((await readSimpleEarnings(store(db))).revision, 1);
});

test('missing event and unknown namespace key fail closed without resetting history', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  await appendSimpleEarningsChange(store(db), 1, putOvertime());
  db.prepare('DELETE FROM app_settings WHERE key=?').run(
    SIMPLE_EARNINGS_PREFIX + 'event:00000002',
  );
  await assert.rejects(() => readSimpleEarnings(store(db)), /INVALID_SIMPLE_JOURNAL/);
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db), 0, setup),
    /INVALID_SIMPLE_JOURNAL/,
  );
});

test('lookalike namespace is not read or changed', async (t) => {
  const db = fixture(t);
  db.prepare('INSERT INTO app_settings VALUES (?,?)').run('simpleXearnings_v1:head', 'bad');
  await appendSimpleEarningsChange(store(db), 0, setup);
  assert.equal((await readSimpleEarnings(store(db))).revision, 1);
  assert.equal(
    db.prepare('SELECT value FROM app_settings WHERE key=?').get('simpleXearnings_v1:head')
      .value,
    'bad',
  );
});

test('midperiod raise estimates automatically and preserves optional confirmed base and dated overtime', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const raised = await appendSimpleEarningsChange(store(db), 1, {
    kind: 'raise',
    rate: {
      ...rate,
      effectiveFrom: '2026-07-15',
      netMinorUnits: 5_400_000,
      grossMinorUnits: 8_100_000,
    },
  });
  assert.equal(
    estimateSimpleEarningsPeriod(raised.inputs, '2026-07', 1).total.netMinorUnits,
    4_993_548,
  );
  const base = confirmSimplePeriodBase(raised.inputs.profile, '2026-07', 1, {
    netMinorUnits: 4_950_000,
    grossMinorUnits: 7_425_000,
    paidMinutes: 13_500,
  });
  await appendSimpleEarningsChange(store(db), 2, { kind: 'confirm_period_base', base });
  await appendSimpleEarningsChange(store(db), 3, putOvertime(60, 'early', '2026-07-14'));
  const saved = await appendSimpleEarningsChange(
    store(db),
    4,
    putOvertime(60, 'late', '2026-07-15'),
  );
  const result = estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1);
  assert.equal(result.basis, 'confirmed_period_base_not_payroll');
  assert.equal(result.total.netMinorUnits, 5_016_000);
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
});

test('confirmed partial employment base never leaks into an earlier or full period', async (t) => {
  const db = fixture(t);
  const partial = {
    ...setup,
    setup: {
      ...setup.setup,
      profile: {
        employment: {
          ...setup.setup.profile.employment,
          startedOn: '2026-07-15',
          leaveBalanceAsOf: '2026-07-15',
        },
        rates: [{ ...rate, effectiveFrom: '2026-07-15' }],
      },
    },
  };
  const initial = await appendSimpleEarningsChange(store(db), 0, partial);
  const base = confirmSimplePeriodBase(initial.inputs.profile, '2026-07', 1, {
    netMinorUnits: 2_250_000,
    grossMinorUnits: 3_375_000,
    paidMinutes: 6750,
  });
  const saved = await appendSimpleEarningsChange(store(db), 1, {
    kind: 'confirm_period_base',
    base,
  });
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-06', 1).reason,
    'partial_employment_period',
  );
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    2_250_000,
  );
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-08', 1).total.netMinorUnits,
    4_500_000,
  );
});

test('new overlapping rate invalidates old confirmation but a later period raise does not', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const raised = await appendSimpleEarningsChange(store(db), 1, {
    kind: 'raise',
    rate: { ...rate, effectiveFrom: '2026-07-10' },
  });
  const base = confirmSimplePeriodBase(raised.inputs.profile, '2026-07', 1, {
    netMinorUnits: 4_500_000,
    grossMinorUnits: 6_750_000,
    paidMinutes: 13_500,
  });
  await appendSimpleEarningsChange(store(db), 2, { kind: 'confirm_period_base', base });
  const overlap = await appendSimpleEarningsChange(store(db), 3, {
    kind: 'raise',
    rate: { ...rate, effectiveFrom: '2026-07-20' },
  });
  assert.equal(
    estimateSimpleEarningsPeriod(overlap.inputs, '2026-07', 1).basis,
    'automatic_transition_not_payroll',
  );
  const next = confirmSimplePeriodBase(overlap.inputs.profile, '2026-07', 1, base);
  await appendSimpleEarningsChange(store(db), 4, { kind: 'confirm_period_base', base: next });
  const later = await appendSimpleEarningsChange(store(db), 5, {
    kind: 'raise',
    rate: { ...rate, effectiveFrom: '2026-08-01' },
  });
  assert.equal(estimateSimpleEarningsPeriod(later.inputs, '2026-07', 1).status, 'estimated');
});

test('confirmation is isolated by period start day, and cannot override ordinary full base', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const amounts = { netMinorUnits: 1, grossMinorUnits: 2, paidMinutes: 60 };
  assert.throws(
    () => confirmSimplePeriodBase(initial.inputs.profile, '2026-07', 1, amounts),
    /SIMPLE_PERIOD_BASE_NOT_APPLICABLE/,
  );
  const raised = await appendSimpleEarningsChange(store(db), 1, {
    kind: 'raise',
    rate: { ...rate, effectiveFrom: '2026-08-01' },
  });
  const base = confirmSimplePeriodBase(raised.inputs.profile, '2026-07', 26, amounts);
  const saved = await appendSimpleEarningsChange(store(db), 2, {
    kind: 'confirm_period_base',
    base,
  });
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 26).total.netMinorUnits,
    1,
  );
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    4_500_000,
  );
});

test('forged and invalid confirmed base writes rollback, deductions respect confirmed minutes', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const raised = await appendSimpleEarningsChange(store(db), 1, {
    kind: 'raise',
    rate: { ...rate, effectiveFrom: '2026-07-15' },
  });
  const base = confirmSimplePeriodBase(raised.inputs.profile, '2026-07', 1, {
    netMinorUnits: 4_500_000,
    grossMinorUnits: 6_750_000,
    paidMinutes: 60,
  });
  const before = rows(db);
  await assert.rejects(
    () =>
      appendSimpleEarningsChange(store(db), 2, {
        kind: 'confirm_period_base',
        base: { ...base, sourceSignature: 'forged' },
      }),
    /STALE_SIMPLE_PERIOD_BASE/,
  );
  await assert.rejects(
    () =>
      appendSimpleEarningsChange(store(db), 2, {
        kind: 'confirm_period_base',
        base: { ...base, netMinorUnits: -1 },
      }),
    /INVALID_SIMPLE_PERIOD_BASE/,
  );
  assert.deepEqual(rows(db), before);
  await appendSimpleEarningsChange(store(db), 2, { kind: 'confirm_period_base', base });
  const saved = await appendSimpleEarningsChange(store(db), 3, putLeave());
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).reason,
    'deduction_exceeds_base',
  );
});

test('holiday policy revision prices each date without repricing earlier entries', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  await appendSimpleEarningsChange(store(db), 1, {
    kind: 'policy',
    policy: {
      effectiveFrom: '2026-07-15',
      holidayPolicy: 'double_total_base_paid',
      deductionPolicy: 'confirmed_paid_minutes',
    },
  });
  await appendSimpleEarningsChange(store(db), 2, {
    kind: 'put_overtime',
    entry: { id: 'before', date: '2026-07-14', kind: 'holiday', minutes: 60 },
  });
  const saved = await appendSimpleEarningsChange(store(db), 3, {
    kind: 'put_overtime',
    entry: { id: 'after', date: '2026-07-15', kind: 'holiday', minutes: 60 },
  });
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).holiday.netMinorUnits,
    60_000,
  );
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
});

test('explicit null policy blocks only applicable dated entries, invalid revision writes nothing', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  await appendSimpleEarningsChange(store(db), 1, putLeave('2026-07-03'));
  const saved = await appendSimpleEarningsChange(store(db), 2, {
    kind: 'policy',
    policy: { effectiveFrom: '2026-08-01', holidayPolicy: null, deductionPolicy: null },
  });
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    4_340_000,
  );
  const before = rows(db);
  await assert.rejects(
    () =>
      appendSimpleEarningsChange(store(db), 3, {
        kind: 'policy',
        policy: { effectiveFrom: '2026-07-01', holidayPolicy: null, deductionPolicy: null },
      }),
    /INVALID_SIMPLE_POLICY_HISTORY/,
  );
  assert.deepEqual(rows(db), before);
  const later = await appendSimpleEarningsChange(store(db), 3, {
    kind: 'put_leave',
    entry: { id: 'later', date: '2026-08-02', kind: 'unpaid', unpaidMinutes: 60 },
  });
  assert.equal(
    estimateSimpleEarningsPeriod(later.inputs, '2026-08', 1).reason,
    'deduction_policy',
  );
});

const julyPeriod = customPayPeriodBounds('2026-07', 1);
const todayForEntries = '2026-08-02';
const overtimeDraft = {
  type: 'overtime',
  date: '2026-07-02',
  kind: 'extra',
  hours: '1',
  minutes: '15',
};
const leaveDraft = {
  type: 'leave',
  date: '2026-07-03',
  kind: 'unpaid',
  hours: '8',
  minutes: '0',
};

test('entry duration uses exact whole hours/minutes and validates the 24-hour bound', () => {
  assert.equal(parseEntryDuration('1', '17'), 77);
  assert.equal(parseEntryDuration('', '1'), 1);
  assert.equal(parseEntryDuration('24', ''), 1440);
  for (const args of [
    ['', ''],
    ['0', '0'],
    ['1.5', '0'],
    ['1', '60'],
    ['24', '1'],
    ['-1', '0'],
    ['1e1', '0'],
  ])
    assert.throws(() => parseEntryDuration(...args), /INVALID_ENTRY_DURATION/);
});

test('custom period navigation respects employment, current period and year boundary', () => {
  const period = customPayPeriodBounds('2025-12', 26);
  assert.equal(adjacentSimplePeriod(period, '2026-02-01', '2025-12-26', -1), null);
  assert.equal(adjacentSimplePeriod(period, '2026-02-01', '2025-11-26', -1), '2025-11');
  assert.equal(adjacentSimplePeriod(period, '2026-02-01', '2025-11-26', 1), '2026-01');
  assert.equal(
    adjacentSimplePeriod(customPayPeriodBounds('2026-01', 26), '2026-02-01', '2025-11-26', 1),
    null,
  );
});

test('daily entry forms save both types into the same persisted estimate', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const ot = buildSimpleEntryChange(initial, julyPeriod, todayForEntries, overtimeDraft);
  assert.equal(ot.entry.id, 'ot_2');
  const withOt = await appendSimpleEarningsChange(store(db), initial.revision, ot);
  const leave = buildSimpleEntryChange(withOt, julyPeriod, todayForEntries, leaveDraft);
  const saved = await appendSimpleEarningsChange(store(db), withOt.revision, leave);
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    4_377_500,
  );
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
  assert.equal(simplePeriodEntries(saved, julyPeriod).length, 2);
});

test('entry dates must be actual dates within selected period and employment', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  for (const date of ['2026-06-30', '2026-08-01', '2026-07-32'])
    assert.throws(() =>
      buildSimpleEntryChange(initial, julyPeriod, todayForEntries, { ...overtimeDraft, date }),
    );
  assert.throws(
    () => buildSimpleEntryChange(initial, julyPeriod, '2026-07-01', overtimeDraft),
    /ENTRY_DATE_OUTSIDE_PERIOD/,
  );
  assert.throws(
    () =>
      buildSimpleEntryChange(initial, customPayPeriodBounds('2016-06', 1), todayForEntries, {
        ...overtimeDraft,
        date: '2016-06-30',
      }),
    /ENTRY_DATE_OUTSIDE_PERIOD/,
  );
});

test('edit form retains original entry identity and all integer minutes; removal appends audit', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const saved = await appendSimpleEarningsChange(
    store(db),
    1,
    buildSimpleEntryChange(initial, julyPeriod, todayForEntries, overtimeDraft),
  );
  const original = rows(db).find((row) => row.key.endsWith('00000002')).value;
  const row = simplePeriodEntries(saved, julyPeriod)[0];
  const draft = simpleEntryDraft(row);
  assert.deepEqual(draft, overtimeDraft);
  const change = buildSimpleEntryChange(
    saved,
    julyPeriod,
    todayForEntries,
    { ...draft, minutes: '17' },
    row.entry.id,
  );
  assert.equal(change.entry.id, row.entry.id);
  const edited = await appendSimpleEarningsChange(store(db), 2, change);
  assert.equal(edited.inputs.overtime[0].minutes, 77);
  const removed = await appendSimpleEarningsChange(store(db), 3, {
    kind: 'remove_overtime',
    id: row.entry.id,
  });
  assert.deepEqual(simplePeriodEntries(removed, julyPeriod), []);
  assert.equal(rows(db).find((row) => row.key.endsWith('00000002')).value, original);
});

test('one charged paid leave day ignores stale duration; duplicate and overtime conflict rejected', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const paid = buildSimpleEntryChange(initial, julyPeriod, todayForEntries, {
    ...leaveDraft,
    kind: 'annual',
  });
  assert.equal(paid.entry.unpaidMinutes, null);
  const saved = await appendSimpleEarningsChange(store(db), 1, paid);
  const before = rows(db);
  assert.throws(
    () => buildSimpleEntryChange(saved, julyPeriod, todayForEntries, leaveDraft),
    /DUPLICATE_LEAVE/,
  );
  assert.throws(
    () =>
      buildSimpleEntryChange(saved, julyPeriod, todayForEntries, {
        ...overtimeDraft,
        date: leaveDraft.date,
      }),
    /SIMPLE_LEAVE_OVERTIME_CONFLICT/,
  );
  assert.deepEqual(rows(db), before);
});

test('daily overtime sum limit and unknown edit id reject before save', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const saved = await appendSimpleEarningsChange(
    store(db),
    1,
    buildSimpleEntryChange(initial, julyPeriod, todayForEntries, {
      ...overtimeDraft,
      hours: '24',
      minutes: '',
    }),
  );
  assert.throws(
    () => buildSimpleEntryChange(saved, julyPeriod, todayForEntries, overtimeDraft),
    /OVERTIME_DAILY_LIMIT/,
  );
  assert.throws(
    () => buildSimpleEntryChange(saved, julyPeriod, todayForEntries, overtimeDraft, 'missing'),
    /ENTRY_NOT_IN_PERIOD/,
  );
  assert.equal(
    buildSimpleEntryChange(
      saved,
      julyPeriod,
      todayForEntries,
      overtimeDraft,
      saved.inputs.overtime[0].id,
    ).entry.minutes,
    75,
  );
});

test('26-to-25 period list is end-exclusive, sorted and never edits another period', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  await appendSimpleEarningsChange(store(db), 1, putOvertime(60, 'a', '2026-07-25'));
  await appendSimpleEarningsChange(store(db), 2, putOvertime(60, 'b', '2026-07-26'));
  await appendSimpleEarningsChange(store(db), 3, putLeave('2026-08-25'));
  const saved = await appendSimpleEarningsChange(
    store(db),
    4,
    putOvertime(60, 'c', '2026-08-26'),
  );
  const period = customPayPeriodBounds('2026-07', 26);
  assert.deepEqual(
    simplePeriodEntries(saved, period).map((row) => row.entry.date),
    ['2026-08-25', '2026-07-26'],
  );
  assert.throws(
    () =>
      buildSimpleEntryChange(
        saved,
        period,
        '2026-08-26',
        { ...overtimeDraft, date: '2026-07-26' },
        'a',
      ),
    /ENTRY_NOT_IN_PERIOD/,
  );
});

test('pay settings preserve exact minute and money input across a draft roundtrip', () => {
  const draft = rateDraft(
    { ...rate, weeklyMinutes: 2701, paidMonthlyMinutes: 13517, netMinorUnits: 4500025 },
    '2026-07-15',
  );
  assert.equal(draft.net, '45000.25');
  assert.equal(draft.weekly, '45:01');
  assert.equal(draft.monthly, '225:17');
  assert.equal(parsePayDuration(draft.weekly), 2701);
  assert.equal(parsePayDuration(draft.monthly), 13517);
  assert.equal(durationInput(null), '');
  assert.equal(parsePayDuration('0:00'), 0);
  assert.equal(parsePayDuration('744:00'), 44640);
  for (const bad of ['', '-1', '1:60', '1:5', '1.25', '745', '744:01'])
    assert.throws(() => parsePayDuration(bad), /INVALID_PAY_DURATION/);
});

test('raise form appends exact rate and does not reprice earlier periods', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const change = buildRateChange(
    initial,
    { ...rateDraft(rate, '2026-08-01'), net: '54000,25', gross: '81000', monthly: '' },
    '2026-08-02',
  );
  const saved = await appendSimpleEarningsChange(store(db), 1, change);
  assert.equal(saved.inputs.profile.rates[1].netMinorUnits, 5_400_025);
  assert.equal(saved.inputs.profile.rates[1].paidMonthlyMinutes, null);
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    4_500_000,
  );
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-08', 1).total.netMinorUnits,
    5_400_025,
  );
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
});

test('raise form rejects duplicate or future date and invalid pay before persistence', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const before = rows(db);
  for (const draft of [
    rateDraft(rate, rate.effectiveFrom),
    rateDraft(rate, '2026-08-03'),
    { ...rateDraft(rate, '2026-08-01'), gross: '1' },
    { ...rateDraft(rate, '2026-08-01'), weekly: '0' },
  ]) {
    assert.throws(() => buildRateChange(initial, draft, '2026-08-02'));
  }
  assert.deepEqual(rows(db), before);
});

test('dated rule form keeps explicit unknown and prior policy intact', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const policy = { effectiveFrom: '2026-08-01', holidayPolicy: null, deductionPolicy: null };
  const saved = await appendSimpleEarningsChange(
    store(db),
    1,
    buildPolicyChange(initial, policy, '2026-08-02'),
  );
  assert.equal(saved.inputs.holidayPolicy, 'double_additional');
  assert.deepEqual(saved.inputs.policyHistory, [policy]);
  assert.throws(
    () => buildPolicyChange(saved, policy, '2026-08-02'),
    /INVALID_SIMPLE_POLICY_HISTORY/,
  );
  assert.throws(
    () => buildPolicyChange(saved, { ...policy, effectiveFrom: '2026-08-03' }, '2026-08-02'),
    /FUTURE_PAY_CHANGE/,
  );
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
});

test('period base form binds actual reviewed period and cannot overwrite regular full salary', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  assert.throws(
    () => buildPeriodBaseChange(initial, julyPeriod, '49500', '74250', '225:00'),
    /SIMPLE_PERIOD_BASE_NOT_APPLICABLE/,
  );
  const raised = await appendSimpleEarningsChange(
    store(db),
    1,
    buildRateChange(
      initial,
      { ...rateDraft(rate, '2026-07-15'), net: '54000', gross: '81000' },
      '2026-08-02',
    ),
  );
  const change = buildPeriodBaseChange(raised, julyPeriod, '49500,25', '74250', '225:17');
  const saved = await appendSimpleEarningsChange(store(db), 2, change);
  assert.equal(saved.inputs.confirmedBases[0].paidMinutes, 13517);
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    4_950_025,
  );
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-08', 1).total.netMinorUnits,
    5_400_000,
  );
  assert.throws(
    () => buildPeriodBaseChange(raised, julyPeriod, '49500', '1', '225'),
    /INVALID_SIMPLE_PERIOD_BASE/,
  );
  assert.throws(
    () => buildPeriodBaseChange(raised, julyPeriod, '49500', '74250', ''),
    /INVALID_PAY_DURATION/,
  );
});

test('stale settings form cannot overwrite a newer journal revision', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const change = buildRateChange(initial, rateDraft(rate, '2026-08-01'), '2026-08-02');
  await appendSimpleEarningsChange(store(db), 1, putOvertime());
  const before = rows(db);
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db), 1, change),
    /STALE_SIMPLE_REVISION/,
  );
  assert.deepEqual(rows(db), before);
});

const reviewDate = '2026-08-02';
const dashboard = (saved) =>
  estimateSimpleDashboard(
    saved.inputs,
    reviewDate,
    1,
    saved.qualifyingLeaveServiceConfirmed,
    saved.severance,
  );
const correctionDraft = (saved) => ({
  ...employmentCorrectionDraft(saved),
  reason: 'Employer records checked',
  leaveService: true,
  severanceService: true,
});

test('historical rate correction keeps original journal and only reprices affected rates', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const raised = await appendSimpleEarningsChange(store(db), 1, {
    kind: 'raise',
    rate: {
      ...rate,
      effectiveFrom: '2026-08-01',
      netMinorUnits: 5_400_000,
      grossMinorUnits: 8_100_000,
    },
  });
  const originals = rows(db).filter((row) => row.key.includes('event:'));
  const change = buildRateCorrection(
    raised,
    rate.effectiveFrom,
    { ...rateDraft(rate, rate.effectiveFrom), net: '46000' },
    'Incorrect initial amount',
    reviewDate,
  );
  const saved = await appendSimpleEarningsChange(store(db), 2, change);
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    4_600_000,
  );
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-08', 1).total.netMinorUnits,
    5_400_000,
  );
  assert.deepEqual(
    rows(db).filter((row) => originals.some((old) => old.key === row.key)),
    originals,
  );
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
});

test('historical correction rejects unknown rate, blank reason and invalid date order', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const saved = await appendSimpleEarningsChange(store(db), 1, {
    kind: 'raise',
    rate: { ...rate, effectiveFrom: '2026-08-01' },
  });
  const before = rows(db);
  assert.throws(
    () =>
      buildRateCorrection(
        saved,
        'missing',
        rateDraft(rate, rate.effectiveFrom),
        'Reason',
        reviewDate,
      ),
    /SIMPLE_RATE_NOT_FOUND/,
  );
  assert.throws(
    () =>
      buildRateCorrection(
        saved,
        rate.effectiveFrom,
        rateDraft(rate, rate.effectiveFrom),
        ' ',
        reviewDate,
      ),
    /INVALID_CORRECTION_REASON/,
  );
  assert.throws(
    () =>
      buildRateCorrection(
        saved,
        '2026-08-01',
        rateDraft(rate, rate.effectiveFrom),
        'Reason',
        reviewDate,
      ),
    /NON_INCREASING_RATE_DATE/,
  );
  assert.deepEqual(rows(db), before);
});

test('correcting a rate invalidates a dependent confirmed transition base', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const raised = await appendSimpleEarningsChange(store(db), 1, {
    kind: 'raise',
    rate: { ...rate, effectiveFrom: '2026-07-15' },
  });
  const confirmed = await appendSimpleEarningsChange(
    store(db),
    2,
    buildPeriodBaseChange(raised, julyPeriod, '45000', '67500', '225'),
  );
  const saved = await appendSimpleEarningsChange(
    store(db),
    3,
    buildRateCorrection(
      confirmed,
      rate.effectiveFrom,
      { ...rateDraft(rate, rate.effectiveFrom), net: '46000' },
      'Corrected pay',
      reviewDate,
    ),
  );
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).basis,
    'automatic_transition_not_payroll',
  );
});

test('employer-reviewed continuous service and updated balance unblock estimates without deleting unpaid leave', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const unpaid = await appendSimpleEarningsChange(store(db), 1, putLeave());
  assert.equal(dashboard(unpaid).annualLeave.reason, 'service_history');
  assert.equal(dashboard(unpaid).severance.reason, 'service_history');
  const draft = {
    ...correctionDraft(unpaid),
    balanceDate: reviewDate,
    remainingDays: '17',
    benefits: '1000',
  };
  const saved = await appendSimpleEarningsChange(
    store(db),
    2,
    buildEmploymentCorrection(unpaid, draft, reviewDate),
  );
  assert.equal(dashboard(saved).annualLeave.remainingDays, 17);
  assert.equal(dashboard(saved).severance.status, 'estimated');
  assert.equal(saved.severance.monthlyBenefitsMinorUnits, 100_000);
  assert.deepEqual(saved.inputs.leave, unpaid.inputs.leave);
  assert.equal(
    estimateSimpleEarningsPeriod(saved.inputs, '2026-07', 1).total.netMinorUnits,
    4_340_000,
  );
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
});

test('new or edited unpaid leave invalidates service confirmation, not wages', async (t) => {
  const db = fixture(t);
  await appendSimpleEarningsChange(store(db), 0, setup);
  const unpaid = await appendSimpleEarningsChange(store(db), 1, putLeave());
  const reviewed = await appendSimpleEarningsChange(
    store(db),
    2,
    buildEmploymentCorrection(unpaid, correctionDraft(unpaid), reviewDate),
  );
  const edited = await appendSimpleEarningsChange(store(db), 3, {
    ...putLeave(),
    entry: { ...putLeave().entry, unpaidMinutes: 240 },
  });
  assert.equal(edited.inputs.serviceReconciledThrough, undefined);
  assert.equal(dashboard(edited).annualLeave.reason, 'service_history');
  assert.equal(dashboard(edited).severance.reason, 'service_history');
  assert.equal(
    estimateSimpleEarningsPeriod(edited.inputs, '2026-07', 1).total.netMinorUnits,
    4_420_000,
  );
  assert.equal(reviewed.inputs.serviceReconciledThrough, reviewDate);
});

test('opening balance review is invalidated by a newly recorded historical annual leave day', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const reviewed = await appendSimpleEarningsChange(
    store(db),
    1,
    buildEmploymentCorrection(
      initial,
      { ...correctionDraft(initial), balanceDate: reviewDate, remainingDays: '12' },
      reviewDate,
    ),
  );
  assert.equal(dashboard(reviewed).annualLeave.remainingDays, 12);
  const changed = await appendSimpleEarningsChange(store(db), 2, {
    kind: 'put_leave',
    entry: { id: 'annual1', date: '2026-07-04', kind: 'annual', unpaidMinutes: null },
  });
  assert.equal(dashboard(changed).annualLeave.reason, 'service_history');
  assert.equal(dashboard(changed).severance.status, 'estimated');
});

test('setup correction rejects conflicting employment and can change initial date atomically', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const corrected = await appendSimpleEarningsChange(
    store(db),
    1,
    buildEmploymentCorrection(
      initial,
      {
        ...correctionDraft(initial),
        startedOn: '2026-02-01',
        initialEffectiveFrom: '2026-02-01',
        balanceDate: '2026-02-01',
      },
      reviewDate,
    ),
  );
  assert.equal(corrected.inputs.profile.employment.startedOn, '2026-02-01');
  assert.equal(corrected.inputs.profile.rates[0].effectiveFrom, '2026-02-01');
  const saved = await appendSimpleEarningsChange(store(db), 2, putOvertime());
  const before = rows(db);
  assert.throws(
    () =>
      buildEmploymentCorrection(
        saved,
        {
          ...correctionDraft(saved),
          startedOn: '2026-08-01',
          initialEffectiveFrom: '2026-08-01',
          balanceDate: reviewDate,
        },
        reviewDate,
      ),
    /CORRECTION_CONFLICTS_WITH_ENTRIES/,
  );
  assert.deepEqual(rows(db), before);
});

test('correction form leaves service unconfirmed by default and rejects stale submission atomically', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const draft = employmentCorrectionDraft(initial);
  assert.equal(draft.leaveService, false);
  assert.equal(draft.severanceService, false);
  const change = buildEmploymentCorrection(
    initial,
    { ...draft, reason: 'Uncertain service' },
    reviewDate,
  );
  const saved = await appendSimpleEarningsChange(store(db), 1, change);
  assert.equal(dashboard(saved).severance.reason, 'service_history');
  assert.equal(dashboard(saved).annualLeave.reason, 'service_history');
  const before = rows(db);
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db), 1, change),
    /STALE_SIMPLE_REVISION/,
  );
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db, true), 2, change),
    /INJECTED_HEAD_FAILURE/,
  );
  assert.deepEqual(rows(db), before);
});

test('journal backup budget counts actual escaped UTF-8 row bytes, not raw event characters', () => {
  const sample = [
    { key: SIMPLE_EARNINGS_PREFIX + 'head', value: '2' },
    {
      key: SIMPLE_EARNINGS_PREFIX + 'event:00000001',
      value: JSON.stringify({ reason: 'İşçi 🌙 \\ " açıklama\n' }),
    },
    { key: 'legacy', value: 'ignored' },
  ];
  const expected = Buffer.byteLength(
    JSON.stringify(sample.slice(0, 2).map((row) => [row.key, row.value])),
    'utf8',
  );
  assert.equal(simpleJournalBackupBytes(sample), expected);
  assert.equal(utf8ByteLength('Türkçe 🌙 界'), Buffer.byteLength('Türkçe 🌙 界'));
  assert.throws(() => utf8ByteLength(String.fromCharCode(0xd800)), /INVALID_UTF8_SURROGATE/);
});

const journalKey = (revision) =>
  SIMPLE_EARNINGS_PREFIX + 'event:' + String(revision).padStart(8, '0');
const journalHead = SIMPLE_EARNINGS_PREFIX + 'head';
function seedJournalRows(db, changes) {
  const insert = db.prepare('INSERT INTO app_settings(key,value) VALUES(?,?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    changes.forEach((change, i) => insert.run(journalKey(i + 1), JSON.stringify(change)));
    insert.run(journalHead, String(changes.length));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

test('capacity rejection leaves exact existing event and head bytes unchanged', async (t) => {
  const db = fixture(t);
  // Legacy-valid event shape with unused payload simulates a heavily edited history.
  const padded = { ...putOvertime(), oldMetadata: 'x'.repeat(28_000) };
  const changes = [setup];
  const projected = (next) => [
    ...next.map((change, i) => ({ key: journalKey(i + 1), value: JSON.stringify(change) })),
    { key: journalHead, value: String(next.length) },
  ];
  while (
    simpleJournalBackupBytes(projected([...changes, padded])) <= SIMPLE_JOURNAL_MAX_BACKUP_BYTES
  )
    changes.push(padded);
  seedJournalRows(db, changes);
  const before = rows(db);
  const current = await readSimpleEarnings(store(db));
  assert.equal(current.revision, changes.length);
  assert.ok(simpleJournalBackupBytes(before) <= SIMPLE_JOURNAL_MAX_BACKUP_BYTES);
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db), current.revision, padded),
    /SIMPLE_JOURNAL_BACKUP_LIMIT/,
  );
  assert.deepEqual(rows(db), before);
  assert.deepEqual(await readSimpleEarnings(store(db)), current);
});

test('old valid oversized journal remains readable, never silently truncated or rewritten', async (t) => {
  const db = fixture(t);
  const padded = { ...putOvertime(), oldMetadata: 'x'.repeat(28_000) };
  seedJournalRows(db, [setup, ...Array(74).fill(padded)]);
  const before = rows(db);
  assert.ok(simpleJournalBackupBytes(before) > SIMPLE_JOURNAL_MAX_BACKUP_BYTES);
  const saved = await readSimpleEarnings(store(db));
  assert.equal(saved.revision, 75);
  assert.equal(saved.inputs.overtime.length, 1);
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db), 75, putOvertime(61)),
    /SIMPLE_JOURNAL_BACKUP_LIMIT/,
  );
  assert.deepEqual(rows(db), before);
});

test('10,000 revision limit rejects writes without damaging readable history', async (t) => {
  const db = fixture(t);
  seedJournalRows(db, [setup, ...Array(SIMPLE_JOURNAL_MAX_EVENTS - 1).fill(putOvertime())]);
  const saved = await readSimpleEarnings(store(db));
  assert.equal(saved.revision, SIMPLE_JOURNAL_MAX_EVENTS);
  const before = rows(db);
  await assert.rejects(
    () => appendSimpleEarningsChange(store(db), saved.revision, putOvertime(61)),
    /SIMPLE_JOURNAL_LIMIT/,
  );
  assert.deepEqual(rows(db), before);
});

test('large multi-year mixed journal replays with exact entries and still rejects invalid intermediate events', () => {
  const changes = [setup];
  const start = Date.UTC(2017, 0, 1);
  for (let i = 0; i < 2500; i++) {
    const date = new Date(start + i * 86400000).toISOString().slice(0, 10);
    changes.push(
      i % 2 === 0
        ? putOvertime(60, 'o' + i, date)
        : {
            kind: 'put_leave',
            entry: { id: 'l' + i, date, kind: 'annual', unpaidMinutes: null },
          },
    );
  }
  const journal = changes.map((change, i) => ({
    key: journalKey(i + 1),
    value: JSON.stringify(change),
  }));
  journal.push({ key: journalHead, value: String(changes.length) });
  const saved = decodeSimpleEarningsJournal(journal);
  assert.equal(saved.revision, 2501);
  assert.equal(saved.inputs.overtime.length, 1250);
  assert.equal(saved.inputs.leave.length, 1250);
  assert.ok(simpleJournalBackupBytes(journal) < SIMPLE_JOURNAL_MAX_BACKUP_BYTES);
  const invalid = [...journal];
  invalid[2] = {
    ...invalid[2],
    value: JSON.stringify({
      kind: 'put_leave',
      entry: { id: 'l1', date: '2017-01-01', kind: 'annual', unpaidMinutes: null },
    }),
  };
  assert.throws(() => decodeSimpleEarningsJournal(invalid), /SIMPLE_LEAVE_OVERTIME_CONFLICT/);
});

test('new same-day opening leave semantics survive journal replay, edit and removal', async (t) => {
  const db = fixture(t);
  const employment = {
    ...setup.setup.profile.employment,
    leaveBalanceAsOf: '2026-07-01',
    openingDayEntriesExcluded: true,
  };
  const initial = await appendSimpleEarningsChange(store(db), 0, {
    ...setup,
    setup: {
      ...setup.setup,
      profile: { ...setup.setup.profile, employment },
      qualifyingLeaveServiceConfirmed: false,
    },
  });
  const display = (value) =>
    displayedAnnualLeaveBalance(
      value.inputs.profile.employment,
      value.inputs.leave,
      '2026-07-01',
      value.qualifyingLeaveServiceConfirmed,
    );
  assert.deepEqual(display(initial), { days: 10, basis: 'recorded' });
  const entry = { id: 'same_day', date: '2026-07-01', kind: 'annual', unpaidMinutes: null };
  const saved = await appendSimpleEarningsChange(store(db), 1, { kind: 'put_leave', entry });
  assert.deepEqual(display(saved), { days: 9, basis: 'recorded' });
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
  const edited = await appendSimpleEarningsChange(store(db), 2, {
    kind: 'put_leave',
    entry: { ...entry, kind: 'paid_other' },
  });
  assert.deepEqual(display(edited), { days: 10, basis: 'recorded' });
  const removed = await appendSimpleEarningsChange(store(db), 3, {
    kind: 'remove_leave',
    id: entry.id,
  });
  assert.deepEqual(display(removed), { days: 10, basis: 'recorded' });
  assert.deepEqual(await readSimpleEarnings(store(db)), removed);
});

test('daily wage setup and dated raise replay without changing earlier rates', async (t) => {
  const db = fixture(t);
  const daily = {
    ...rate,
    unit: 'daily',
    netMinorUnits: 150000,
    grossMinorUnits: 200000,
    paidMonthlyMinutes: null,
    paidDailyMinutes: 450,
  };
  const initial = await appendSimpleEarningsChange(store(db), 0, {
    ...setup,
    setup: { ...setup.setup, profile: { ...setup.setup.profile, rates: [daily] } },
  });
  const draft = rateDraft(daily, '2026-07-01');
  assert.equal(draft.daily, '7:30');
  const saved = await appendSimpleEarningsChange(
    store(db),
    1,
    buildRateChange(initial, { ...draft, net: '1600', gross: '2100' }, '2026-07-25'),
  );
  assert.deepEqual(saved.inputs.profile.rates[0], initial.inputs.profile.rates[0]);
  assert.equal(saved.inputs.profile.rates[1].netMinorUnits, 160000);
  assert.equal(saved.inputs.profile.rates[1].paidDailyMinutes, 450);
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
});

test('recorded period plan is replayable, updates within its period and cannot reopen after rollover', async (t) => {
  const db = fixture(t);
  const { nextPeriodPlan } = await import('../src/domain/simple-planned-hours.ts');
  const { DEFAULT_TEMPLATES } = await import('../src/domain/shift-engine.ts');
  const schedule = {
    pattern: { anchorDate: '2026-07-01', days: ['morning'] },
    templates: DEFAULT_TEMPLATES,
    overrides: {},
    timeZone: 'Europe/Istanbul',
  };
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const plan = nextPeriodPlan([], schedule, '2026-07-20', 1);
  const first = await appendSimpleEarningsChange(store(db), initial.revision, {
    kind: 'record_period_plan',
    plan,
  });
  assert.equal(nextPeriodPlan(first.inputs.recordedPlans, schedule, '2026-07-21', 1), null);
  const revised = {
    ...schedule,
    templates: schedule.templates.map((row) =>
      row.id === 'morning' ? { ...row, breakMinutes: 30 } : row,
    ),
  };
  const secondPlan = nextPeriodPlan(first.inputs.recordedPlans, revised, '2026-07-25', 1);
  const second = await appendSimpleEarningsChange(store(db), first.revision, {
    kind: 'record_period_plan',
    plan: secondPlan,
  });
  const august = nextPeriodPlan(second.inputs.recordedPlans, schedule, '2026-08-01', 1);
  const third = await appendSimpleEarningsChange(store(db), second.revision, {
    kind: 'record_period_plan',
    plan: august,
  });
  assert.deepEqual(await readSimpleEarnings(store(db)), third);
  assert.equal(third.inputs.recordedPlans[0].totalMinutes, 31 * 450);
  assert.equal(nextPeriodPlan(third.inputs.recordedPlans, schedule, '2026-07-31', 1), null);
  const before = rows(db);
  await assert.rejects(
    appendSimpleEarningsChange(store(db), third.revision, {
      kind: 'record_period_plan',
      plan: { ...plan, observedOn: '2026-07-31' },
    }),
    /HISTORICAL_PERIOD_PLAN_LOCKED/,
  );
  assert.deepEqual(rows(db), before);
  await assert.rejects(
    appendSimpleEarningsChange(store(db), third.revision, {
      kind: 'record_period_plan',
      plan: { ...august, totalMinutes: 1 },
    }),
    /INVALID_PERIOD_PLAN_TOTAL/,
  );
  assert.deepEqual(rows(db), before);
});

test('custom period plan validates exact dates across leap February and rejects mismatched observation', async () => {
  const { validateRecordedPeriodPlan, nextPeriodPlan } =
    await import('../src/domain/simple-planned-hours.ts');
  const { DEFAULT_TEMPLATES } = await import('../src/domain/shift-engine.ts');
  const schedule = {
    pattern: { anchorDate: '2028-02-26', days: ['morning'] },
    templates: DEFAULT_TEMPLATES,
    overrides: {},
    timeZone: 'Europe/Istanbul',
  };
  const plan = nextPeriodPlan([], schedule, '2028-03-01', 26);
  assert.equal(plan.periodKey, '2028-02');
  assert.equal(Object.keys(plan.dailyMinutes).length, 29);
  assert.ok(Object.hasOwn(plan.dailyMinutes, '2028-02-29'));
  assert.equal(plan.dailyMinutes['2028-03-25'], 480);
  assert.throws(
    () => validateRecordedPeriodPlan({ ...plan, observedOn: '2028-03-26' }),
    /PLAN_OBSERVATION_OUTSIDE_PERIOD/,
  );
  assert.throws(
    () =>
      validateRecordedPeriodPlan({
        ...plan,
        dailyMinutes: { ...plan.dailyMinutes, '2028-03-26': 0 },
      }),
    /INVALID_PERIOD_PLAN_TOTAL/,
  );
});

test('minimal profile can add a tracked leave balance later without inventing service or age', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, {
    ...setup,
    setup: {
      ...setup.setup,
      profile: {
        employment: {
          ...setup.setup.profile.employment,
          birthDate: null,
          startedOn: '2026-07-01',
          startedOnKnown: false,
          leaveBalanceAsOf: '2026-07-01',
          remainingAnnualLeaveDays: 0,
          openingBalanceKnown: false,
          openingDayEntriesExcluded: true,
        },
        rates: [
          {
            ...rate,
            effectiveFrom: '2026-07-01',
            grossMinorUnits: rate.netMinorUnits,
            grossKnown: false,
          },
        ],
      },
      qualifyingLeaveServiceConfirmed: false,
      severance: { ...setup.setup.severance, qualifyingServiceConfirmed: false },
    },
  });
  assert.equal(dashboard(initial).earnings.total.netMinorUnits, 4500000);
  assert.equal(dashboard(initial).severance.reason, 'service_history');
  const corrected = await appendSimpleEarningsChange(
    store(db),
    1,
    buildEmploymentCorrection(
      initial,
      {
        ...employmentCorrectionDraft(initial),
        balanceDate: '2026-07-25',
        remainingDays: '12',
        reason: 'Set balance',
      },
      '2026-07-25',
    ),
  );
  const later = await appendSimpleEarningsChange(store(db), 2, {
    kind: 'put_leave',
    entry: { id: 'newannual', date: '2026-07-26', kind: 'annual', unpaidMinutes: null },
  });
  const balance = (saved) =>
    displayedAnnualLeaveBalance(
      saved.inputs.profile.employment,
      saved.inputs.leave,
      '2026-08-02',
      false,
      saved.inputs.serviceReconciledThrough,
    );
  assert.deepEqual(balance(corrected), { days: 12, basis: 'recorded' });
  assert.deepEqual(balance(later), { days: 11, basis: 'recorded' });
  const historical = await appendSimpleEarningsChange(store(db), 3, {
    kind: 'put_leave',
    entry: { id: 'oldannual', date: '2026-07-24', kind: 'annual', unpaidMinutes: null },
  });
  assert.equal(balance(historical), null);
  assert.deepEqual(await readSimpleEarnings(store(db)), historical);
});

test('atomic MVP settings batch replays existing events and rolls back a failing second change', async (t) => {
  const db = fixture(t);
  const initial = await appendSimpleEarningsChange(store(db), 0, setup);
  const before = rows(db);
  const raise = {
    kind: 'raise',
    rate: { ...rate, effectiveFrom: '2026-08-01', netMinorUnits: 4900000 },
  };
  await assert.rejects(
    () => appendSimpleEarningsChanges(store(db), 1, [raise, setup]),
    /SIMPLE_SETUP_EXISTS/,
  );
  assert.deepEqual(rows(db), before);
  const saved = await appendSimpleEarningsChanges(store(db), initial.revision, [
    raise,
    putOvertime(),
  ]);
  assert.equal(saved.revision, 3);
  assert.deepEqual(await readSimpleEarnings(store(db)), saved);
  assert.equal(saved.inputs.profile.rates[0].netMinorUnits, 4500000);
  assert.equal(saved.inputs.profile.rates[1].netMinorUnits, 4900000);
  assert.equal(saved.inputs.overtime.length, 1);
});

test('MVP legacy inclusive balance changes on same-day and backdated annual entries, edit and deletion', async (t) => {
  const db = fixture(t);
  const today = '2026-12-06';
  const period = customPayPeriodBounds('2026-12', 1);
  const oldSetup = {
    ...setup,
    setup: {
      ...setup.setup,
      profile: {
        ...setup.setup.profile,
        employment: {
          ...setup.setup.profile.employment,
          leaveBalanceAsOf: today,
          remainingAnnualLeaveDays: 12,
        },
      },
      qualifyingLeaveServiceConfirmed: false,
    },
  };
  let current = await appendSimpleEarningsChange(store(db), 0, oldSetup);
  const original = rows(db).find((row) => row.key === journalKey(1)).value;
  assert.equal(mvpLeaveDays(current, today), 12);
  const draft = { type: 'leave', kind: 'annual', date: today, hours: '', minutes: '' };
  assert.deepEqual(previewMvpAnnualLeaveImpact(current, period, today, draft), {
    days: 11,
    basis: 'recorded',
  });
  const change = buildSimpleEntryChange(current, period, today, draft);
  current = await appendSimpleEarningsChange(store(db), current.revision, change);
  assert.equal(mvpLeaveDays(current, today), 11);
  const backdated = { ...draft, date: '2026-12-04' };
  assert.equal(
    previewMvpAnnualLeaveImpact(current, period, today, backdated, change.entry.id).days,
    11,
  );
  current = await appendSimpleEarningsChange(
    store(db),
    current.revision,
    buildSimpleEntryChange(current, period, today, backdated, change.entry.id),
  );
  assert.equal(mvpLeaveDays(await readSimpleEarnings(store(db)), today), 11);
  const second = buildSimpleEntryChange(current, period, today, draft);
  current = await appendSimpleEarningsChange(store(db), current.revision, second);
  assert.equal(mvpLeaveDays(current, today), 10);
  current = await appendSimpleEarningsChange(store(db), current.revision, {
    kind: 'remove_leave',
    id: second.entry.id,
  });
  assert.equal(mvpLeaveDays(current, today), 11);
  current = await appendSimpleEarningsChange(store(db), current.revision, {
    kind: 'remove_leave',
    id: change.entry.id,
  });
  assert.equal(mvpLeaveDays(current, today), 12);
  assert.equal(rows(db).find((row) => row.key === journalKey(1)).value, original);
  assert.equal(mvpLeaveDays(await readSimpleEarnings(store(db)), today), 12);
});

test('manual balance correction includes existing same-day and earlier leave exactly once; later deletion credits a day', async (t) => {
  const db = fixture(t);
  const today = '2026-12-06';
  const initial = buildMvpPaySetup('45000', '12', today, 1);
  let current = await appendSimpleEarningsChange(store(db), 0, {
    kind: 'setup',
    setup: initial,
  });
  for (const [id, date] of [
    ['past', '2026-12-04'],
    ['same', today],
  ]) {
    current = await appendSimpleEarningsChange(store(db), current.revision, {
      kind: 'put_leave',
      entry: { id, date, kind: 'annual', unpaidMinutes: null },
    });
  }
  assert.equal(mvpLeaveDays(current, today), 10);
  current = await appendSimpleEarningsChanges(
    store(db),
    current.revision,
    buildMvpPayChanges(current, '45000', '20', today, today),
  );
  assert.equal(mvpLeaveDays(current, today), 20);
  const corrected = current;
  current = await appendSimpleEarningsChange(store(db), current.revision, {
    kind: 'remove_leave',
    id: 'past',
  });
  assert.equal(mvpLeaveDays(current, today), 21);
  current = await appendSimpleEarningsChange(store(db), current.revision, {
    kind: 'remove_leave',
    id: 'same',
  });
  assert.equal(mvpLeaveDays(current, today), 22);
  current = await appendSimpleEarningsChange(store(db), current.revision, {
    kind: 'put_leave',
    entry: { id: 'newpast', date: '2026-12-03', kind: 'annual', unpaidMinutes: null },
  });
  assert.equal(mvpLeaveDays(current, today), 21);
  assert.equal(mvpLeaveDays(await readSimpleEarnings(store(db)), today), 21);
  assert.equal(corrected.inputs.leave.length, 2);
});

test('MVP unpaid and other paid leave do not reduce balance, unknown remains unknown, and deficit stays visible', async (t) => {
  const db = fixture(t);
  const today = '2026-12-06';
  const initial = buildMvpPaySetup('45000', '0', today, 1);
  let current = await appendSimpleEarningsChange(store(db), 0, {
    kind: 'setup',
    setup: initial,
  });
  const period = customPayPeriodBounds('2026-12', 1);
  const unpaid = {
    type: 'leave',
    kind: 'unpaid',
    date: '2026-12-04',
    hours: '1',
    minutes: '0',
  };
  assert.equal(previewMvpAnnualLeaveImpact(current, period, today, unpaid), null);
  const change = buildSimpleEntryChange(current, period, today, unpaid);
  current = await appendSimpleEarningsChange(store(db), current.revision, change);
  assert.equal(mvpLeaveDays(current, today), 0);
  const annual = { ...unpaid, kind: 'annual' };
  assert.equal(
    previewMvpAnnualLeaveImpact(current, period, today, annual, change.entry.id).days,
    -1,
  );
  current = await appendSimpleEarningsChange(
    store(db),
    current.revision,
    buildSimpleEntryChange(current, period, today, annual, change.entry.id),
  );
  assert.equal(mvpLeaveDays(current, today), -1);
  assert.deepEqual(buildMvpPayChanges(current, '45000', '-1', today, today), []);
  current = await appendSimpleEarningsChange(store(db), current.revision, {
    kind: 'put_leave',
    entry: { ...change.entry, kind: 'paid_other', unpaidMinutes: null },
  });
  assert.equal(mvpLeaveDays(current, today), 0);
  const unknown = buildMvpPaySetup('45000', '', today, 1);
  assert.equal(
    mvpLeaveDays(
      {
        ...current,
        mvpLeaveCredit: null,
        inputs: { ...current.inputs, profile: unknown.profile },
      },
      today,
    ),
    null,
  );
});
