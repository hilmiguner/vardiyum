import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMvpPaySetup,
  buildMvpPayChanges,
  mvpLeaveDays,
} from '../src/domain/simple-mvp-pay.ts';
import { estimateSimplePayDashboard } from '../src/domain/simple-earnings.ts';

const today = '2026-12-06';
const setup = buildMvpPaySetup('45000', '12', today, 1);
const stored = {
  revision: 1,
  inputs: {
    profile: setup.profile,
    holidayPolicy: setup.holidayPolicy,
    deductionPolicy: setup.deductionPolicy,
    overtime: [
      { id: 'a', date: '2026-12-02', kind: 'extra', minutes: 120 },
      { id: 'b', date: '2026-12-03', kind: 'holiday', minutes: 60 },
    ],
    leave: [
      { id: 'c', date: '2026-12-04', kind: 'unpaid', unpaidMinutes: 60 },
      { id: 'd', date: today, kind: 'annual', unpaidMinutes: null },
    ],
  },
  qualifyingLeaveServiceConfirmed: false,
  severance: setup.severance,
};

test('two-input setup uses 225 hours and never invents gross or service', () => {
  const rate = setup.profile.rates[0];
  assert.equal(rate.netMinorUnits, 4500000);
  assert.equal(rate.paidMonthlyMinutes, 13500);
  assert.equal(rate.grossKnown, false);
  assert.equal(setup.profile.employment.startedOnKnown, false);
  assert.equal(setup.qualifyingLeaveServiceConfirmed, false);
  assert.equal(
    buildMvpPaySetup('45000', '', today, 1).profile.employment.openingBalanceKnown,
    false,
  );
});
test('pay dashboard calculates only pay and leave with 1.5x/2x and unpaid deductions', () => {
  const report = estimateSimplePayDashboard(stored.inputs, today, 1, false);
  assert.equal(report.earnings.status, 'estimated');
  assert.equal(report.earnings.total.netMinorUnits, 4580000);
  assert.equal('severance' in report, false);
  assert.equal(mvpLeaveDays(stored, today), 11);
});
test('settings append dated raise without changing original rate, and no-op saves do not write', () => {
  assert.deepEqual(buildMvpPayChanges(stored, '45000', '11', today, today), []);
  const changes = buildMvpPayChanges(stored, '49500', '11', today, today);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'raise');
  assert.equal(changes[0].rate.netMinorUnits, 4950000);
  assert.equal(stored.inputs.profile.rates[0].netMinorUnits, 4500000);
  assert.throws(() => buildMvpPayChanges(stored, '49500', '11', '2026-12-07', today));
});
test('manual balance update counts existing same-day leave once and preserves old entries', () => {
  const changes = buildMvpPayChanges(stored, '45000', '20', today, today);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'correct_setup');
  const next = {
    ...stored,
    inputs: {
      ...stored.inputs,
      profile: { ...setup.profile, employment: changes[0].employment },
    },
  };
  assert.equal(mvpLeaveDays(next, today), 20);
  assert.equal(
    mvpLeaveDays(
      {
        ...next,
        inputs: { ...next.inputs, leave: next.inputs.leave.filter((row) => row.id !== 'd') },
      },
      today,
    ),
    21,
  );
  assert.equal(stored.inputs.leave.length, 2);
  assert.throws(() => buildMvpPayChanges(stored, '45000', '-1', today, today));
});

test('salary and leave can be edited together without discarding dated history', () => {
  const changes = buildMvpPayChanges(stored, '49500', '20', today, today);
  assert.deepEqual(
    changes.map((change) => change.kind),
    ['raise', 'correct_setup'],
  );
  assert.equal(changes[1].initialEffectiveFrom, setup.profile.rates[0].effectiveFrom);
  assert.equal(changes[1].qualifyingLeaveServiceConfirmed, false);
  assert.equal(changes[1].employment.remainingAnnualLeaveDays, 21);
});
