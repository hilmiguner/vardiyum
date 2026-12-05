import { calendarOrdinal } from './shift-engine.ts';
import {
  estimateSimpleMonthlyBase,
  simplePayRateOn,
  validateSimplePayProfile,
  type SimplePayProfile,
} from './simple-pay-profile.ts';

export interface SeveranceCap {
  readonly from: string;
  readonly through: string;
  readonly annualMinorUnits: number;
}

/** Official CSGB September 2026 bulletin; do not extrapolate beyond these dates. */
export const SEVERANCE_CAPS_2026: readonly SeveranceCap[] = Object.freeze([
  Object.freeze({ from: '2026-01-01', through: '2026-06-30', annualMinorUnits: 6_494_877 }),
  Object.freeze({ from: '2026-07-01', through: '2026-12-31', annualMinorUnits: 7_372_987 }),
]);

export interface SeveranceInput {
  readonly asOf: string;
  readonly qualifyingServiceConfirmed: boolean;
  readonly termination: 'qualifying' | 'hypothetical' | 'not_qualifying';
  /** Confirmed eligible recurring monthly gross benefits; zero must be explicit. */
  readonly monthlyBenefitsMinorUnits: number | null;
  /** Confirmed annual contractual days of compensation; general minimum 30. */
  readonly compensationDaysPerYear: number;
}

export type SeveranceEstimate =
  | {
      status: 'blocked';
      reason:
        | 'service_history'
        | 'missing_rate'
        | 'missing_paid_hours'
        | 'missing_gross'
        | 'benefits'
        | 'cap';
    }
  | { status: 'not_eligible'; reason: 'under_one_year' | 'termination' }
  | {
      status: 'estimated';
      basis: 'conditional_gross_not_entitlement';
      completedYears: number;
      partialDays: number;
      partialYearDays: number;
      dressedMonthlyGrossMinorUnits: number;
      annualCapMinorUnits: number;
      grossMinorUnits: number;
    };

const MAX_MONEY = 1_000_000_000_000n;

function date(value: string): number {
  if (typeof value !== 'string' || value.startsWith('0000')) throw new Error('INVALID_DATE');
  return calendarOrdinal(value);
}

function anniversary(start: string, year: number): string {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const suffix = start.slice(4);
  return String(year).padStart(4, '0') + (suffix === '-02-29' && !leap ? '-02-28' : suffix);
}

function money(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0 || BigInt(value) > MAX_MONEY)
    throw new Error('INVALID_SEVERANCE_MONEY');
  return BigInt(value);
}

/**
 * General Turkish worker estimate, not an eligibility adjudication or net payroll.
 * Full anniversaries count exactly once. The partial year is prorated by actual
 * days between adjacent anniversaries, an explicit estimation convention.
 * Only confirmed continuous qualifying service is supported.
 */
export function estimateSimpleSeverance(
  profile: SimplePayProfile,
  input: SeveranceInput,
): SeveranceEstimate {
  const checked = validateSimplePayProfile(profile);
  const startedOn = checked.employment.startedOn;
  const end = date(input.asOf);
  if (end < date(startedOn)) throw new Error('SEVERANCE_BEFORE_EMPLOYMENT');
  if (
    input.termination !== 'qualifying' &&
    input.termination !== 'hypothetical' &&
    input.termination !== 'not_qualifying'
  )
    throw new Error('INVALID_TERMINATION');
  if (
    !Number.isSafeInteger(input.compensationDaysPerYear) ||
    input.compensationDaysPerYear < 30 ||
    input.compensationDaysPerYear > 366
  )
    throw new Error('INVALID_SEVERANCE_DAYS');
  const benefits =
    input.monthlyBenefitsMinorUnits === null ? null : money(input.monthlyBenefitsMinorUnits);
  if (input.termination === 'not_qualifying')
    return { status: 'not_eligible', reason: 'termination' };
  if (checked.employment.startedOnKnown === false || input.qualifyingServiceConfirmed !== true)
    return { status: 'blocked', reason: 'service_history' };

  const year = Number(input.asOf.slice(0, 4));
  const startYear = Number(startedOn.slice(0, 4));
  const anniversaryYear = input.asOf < anniversary(startedOn, year) ? year - 1 : year;
  const completedYears = anniversaryYear - startYear;
  if (completedYears < 1) return { status: 'not_eligible', reason: 'under_one_year' };
  const cap = SEVERANCE_CAPS_2026.find(
    (row) => row.from <= input.asOf && input.asOf <= row.through,
  );
  if (!cap) return { status: 'blocked', reason: 'cap' };
  const rate = simplePayRateOn(checked, input.asOf);
  if (!rate) return { status: 'blocked', reason: 'missing_rate' };
  if (rate.grossKnown === false) return { status: 'blocked', reason: 'missing_gross' };
  // Fixed contractual daily gross is a daily wage, not a variable piece-rate
  // average. Article 14 uses 30 days per year; do not multiply by the
  // number of planned shifts in the current payroll period.
  let monthlyGross: bigint;
  if (rate.unit === 'daily') {
    monthlyGross = money(rate.grossMinorUnits) * 30n;
  } else {
    const base = estimateSimpleMonthlyBase(rate);
    if (base.status !== 'estimated') return { status: 'blocked', reason: 'missing_paid_hours' };
    monthlyGross = money(base.grossMinorUnits);
  }
  if (benefits === null) return { status: 'blocked', reason: 'benefits' };

  const dressed = monthlyGross + benefits;
  if (dressed > MAX_MONEY) throw new Error('SEVERANCE_OVERFLOW');
  const prior = date(anniversary(startedOn, anniversaryYear));
  const next = date(anniversary(startedOn, anniversaryYear + 1));
  const partialDays = end - prior;
  const partialYearDays = next - prior;
  const yearDays = BigInt(partialYearDays);
  const serviceNumerator = BigInt(completedYears) * yearDays + BigInt(partialDays);
  const annualNumerator = dressed * BigInt(input.compensationDaysPerYear);
  const capNumerator = BigInt(cap.annualMinorUnits) * 30n;
  const capped = annualNumerator < capNumerator ? annualNumerator : capNumerator;
  const denominator = 30n * yearDays;
  const total = (capped * serviceNumerator + denominator / 2n) / denominator;
  if (total > MAX_MONEY) throw new Error('SEVERANCE_OVERFLOW');
  return {
    status: 'estimated',
    basis: 'conditional_gross_not_entitlement',
    completedYears,
    partialDays,
    partialYearDays,
    dressedMonthlyGrossMinorUnits: Number(dressed),
    annualCapMinorUnits: cap.annualMinorUnits,
    grossMinorUnits: Number(total),
  };
}
