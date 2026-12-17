import { calendarOrdinal } from './shift-engine.ts';

export type SimplePayUnit = 'hourly' | 'daily' | 'monthly';
export type SimplePayAgreement = 'fixed_net' | 'gross_based';

/** All amounts use integer kurus; all durations use integer minutes. */
export interface SimplePayRate {
  readonly effectiveFrom: string;
  readonly unit: SimplePayUnit;
  readonly agreement: SimplePayAgreement;
  readonly netMinorUnits: number;
  readonly grossMinorUnits: number;
  /** False: internal net-equivalent placeholder, never a known gross wage. */
  readonly grossKnown?: false;
  readonly weeklyMinutes: number;
  /** Explicit agreed paid monthly hours; null means not confirmed. */
  readonly paidMonthlyMinutes: number | null;
  /** Agreed working minutes represented by one daily wage; daily rates only. */
  readonly paidDailyMinutes?: number;
}

export interface SimpleEmployment {
  readonly birthDate: string | null;
  readonly startedOn: string;
  /** False: startedOn is the first tracked date, not a confirmed hire date. */
  readonly startedOnKnown?: false;
  /** Balance already includes grants and usage through this date. */
  readonly leaveBalanceAsOf: string;
  readonly remainingAnnualLeaveDays: number;
  /** False: no opening balance supplied; zero is a placeholder. */
  readonly openingBalanceKnown?: false;
  /** Explicitly updated inclusive balance, tracked until a historical edit invalidates it. */
  readonly openingBalanceReviewed?: true;
  /** New setup: recorded balance precedes any same-day entries added in the app. */
  readonly openingDayEntriesExcluded?: true;
  /** Optional more generous contractual annual entitlement. */
  readonly annualLeaveDaysOverride: number | null;
}

export interface SimplePayProfile {
  readonly employment: SimpleEmployment;
  readonly rates: readonly SimplePayRate[];
}

export type SimpleBaseEstimate =
  | { status: 'needs_paid_hours' }
  | {
      status: 'estimated';
      netMinorUnits: number;
      grossMinorUnits: number;
      basis: 'known_net_rate_not_payroll';
    };

const MAX_MONEY = 1_000_000_000_000;

function integer(value: number, min: number, max: number, code: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(code);
  return value;
}

function date(value: string): string {
  if (typeof value !== 'string' || value.startsWith('0000')) throw new Error('INVALID_DATE');
  calendarOrdinal(value);
  return value;
}

export function validateSimpleEmployment(value: SimpleEmployment): SimpleEmployment {
  const birthDate = value.birthDate === null ? null : date(value.birthDate);
  const startedOn = date(value.startedOn);
  const leaveBalanceAsOf = date(value.leaveBalanceAsOf);
  if ((birthDate !== null && birthDate >= startedOn) || startedOn > leaveBalanceAsOf)
    throw new Error('INVALID_EMPLOYMENT_DATES');

  if (value.openingDayEntriesExcluded !== undefined && value.openingDayEntriesExcluded !== true)
    throw new Error('INVALID_OPENING_LEAVE_BASIS');

  if (
    (value.startedOnKnown !== undefined && value.startedOnKnown !== false) ||
    (value.openingBalanceKnown !== undefined && value.openingBalanceKnown !== false) ||
    (value.openingBalanceReviewed !== undefined && value.openingBalanceReviewed !== true) ||
    (value.openingBalanceKnown === false &&
      (value.remainingAnnualLeaveDays !== 0 || value.openingBalanceReviewed))
  )
    throw new Error('INVALID_OPTIONAL_EMPLOYMENT_DATA');

  return {
    birthDate,
    startedOn,
    ...(value.startedOnKnown === false ? { startedOnKnown: false as const } : {}),
    leaveBalanceAsOf,
    ...(value.openingBalanceKnown === false ? { openingBalanceKnown: false as const } : {}),
    ...(value.openingBalanceReviewed === true ? { openingBalanceReviewed: true as const } : {}),
    ...(value.openingDayEntriesExcluded === true
      ? { openingDayEntriesExcluded: true as const }
      : {}),
    remainingAnnualLeaveDays: integer(
      value.remainingAnnualLeaveDays,
      0,
      36_600,
      'INVALID_OPENING_LEAVE_BALANCE',
    ),
    annualLeaveDaysOverride:
      value.annualLeaveDaysOverride === null
        ? null
        : integer(value.annualLeaveDaysOverride, 1, 366, 'INVALID_LEAVE_ENTITLEMENT_OVERRIDE'),
  };
}

export function validateSimplePayRate(value: SimplePayRate): SimplePayRate {
  if (value.unit !== 'hourly' && value.unit !== 'daily' && value.unit !== 'monthly')
    throw new Error('INVALID_SIMPLE_PAY_UNIT');
  if (value.agreement !== 'fixed_net' && value.agreement !== 'gross_based')
    throw new Error('INVALID_SIMPLE_PAY_AGREEMENT');

  const net = integer(value.netMinorUnits, 1, MAX_MONEY, 'INVALID_NET_RATE');
  const gross = integer(value.grossMinorUnits, 1, MAX_MONEY, 'INVALID_GROSS_RATE');
  if (net > gross) throw new Error('NET_RATE_EXCEEDS_GROSS');
  if (
    (value.grossKnown !== undefined && value.grossKnown !== false) ||
    (value.grossKnown === false && net !== gross)
  )
    throw new Error('INVALID_UNKNOWN_GROSS');
  if (value.unit === 'daily' && value.paidMonthlyMinutes !== null)
    throw new Error('INVALID_DAILY_MONTHLY_MINUTES');
  if (value.unit !== 'daily' && value.paidDailyMinutes !== undefined)
    throw new Error('INVALID_DAILY_MINUTES');

  return {
    effectiveFrom: date(value.effectiveFrom),
    unit: value.unit,
    agreement: value.agreement,
    netMinorUnits: net,
    grossMinorUnits: gross,
    ...(value.grossKnown === false ? { grossKnown: false as const } : {}),
    weeklyMinutes: integer(value.weeklyMinutes, 1, 7 * 24 * 60, 'INVALID_WEEKLY_MINUTES'),
    ...(value.unit === 'daily'
      ? { paidDailyMinutes: integer(value.paidDailyMinutes!, 1, 1440, 'INVALID_DAILY_MINUTES') }
      : {}),
    paidMonthlyMinutes:
      value.paidMonthlyMinutes === null
        ? null
        : integer(value.paidMonthlyMinutes, 1, 31 * 24 * 60, 'INVALID_PAID_MONTHLY_MINUTES'),
  };
}

export function validateSimplePayProfile(value: SimplePayProfile): SimplePayProfile {
  const employment = validateSimpleEmployment(value.employment);
  if (!Array.isArray(value.rates) || value.rates.length === 0)
    throw new Error('SIMPLE_PAY_RATE_REQUIRED');

  const rates = value.rates.map(validateSimplePayRate);
  if (
    rates[0].effectiveFrom < employment.startedOn ||
    rates[0].effectiveFrom > employment.leaveBalanceAsOf
  )
    throw new Error('INVALID_INITIAL_RATE_DATE');

  for (let i = 1; i < rates.length; i++) {
    if (rates[i].effectiveFrom <= rates[i - 1].effectiveFrom)
      throw new Error('NON_INCREASING_RATE_DATE');
  }

  return { employment, rates };
}

/** A raise adds a dated snapshot. It never rewrites an earlier rate. */
export function appendSimplePayRate(
  profile: SimplePayProfile,
  next: SimplePayRate,
): SimplePayProfile {
  return validateSimplePayProfile({
    ...profile,
    rates: [...profile.rates, next],
  });
}

/** No guessing a past rate before the user's first known effective date. */
export function simplePayRateOn(
  profile: SimplePayProfile,
  onDate: string,
): SimplePayRate | null {
  const checked = validateSimplePayProfile(profile);
  const day = date(onDate);
  for (let i = checked.rates.length - 1; i >= 0; i--) {
    if (checked.rates[i].effectiveFrom <= day) return checked.rates[i];
  }
  return null;
}

/** The agreed duration used for additional hourly amounts, never an inferred 225 hours. */
export function simpleAdjustmentDivisor(rate: SimplePayRate): number | null {
  if (rate.unit === 'hourly') return 60;
  if (rate.unit === 'daily') return rate.paidDailyMinutes ?? null;
  return rate.paidMonthlyMinutes;
}

/** Round positive rational kurus once, half-up. Never assume 45 hours = 225 paid hours. */
function hourlyBase(rate: number, minutes: number): number {
  const result = (BigInt(rate) * BigInt(minutes) + 30n) / 60n;
  if (result > BigInt(MAX_MONEY)) throw new Error('SIMPLE_BASE_OVERFLOW');
  return Number(result);
}

/** Full agreed month only. No proration, tax projection or overtime in this increment. */
export function estimateSimpleMonthlyBase(rate: SimplePayRate): SimpleBaseEstimate {
  const value = validateSimplePayRate(rate);
  // A daily rate alone does not establish paid days in any month.
  if (value.unit === 'daily' || (value.unit === 'hourly' && value.paidMonthlyMinutes === null))
    return { status: 'needs_paid_hours' };

  return {
    status: 'estimated',
    netMinorUnits:
      value.unit === 'monthly'
        ? value.netMinorUnits
        : hourlyBase(value.netMinorUnits, value.paidMonthlyMinutes!),
    grossMinorUnits:
      value.unit === 'monthly'
        ? value.grossMinorUnits
        : hourlyBase(value.grossMinorUnits, value.paidMonthlyMinutes!),
    basis: 'known_net_rate_not_payroll',
  };
}
