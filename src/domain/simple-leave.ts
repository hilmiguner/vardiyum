import { customPayPeriodBounds } from './pay-period.ts';
import { calendarOrdinal } from './shift-engine.ts';
import {
  simplePolicyOn,
  validateSimplePolicyHistory,
  type SimplePolicyRevision,
} from './simple-pay-policy.ts';
import {
  simplePayRateOn,
  simpleAdjustmentDivisor,
  validateSimpleEmployment,
  validateSimplePayProfile,
  type SimpleEmployment,
  type SimplePayProfile,
  type SimplePayRate,
} from './simple-pay-profile.ts';

export type SimpleLeaveKind = 'annual' | 'paid_other' | 'unpaid';

/** One explicitly charged civil day; never infer leave from a date range. */
export interface SimpleLeaveEntry {
  readonly id: string;
  readonly date: string;
  readonly kind: SimpleLeaveKind;
  /** Confirmed unpaid payroll minutes; null for paid leave. */
  readonly unpaidMinutes: number | null;
}

export type AnnualLeaveBalance =
  | {
      status: 'blocked';
      reason: 'service_history' | 'before_opening_balance' | 'insufficient_days';
    }
  | {
      status: 'estimated';
      openingDays: number;
      accruedDays: number;
      usedDays: number;
      remainingDays: number;
      grants: readonly { date: string; days: number; serviceYears: number }[];
    };

export type SimpleLeaveDeduction =
  | {
      status: 'blocked';
      reason:
        'missing_rate' | 'missing_paid_hours' | 'deduction_policy' | 'deduction_exceeds_base';
    }
  | { status: 'estimated'; netMinorUnits: number; grossMinorUnits: number };

const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;
const MAX_MONEY = 1_000_000_000_000n;

function checkDate(value: string): void {
  if (typeof value !== 'string' || value.startsWith('0000')) throw new Error('INVALID_DATE');
  calendarOrdinal(value);
}

function anniversary(date: string, year: number): string {
  const prefix = String(year).padStart(4, '0');
  const suffix = date.slice(4);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  // Explicit estimate convention for Feb 29 in a non-leap year.
  return prefix + (suffix === '-02-29' && !leap ? '-02-28' : suffix);
}

function yearsOn(start: string, day: string): number {
  const year = Number(day.slice(0, 4));
  return year - Number(start.slice(0, 4)) - (day < anniversary(start, year) ? 1 : 0);
}

function validateEntries(
  employment: SimpleEmployment,
  entries: readonly SimpleLeaveEntry[],
): SimpleLeaveEntry[] {
  const ids = new Set<string>();
  const dates = new Set<string>();
  return entries.map((entry) => {
    checkDate(entry.date);
    if (!ID.test(entry.id) || typeof entry.id !== 'string') throw new Error('INVALID_LEAVE_ID');
    if (entry.date < employment.startedOn) throw new Error('LEAVE_BEFORE_EMPLOYMENT');
    if (ids.has(entry.id) || dates.has(entry.date)) throw new Error('DUPLICATE_LEAVE');
    ids.add(entry.id);
    dates.add(entry.date);
    if (entry.kind !== 'annual' && entry.kind !== 'paid_other' && entry.kind !== 'unpaid')
      throw new Error('INVALID_LEAVE_KIND');
    if (entry.kind === 'unpaid') {
      if (
        entry.unpaidMinutes === null ||
        !Number.isSafeInteger(entry.unpaidMinutes) ||
        entry.unpaidMinutes < 1 ||
        entry.unpaidMinutes > 1440
      )
        throw new Error('INVALID_UNPAID_MINUTES');
    } else if (entry.unpaidMinutes !== null) {
      throw new Error('PAID_LEAVE_CANNOT_DEDUCT');
    }
    return { ...entry };
  });
}

export function validateSimpleLeaveEntry(
  employment: SimpleEmployment,
  entry: SimpleLeaveEntry,
): SimpleLeaveEntry {
  return validateEntries(employment, [entry])[0];
}

/** Turkey general-worker estimate. Special categories need a confirmed override. */
export function annualEntitlementDays(
  serviceYears: number,
  age: number,
  override: number | null,
) {
  if (
    !Number.isSafeInteger(serviceYears) ||
    serviceYears < 1 ||
    !Number.isSafeInteger(age) ||
    age < 0 ||
    (override !== null && (!Number.isSafeInteger(override) || override < 1 || override > 366))
  )
    throw new Error('INVALID_LEAVE_ENTITLEMENT');
  const standard = serviceYears >= 15 ? 26 : serviceYears > 5 ? 20 : 14;
  return Math.max(standard, age <= 18 || age >= 50 ? 20 : 0, override ?? 0);
}

function afterOpeningBalance(employment: SimpleEmployment, date: string): boolean {
  return (
    date > employment.leaveBalanceAsOf ||
    (employment.openingDayEntriesExcluded === true && date === employment.leaveBalanceAsOf)
  );
}

/** Replay-time credit: only annual entries already included in the snapshot are credited. */
export function openingMvpLeaveCredit(
  employment: SimpleEmployment,
  entries: readonly SimpleLeaveEntry[],
): number | null {
  if (employment.openingBalanceKnown === false) return null;
  const included = entries.filter(
    (row) => row.kind === 'annual' && !afterOpeningBalance(employment, row.date),
  ).length;
  return employment.remainingAnnualLeaveDays + included;
}

/**
 * Recompute from a confirmed inclusive opening snapshot. No grant writes,
 * no double accrual on reopen. Only confirmed uninterrupted qualifying
 * service is supported; nonqualifying absences require employer reconciliation.
 */
export function estimateAnnualLeaveBalance(
  employment: SimpleEmployment,
  entries: readonly SimpleLeaveEntry[],
  asOf: string,
  continuousQualifyingServiceConfirmed: boolean,
  serviceReconciledThrough?: string,
): AnnualLeaveBalance {
  const checked = validateSimpleEmployment(employment);
  checkDate(asOf);
  const rows = validateEntries(checked, entries);
  if (serviceReconciledThrough !== undefined) checkDate(serviceReconciledThrough);
  if (asOf < checked.leaveBalanceAsOf)
    return { status: 'blocked', reason: 'before_opening_balance' };
  if (
    checked.openingBalanceKnown === false ||
    checked.startedOnKnown === false ||
    checked.birthDate === null ||
    continuousQualifyingServiceConfirmed !== true ||
    rows.some(
      (row) =>
        row.kind === 'unpaid' &&
        afterOpeningBalance(checked, row.date) &&
        row.date <= asOf &&
        (serviceReconciledThrough === undefined || row.date > serviceReconciledThrough),
    )
  )
    return { status: 'blocked', reason: 'service_history' };

  const grants: { date: string; days: number; serviceYears: number }[] = [];
  const startYear = Number(checked.startedOn.slice(0, 4));
  const endYear = Number(asOf.slice(0, 4));
  for (let year = startYear + 1; year <= endYear; year++) {
    const date = anniversary(checked.startedOn, year);
    if (date <= checked.leaveBalanceAsOf || date > asOf) continue;
    const serviceYears = year - startYear;
    const days = annualEntitlementDays(
      serviceYears,
      yearsOn(checked.birthDate, date),
      checked.annualLeaveDaysOverride,
    );
    grants.push({ date, days, serviceYears });
  }

  const events = [
    ...grants.map((grant) => ({ date: grant.date, delta: grant.days })),
    ...rows
      .filter(
        (row) =>
          row.kind === 'annual' && afterOpeningBalance(checked, row.date) && row.date <= asOf,
      )
      .map((row) => ({ date: row.date, delta: -1 })),
  ].sort((a, b) => a.date.localeCompare(b.date) || b.delta - a.delta);

  let remainingDays = checked.remainingAnnualLeaveDays;
  let usedDays = 0;
  for (const event of events) {
    remainingDays += event.delta;
    if (event.delta < 0) usedDays++;
    if (remainingDays < 0) return { status: 'blocked', reason: 'insufficient_days' };
  }
  return {
    status: 'estimated',
    openingDays: checked.remainingAnnualLeaveDays,
    accruedDays: grants.reduce((sum, grant) => sum + grant.days, 0),
    usedDays,
    remainingDays,
    grants,
  };
}

/**
 * Track only the user's opening balance and later logged annual leave.
 * No unknown statutory accrual or service history is inferred.
 * New opening snapshots and explicitly reviewed inclusive balances only.
 */
export function recordedAnnualLeaveBalance(
  employment: SimpleEmployment,
  entries: readonly SimpleLeaveEntry[],
  asOf: string,
): number | null {
  const checked = validateSimpleEmployment(employment);
  checkDate(asOf);
  const rows = validateEntries(checked, entries);
  if (
    checked.openingBalanceKnown === false ||
    (!checked.openingDayEntriesExcluded && !checked.openingBalanceReviewed) ||
    asOf < checked.leaveBalanceAsOf
  )
    return null;
  const used = rows.filter(
    (row) =>
      row.kind === 'annual' && afterOpeningBalance(checked, row.date) && row.date <= asOf,
  ).length;
  const remaining = checked.remainingAnnualLeaveDays - used;
  return remaining >= 0 ? remaining : null;
}

export function displayedAnnualLeaveBalance(
  employment: SimpleEmployment,
  entries: readonly SimpleLeaveEntry[],
  asOf: string,
  confirmed: boolean,
  reconciledThrough?: string,
): { days: number; basis: 'estimated' | 'recorded' } | null {
  const result = estimateAnnualLeaveBalance(
    employment,
    entries,
    asOf,
    confirmed,
    reconciledThrough,
  );
  if (result.status === 'estimated') return { days: result.remainingDays, basis: 'estimated' };
  if (result.reason !== 'service_history') return null;
  const recorded = recordedAnnualLeaveBalance(employment, entries, asOf);
  if (recorded !== null) return { days: recorded, basis: 'recorded' };
  return null;
}

function checkedMoney(value: bigint): number {
  if (value < 0n || value > MAX_MONEY) throw new Error('LEAVE_AMOUNT_OVERFLOW');
  return Number(value);
}

/** Deduct only explicitly confirmed unpaid minutes from an agreed full base. */
export function estimateSimpleLeaveDeduction(
  profile: SimplePayProfile,
  periodKey: string,
  startDay: number,
  entries: readonly SimpleLeaveEntry[],
  deductionPolicy: 'confirmed_paid_minutes' | null,
  policyHistory: readonly SimplePolicyRevision[] = [],
  plannedDailyMinutes?: Readonly<Record<string, number>>,
): SimpleLeaveDeduction {
  const checked = validateSimplePayProfile(profile);
  const bounds = customPayPeriodBounds(periodKey, startDay);
  if (deductionPolicy !== null && deductionPolicy !== 'confirmed_paid_minutes')
    throw new Error('INVALID_DEDUCTION_POLICY');
  const history = validateSimplePolicyHistory(checked.employment.startedOn, policyHistory);
  const rows = validateEntries(checked.employment, entries);
  const groups = new Map<string, { rate: SimplePayRate; minutes: number; divisor: number }>();
  for (const row of rows) {
    if (
      row.kind !== 'unpaid' ||
      row.date < bounds.startDate ||
      row.date >= bounds.endExclusiveDate
    )
      continue;
    const dated = simplePolicyOn(history, row.date);
    if ((dated ? dated.deductionPolicy : deductionPolicy) === null)
      return { status: 'blocked', reason: 'deduction_policy' };
    const rate = simplePayRateOn(checked, row.date);
    if (!rate) return { status: 'blocked', reason: 'missing_rate' };
    // A whole planned workday costs exactly one daily wage, even when shifts
    // differ in length. Without a dated plan use the explicit agreed day only.
    const divisor =
      rate.unit === 'daily' && plannedDailyMinutes
        ? (plannedDailyMinutes[row.date] ?? 0)
        : simpleAdjustmentDivisor(rate);
    if (divisor === null) return { status: 'blocked', reason: 'missing_paid_hours' };
    if (rate.unit === 'daily' && (divisor <= 0 || row.unpaidMinutes! > divisor))
      return { status: 'blocked', reason: 'deduction_exceeds_base' };
    const key = rate.effectiveFrom + ':' + divisor;
    const minutes = (groups.get(key)?.minutes ?? 0) + row.unpaidMinutes!;
    groups.set(key, { rate, minutes, divisor });
  }

  let net = 0n;
  let gross = 0n;
  for (const { rate, minutes, divisor: durationDivisor } of groups.values()) {
    const divisor = BigInt(durationDivisor);
    const duration = BigInt(minutes);
    net += (BigInt(rate.netMinorUnits) * duration + divisor / 2n) / divisor;
    gross += (BigInt(rate.grossMinorUnits) * duration + divisor / 2n) / divisor;
  }
  return {
    status: 'estimated',
    netMinorUnits: checkedMoney(net),
    grossMinorUnits: checkedMoney(gross),
  };
}
