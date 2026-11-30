import { customPayPeriodBounds } from './pay-period.ts';
import { calendarOrdinal } from './shift-engine.ts';
import {
  simplePayRateOn,
  validateSimplePayProfile,
  type SimplePayProfile,
  type SimplePayRate,
} from './simple-pay-profile.ts';

export type SimpleOvertimeKind = 'extra' | 'holiday';
export type HolidayPayPolicy = 'double_additional' | 'double_total_base_paid';

export interface SimpleOvertimeEntry {
  readonly id: string;
  readonly date: string;
  readonly kind: SimpleOvertimeKind;
  readonly minutes: number;
}

export interface SimpleOvertimeAmount {
  readonly netMinorUnits: number;
  readonly grossMinorUnits: number;
}

export type SimpleOvertimeReport =
  | { status: 'blocked'; reason: 'missing_rate' | 'missing_paid_hours' | 'holiday_policy' }
  | {
      status: 'estimated';
      extra: SimpleOvertimeAmount;
      holiday: SimpleOvertimeAmount;
      total: SimpleOvertimeAmount;
      basis: 'known_rates_not_statutory_payroll';
    };

const MAX_MONEY = 1_000_000_000_000;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;

function money(value: bigint): number {
  if (value < 0n || value > BigInt(MAX_MONEY)) throw new Error('OVERTIME_AMOUNT_OVERFLOW');
  return Number(value);
}

function round(n: bigint, d: bigint): number {
  return money((n + d / 2n) / d);
}

function add(a: SimpleOvertimeAmount, b: SimpleOvertimeAmount): SimpleOvertimeAmount {
  return {
    netMinorUnits: money(BigInt(a.netMinorUnits) + BigInt(b.netMinorUnits)),
    grossMinorUnits: money(BigInt(a.grossMinorUnits) + BigInt(b.grossMinorUnits)),
  };
}

export function validateSimpleOvertimeEntry(entry: SimpleOvertimeEntry): SimpleOvertimeEntry {
  calendarOrdinal(entry.date);
  if (entry.date.startsWith('0000') || typeof entry.id !== 'string' || !ID.test(entry.id))
    throw new Error('INVALID_OVERTIME_ENTRY');
  if (entry.kind !== 'extra' && entry.kind !== 'holiday')
    throw new Error('INVALID_OVERTIME_KIND');
  if (!Number.isSafeInteger(entry.minutes) || entry.minutes < 1 || entry.minutes > 1440)
    throw new Error('INVALID_OVERTIME_MINUTES');
  return { id: entry.id, date: entry.date, kind: entry.kind, minutes: entry.minutes };
}

function amount(
  rate: SimplePayRate,
  minutes: number,
  multiplierNumerator: number,
  multiplierDenominator: number,
): SimpleOvertimeAmount {
  const divisor = rate.unit === 'hourly' ? 60 : rate.paidMonthlyMinutes!;
  const n = BigInt(minutes) * BigInt(multiplierNumerator);
  const d = BigInt(divisor) * BigInt(multiplierDenominator);
  return {
    netMinorUnits: round(BigInt(rate.netMinorUnits) * n, d),
    grossMinorUnits: round(BigInt(rate.grossMinorUnits) * n, d),
  };
}

/**
 * Prices only explicit overtime on its entered civil date; no clock-in/out or
 * weekly statutory overtime inference. Rates are dated and net is an estimate.
 * Group by rate and type before rounding, so splitting a record cannot inflate pay.
 */
export function estimateSimpleOvertime(
  profile: SimplePayProfile,
  periodKey: string,
  startDay: number,
  entries: readonly SimpleOvertimeEntry[],
  holidayPolicy: HolidayPayPolicy | null,
): SimpleOvertimeReport {
  const checked = validateSimplePayProfile(profile);
  const bounds = customPayPeriodBounds(periodKey, startDay);
  if (
    holidayPolicy !== null &&
    holidayPolicy !== 'double_additional' &&
    holidayPolicy !== 'double_total_base_paid'
  )
    throw new Error('INVALID_HOLIDAY_PAY_POLICY');

  const seen = new Set<string>();
  const dailyMinutes = new Map<string, number>();
  const groups = new Map<
    string,
    { rate: SimplePayRate; kind: SimpleOvertimeKind; minutes: number }
  >();
  for (const raw of entries) {
    const entry = validateSimpleOvertimeEntry(raw);
    if (seen.has(entry.id)) throw new Error('DUPLICATE_OVERTIME_ENTRY');
    seen.add(entry.id);
    if (entry.date < checked.employment.startedOn)
      throw new Error('OVERTIME_BEFORE_EMPLOYMENT');
    const daily = (dailyMinutes.get(entry.date) ?? 0) + entry.minutes;
    if (daily > 1440) throw new Error('OVERTIME_DAILY_LIMIT');
    dailyMinutes.set(entry.date, daily);
    if (entry.date < bounds.startDate || entry.date >= bounds.endExclusiveDate) continue;
    const rate = simplePayRateOn(checked, entry.date);
    if (!rate) return { status: 'blocked', reason: 'missing_rate' };
    if (rate.unit === 'monthly' && rate.paidMonthlyMinutes === null)
      return { status: 'blocked', reason: 'missing_paid_hours' };
    if (entry.kind === 'holiday' && holidayPolicy === null)
      return { status: 'blocked', reason: 'holiday_policy' };
    const key = rate.effectiveFrom + ':' + entry.kind;
    const previous = groups.get(key);
    groups.set(key, {
      rate,
      kind: entry.kind,
      minutes: (previous?.minutes ?? 0) + entry.minutes,
    });
  }

  let extra = { netMinorUnits: 0, grossMinorUnits: 0 };
  let holiday = { netMinorUnits: 0, grossMinorUnits: 0 };
  for (const group of groups.values()) {
    if (group.kind === 'extra') {
      extra = add(extra, amount(group.rate, group.minutes, 3, 2));
    } else {
      // A 2x total including a base day already paid adds only 1x.
      const multiplier = holidayPolicy === 'double_total_base_paid' ? 1 : 2;
      holiday = add(holiday, amount(group.rate, group.minutes, multiplier, 1));
    }
  }

  return {
    status: 'estimated',
    extra,
    holiday,
    total: add(extra, holiday),
    basis: 'known_rates_not_statutory_payroll',
  };
}
