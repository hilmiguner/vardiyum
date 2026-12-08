import {
  estimateAnnualLeaveBalance,
  openingMvpLeaveCredit,
  validateSimpleLeaveEntry,
  type SimpleLeaveEntry,
} from './simple-leave.ts';
import { utf8ByteLength } from './utf8-size.ts';
import {
  validateSimpleOvertimeEntry,
  type HolidayPayPolicy,
  type SimpleOvertimeEntry,
} from './simple-overtime.ts';
import {
  appendSimplePayRate,
  validateSimplePayProfile,
  type SimplePayProfile,
  type SimplePayRate,
  type SimpleEmployment,
} from './simple-pay-profile.ts';
import { calendarOrdinal } from './shift-engine.ts';
import type { SeveranceInput } from './simple-severance.ts';
import type { SimpleEarningsInputs } from './simple-earnings.ts';
import { validateSimplePolicyHistory, type SimplePolicyRevision } from './simple-pay-policy.ts';
import {
  simplePeriodBaseSource,
  validateSimplePeriodBase,
  type SimplePeriodBase,
} from './simple-period-base.ts';

import {
  canObservePeriodPlan,
  recordedPlanFor,
  validateRecordedPeriodPlan,
  type RecordedPeriodPlan,
} from './simple-planned-hours.ts';

export const SIMPLE_EARNINGS_PREFIX = 'simple_earnings_v1:';
const HEAD = SIMPLE_EARNINGS_PREFIX + 'head';
export const SIMPLE_JOURNAL_MAX_EVENTS = 10_000;
// Reserve at least half of the 4M snapshot character budget for other tables.
export const SIMPLE_JOURNAL_MAX_BACKUP_BYTES = 2_000_000;

export interface SimpleSetup {
  profile: SimplePayProfile;
  holidayPolicy: HolidayPayPolicy | null;
  deductionPolicy: 'confirmed_paid_minutes' | null;
  qualifyingLeaveServiceConfirmed: boolean;
  severance: Omit<SeveranceInput, 'asOf'>;
}

export type SimpleEarningsChange =
  | { kind: 'setup'; setup: SimpleSetup }
  | { kind: 'raise'; rate: SimplePayRate }
  | { kind: 'correct_rate'; originalEffectiveFrom: string; rate: SimplePayRate; reason: string }
  | {
      kind: 'correct_setup';
      employment: SimpleEmployment;
      initialEffectiveFrom: string;
      holidayPolicy: HolidayPayPolicy | null;
      deductionPolicy: 'confirmed_paid_minutes' | null;
      qualifyingLeaveServiceConfirmed: boolean;
      severance: Omit<SeveranceInput, 'asOf'>;
      reviewedOn: string;
      reason: string;
    }
  | { kind: 'policy'; policy: SimplePolicyRevision }
  | { kind: 'confirm_period_base'; base: SimplePeriodBase }
  | { kind: 'record_period_plan'; plan: RecordedPeriodPlan }
  | { kind: 'put_overtime'; entry: SimpleOvertimeEntry }
  | { kind: 'put_leave'; entry: SimpleLeaveEntry }
  | { kind: 'remove_overtime'; id: string }
  | { kind: 'remove_leave'; id: string };

export interface SimpleStoredEarnings {
  revision: number;
  /** Derived from existing journal events, not serialized. */
  mvpLeaveCredit?: number | null;
  inputs: SimpleEarningsInputs;
  qualifyingLeaveServiceConfirmed: boolean;
  severance: Omit<SeveranceInput, 'asOf'>;
}

interface SettingRow {
  key: string;
  value: string;
}

export interface SimpleEarningsTransaction {
  getAllAsync<T>(sql: string, ...args: string[]): Promise<T[]>;
  runAsync(sql: string, ...args: string[]): Promise<unknown>;
}

export interface SimpleEarningsStore {
  withExclusiveTransaction<T>(
    operation: (tx: SimpleEarningsTransaction) => Promise<T>,
  ): Promise<T>;
}

function eventKey(revision: number): string {
  return SIMPLE_EARNINGS_PREFIX + 'event:' + String(revision).padStart(8, '0');
}

function validateSetup(setup: SimpleSetup): SimpleStoredEarnings {
  const profile = validateSimplePayProfile(setup.profile);
  if (
    (setup.holidayPolicy !== null &&
      setup.holidayPolicy !== 'double_additional' &&
      setup.holidayPolicy !== 'double_total_base_paid') ||
    (setup.deductionPolicy !== null && setup.deductionPolicy !== 'confirmed_paid_minutes') ||
    typeof setup.qualifyingLeaveServiceConfirmed !== 'boolean'
  )
    throw new Error('INVALID_SIMPLE_SETUP');
  const s = setup.severance;
  if (
    typeof s.qualifyingServiceConfirmed !== 'boolean' ||
    (s.termination !== 'hypothetical' &&
      s.termination !== 'qualifying' &&
      s.termination !== 'not_qualifying') ||
    !Number.isSafeInteger(s.compensationDaysPerYear) ||
    s.compensationDaysPerYear < 30 ||
    s.compensationDaysPerYear > 366 ||
    (s.monthlyBenefitsMinorUnits !== null &&
      (!Number.isSafeInteger(s.monthlyBenefitsMinorUnits) ||
        s.monthlyBenefitsMinorUnits < 0 ||
        s.monthlyBenefitsMinorUnits > 1_000_000_000_000))
  )
    throw new Error('INVALID_SIMPLE_SEVERANCE_SETUP');
  return {
    revision: 1,
    mvpLeaveCredit: openingMvpLeaveCredit(profile.employment, []),
    inputs: {
      profile,
      holidayPolicy: setup.holidayPolicy,
      deductionPolicy: setup.deductionPolicy,
      overtime: [],
      leave: [],
    },
    qualifyingLeaveServiceConfirmed: setup.qualifyingLeaveServiceConfirmed,
    severance: {
      qualifyingServiceConfirmed: s.qualifyingServiceConfirmed,
      termination: s.termination,
      monthlyBenefitsMinorUnits: s.monthlyBenefitsMinorUnits,
      compensationDaysPerYear: s.compensationDaysPerYear,
    },
  };
}

function upsert<T extends { id: string }>(rows: readonly T[], entry: T): T[] {
  return [...rows.filter((row) => row.id !== entry.id), entry];
}

function remove<T extends { id: string }>(rows: readonly T[], id: string): T[] {
  if (!rows.some((row) => row.id === id)) throw new Error('SIMPLE_ENTRY_NOT_FOUND');
  return rows.filter((row) => row.id !== id);
}

function validateCorrectionReason(reason: string) {
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 300)
    throw new Error('INVALID_CORRECTION_REASON');
}

function apply(
  previous: SimpleStoredEarnings | null,
  change: SimpleEarningsChange,
): SimpleStoredEarnings {
  if (change.kind === 'setup') {
    if (previous) throw new Error('SIMPLE_SETUP_EXISTS');
    return validateSetup(change.setup);
  }
  if (!previous) throw new Error('SIMPLE_SETUP_REQUIRED');
  const inputs = { ...previous.inputs };
  let mvpLeaveCredit = previous.mvpLeaveCredit;
  let qualifyingLeaveServiceConfirmed = previous.qualifyingLeaveServiceConfirmed;
  let severance = previous.severance;
  switch (change.kind) {
    case 'raise':
      inputs.profile = appendSimplePayRate(inputs.profile, change.rate);
      break;
    case 'correct_rate': {
      validateCorrectionReason(change.reason);
      const index = inputs.profile.rates.findIndex(
        (row) => row.effectiveFrom === change.originalEffectiveFrom,
      );
      if (index < 0) throw new Error('SIMPLE_RATE_NOT_FOUND');
      inputs.profile = validateSimplePayProfile({
        ...inputs.profile,
        rates: inputs.profile.rates.map((row, i) => (i === index ? change.rate : row)),
      });
      break;
    }
    case 'correct_setup': {
      validateCorrectionReason(change.reason);
      calendarOrdinal(change.reviewedOn);
      if (change.employment.leaveBalanceAsOf > change.reviewedOn)
        throw new Error('FUTURE_OPENING_BALANCE');
      const checked = validateSetup({
        profile: {
          employment: change.employment,
          rates: inputs.profile.rates.map((row, index) =>
            index === 0 ? { ...row, effectiveFrom: change.initialEffectiveFrom } : row,
          ),
        },
        holidayPolicy: change.holidayPolicy,
        deductionPolicy: change.deductionPolicy,
        qualifyingLeaveServiceConfirmed: change.qualifyingLeaveServiceConfirmed,
        severance: change.severance,
      });
      inputs.profile = checked.inputs.profile;
      mvpLeaveCredit = openingMvpLeaveCredit(inputs.profile.employment, inputs.leave);
      inputs.holidayPolicy = checked.inputs.holidayPolicy;
      inputs.deductionPolicy = checked.inputs.deductionPolicy;
      if (inputs.policyHistory)
        inputs.policyHistory = validateSimplePolicyHistory(
          inputs.profile.employment.startedOn,
          inputs.policyHistory,
        );
      qualifyingLeaveServiceConfirmed = checked.qualifyingLeaveServiceConfirmed;
      severance = checked.severance;
      // The user explicitly reconfirmed uninterrupted qualifying service through this date.
      // No duration of nonqualifying service is inferred.
      inputs.serviceReconciledThrough = change.reviewedOn;
      break;
    }
    case 'policy':
      inputs.policyHistory = validateSimplePolicyHistory(inputs.profile.employment.startedOn, [
        ...(inputs.policyHistory ?? []),
        change.policy,
      ]);
      break;
    case 'confirm_period_base': {
      const base = validateSimplePeriodBase(change.base);
      const source = simplePeriodBaseSource(inputs.profile, base.periodKey, base.startDay);
      if (source === null || source !== base.sourceSignature)
        throw new Error('STALE_SIMPLE_PERIOD_BASE');
      inputs.confirmedBases = [
        ...(inputs.confirmedBases ?? []).filter(
          (row) => row.periodKey !== base.periodKey || row.startDay !== base.startDay,
        ),
        base,
      ];
      break;
    }
    case 'record_period_plan': {
      const plan = validateRecordedPeriodPlan(change.plan);
      const plans = inputs.recordedPlans ?? [];
      if (plan.observedOn < inputs.profile.employment.startedOn)
        throw new Error('PLAN_BEFORE_EMPLOYMENT');
      if (!canObservePeriodPlan(plans, plan.observedOn, plan.startDay))
        throw new Error('HISTORICAL_PERIOD_PLAN_LOCKED');
      const old = recordedPlanFor(plans, plan.periodKey, plan.startDay);
      if (old && JSON.stringify(old.dailyMinutes) === JSON.stringify(plan.dailyMinutes))
        throw new Error('DUPLICATE_PERIOD_PLAN');
      inputs.recordedPlans = [
        ...plans.filter(
          (row) => row.periodKey !== plan.periodKey || row.startDay !== plan.startDay,
        ),
        plan,
      ];
      break;
    }
    case 'put_overtime': {
      const entry = validateSimpleOvertimeEntry(change.entry);
      if (entry.date < inputs.profile.employment.startedOn)
        throw new Error('OVERTIME_BEFORE_EMPLOYMENT');
      if (inputs.leave.some((row) => row.date === entry.date))
        throw new Error('SIMPLE_LEAVE_OVERTIME_CONFLICT');
      let minutes = entry.minutes;
      for (const row of inputs.overtime) {
        if (row.id !== entry.id && row.date === entry.date) minutes += row.minutes;
      }
      if (minutes > 1440) throw new Error('OVERTIME_DAILY_LIMIT');
      inputs.overtime = upsert(inputs.overtime, entry);
      break;
    }
    case 'put_leave': {
      const entry = validateSimpleLeaveEntry(inputs.profile.employment, change.entry);
      if (inputs.leave.some((row) => row.id !== entry.id && row.date === entry.date))
        throw new Error('DUPLICATE_LEAVE');
      if (inputs.overtime.some((row) => row.date === entry.date))
        throw new Error('SIMPLE_LEAVE_OVERTIME_CONFLICT');
      inputs.leave = upsert(inputs.leave, entry);
      break;
    }
    case 'remove_overtime':
      inputs.overtime = remove(inputs.overtime, change.id);
      break;
    case 'remove_leave':
      inputs.leave = remove(inputs.leave, change.id);
      break;
    default:
      throw new Error('INVALID_SIMPLE_CHANGE');
  }
  if (change.kind === 'put_leave' || change.kind === 'remove_leave') {
    const id = change.kind === 'put_leave' ? change.entry.id : change.id;
    const before = previous.inputs.leave.find((row) => row.id === id);
    const after = inputs.leave.find((row) => row.id === id);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      // Historical changes can invalidate a prior employer review. Never delete the source leave.
      if (
        [before, after].some(
          (row) =>
            row?.kind === 'unpaid' &&
            inputs.serviceReconciledThrough !== undefined &&
            row.date <= inputs.serviceReconciledThrough,
        )
      ) {
        delete inputs.serviceReconciledThrough;
        qualifyingLeaveServiceConfirmed = false;
        severance = { ...severance, qualifyingServiceConfirmed: false };
      }
      if (
        (previous.inputs.serviceReconciledThrough !== undefined ||
          inputs.profile.employment.openingBalanceReviewed) &&
        [before, after].some(
          (row) =>
            row?.kind === 'annual' && row.date <= inputs.profile.employment.leaveBalanceAsOf,
        )
      ) {
        qualifyingLeaveServiceConfirmed = false;
        if (inputs.profile.employment.openingBalanceReviewed) {
          const employment = { ...inputs.profile.employment };
          delete employment.openingBalanceReviewed;
          inputs.profile = { ...inputs.profile, employment };
        }
      }
    }
  }
  // Individual entry writes validate only the changed row and affected day.
  // A corrected employment start can invalidate previously accepted rows.
  if (change.kind === 'correct_setup') {
    const daily = new Map<string, number>();
    for (const entry of inputs.overtime) {
      if (entry.date < inputs.profile.employment.startedOn)
        throw new Error('OVERTIME_BEFORE_EMPLOYMENT');
      const minutes = (daily.get(entry.date) ?? 0) + entry.minutes;
      if (minutes > 1440) throw new Error('OVERTIME_DAILY_LIMIT');
      daily.set(entry.date, minutes);
    }
    // The balance engine validates all leave rows before returning a blocked
    // estimate. No legal entitlement assumption is made during persistence.
    estimateAnnualLeaveBalance(
      inputs.profile.employment,
      inputs.leave,
      inputs.profile.employment.leaveBalanceAsOf,
      false,
    );
    if (inputs.leave.some((entry) => daily.has(entry.date)))
      throw new Error('SIMPLE_LEAVE_OVERTIME_CONFLICT');
  }
  return {
    ...previous,
    revision: previous.revision + 1,
    mvpLeaveCredit,
    inputs,
    qualifyingLeaveServiceConfirmed,
    severance,
  };
}

/** Replay a contiguous append-only journal; unknown or damaged keys fail closed. */
export function decodeSimpleEarningsJournal(
  rows: readonly SettingRow[],
): SimpleStoredEarnings | null {
  const owned = rows.filter((row) => row.key.startsWith(SIMPLE_EARNINGS_PREFIX));
  if (!owned.length) return null;
  const values = new Map(owned.map((row) => [row.key, row.value]));
  const head = values.get(HEAD);
  if (
    values.size !== owned.length ||
    head === undefined ||
    !/^[1-9][0-9]*$/.test(head) ||
    Number(head) > SIMPLE_JOURNAL_MAX_EVENTS ||
    values.size !== Number(head) + 1
  )
    throw new Error('INVALID_SIMPLE_JOURNAL');
  let current: SimpleStoredEarnings | null = null;
  for (let revision = 1; revision <= Number(head); revision++) {
    const raw = values.get(eventKey(revision));
    if (typeof raw !== 'string' || raw.length > 30_000) throw new Error('INVALID_SIMPLE_EVENT');
    const change = JSON.parse(raw) as SimpleEarningsChange;
    current = apply(current, change);
  }
  return current;
}

export function simpleJournalBackupBytes(rows: readonly SettingRow[]): number {
  // Exactly escaped [key,value] rows including array separators.
  let bytes = 2;
  let count = 0;
  for (const row of rows) {
    if (!row.key.startsWith(SIMPLE_EARNINGS_PREFIX)) continue;
    bytes += utf8ByteLength(JSON.stringify([row.key, row.value])) + (count++ ? 1 : 0);
  }
  return bytes;
}

async function readRows(tx: SimpleEarningsTransaction): Promise<SettingRow[]> {
  return tx.getAllAsync<SettingRow>(
    'SELECT key, value FROM app_settings WHERE substr(key, 1, ?) = ?',
    // Use the exact literal prefix, not LIKE with wildcard underscores.
    // SQLite converts this bound string to an integer for substr().
    String(SIMPLE_EARNINGS_PREFIX.length),
    SIMPLE_EARNINGS_PREFIX,
  );
}

async function read(tx: SimpleEarningsTransaction): Promise<SimpleStoredEarnings | null> {
  return decodeSimpleEarningsJournal(await readRows(tx));
}

export function readSimpleEarnings(store: SimpleEarningsStore) {
  return store.withExclusiveTransaction(read);
}

/** One event and its head update commit together; a stale screen cannot overwrite. */
export function appendSimpleEarningsChange(
  store: SimpleEarningsStore,
  expectedRevision: number,
  change: SimpleEarningsChange,
): Promise<SimpleStoredEarnings> {
  return store.withExclusiveTransaction(async (tx) => {
    const rows = await readRows(tx);
    const previous = decodeSimpleEarningsJournal(rows);
    if ((previous?.revision ?? 0) !== expectedRevision)
      throw new Error('STALE_SIMPLE_REVISION');
    const serialized = JSON.stringify(change);
    if (typeof serialized !== 'string' || serialized.length > 30_000)
      throw new Error('INVALID_SIMPLE_EVENT');
    const next = apply(previous, JSON.parse(serialized) as SimpleEarningsChange);
    if (next.revision > SIMPLE_JOURNAL_MAX_EVENTS) throw new Error('SIMPLE_JOURNAL_LIMIT');
    const projected = [
      ...rows.filter((row) => row.key !== HEAD),
      { key: eventKey(next.revision), value: serialized },
      { key: HEAD, value: String(next.revision) },
    ];
    if (simpleJournalBackupBytes(projected) > SIMPLE_JOURNAL_MAX_BACKUP_BYTES)
      throw new Error('SIMPLE_JOURNAL_BACKUP_LIMIT');
    await tx.runAsync(
      'INSERT INTO app_settings (key, value) VALUES (?, ?)',
      eventKey(next.revision),
      serialized,
    );
    await tx.runAsync(
      'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      HEAD,
      String(next.revision),
    );
    const verified = await read(tx);
    if (!verified || JSON.stringify(verified) !== JSON.stringify(next))
      throw new Error('SIMPLE_JOURNAL_READBACK_FAILED');
    return verified;
  });
}

/** A multi-field settings save must commit all existing event types or none. */
export function appendSimpleEarningsChanges(
  store: SimpleEarningsStore,
  expectedRevision: number,
  changes: readonly SimpleEarningsChange[],
): Promise<SimpleStoredEarnings> {
  return store.withExclusiveTransaction(async (tx) => {
    const nested: SimpleEarningsStore = {
      withExclusiveTransaction: (operation) => operation(tx),
    };
    let saved = await readSimpleEarnings(nested);
    if (!saved || saved.revision !== expectedRevision) throw new Error('STALE_SIMPLE_REVISION');
    for (const change of changes) {
      saved = await appendSimpleEarningsChange(nested, saved.revision, change);
    }
    return saved;
  });
}
