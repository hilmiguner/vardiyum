import { customPayPeriodBounds } from './pay-period.ts';
import {
  simplePayRateOn,
  validateSimplePayProfile,
  type SimplePayProfile,
} from './simple-pay-profile.ts';

export interface SimplePeriodBase {
  readonly periodKey: string;
  readonly startDay: number;
  /** Canonical source binding, not a cryptographic signature. */
  readonly sourceSignature: string;
  /** Confirmed base BEFORE explicit overtime and unpaid deductions. */
  readonly netMinorUnits: number;
  readonly grossMinorUnits: number;
  readonly paidMinutes: number;
}

const MAX_MONEY = 1_000_000_000_000;

export function simplePeriodBaseSource(
  profile: SimplePayProfile,
  periodKey: string,
  startDay: number,
): string | null {
  const checked = validateSimplePayProfile(profile);
  const bounds = customPayPeriodBounds(periodKey, startDay);
  const startedOn = checked.employment.startedOn;
  if (startedOn >= bounds.endExclusiveDate) return null;
  const openingDate = startedOn > bounds.startDate ? startedOn : bounds.startDate;
  const opening = simplePayRateOn(checked, openingDate);
  if (!opening) {
    const known = checked.rates.filter(
      (rate) =>
        rate.effectiveFrom > openingDate && rate.effectiveFrom < bounds.endExclusiveDate,
    );
    if (known.length === 0) return null;
    // A confirmed whole-period base can cover the unknown opening segment.
    // Keep existing signatures byte-for-byte for previously supported cases.
    return JSON.stringify([periodKey, startDay, startedOn, 'unknown_opening_rate', ...known]);
  }
  const transitions = checked.rates.filter(
    (rate) => rate.effectiveFrom > openingDate && rate.effectiveFrom < bounds.endExclusiveDate,
  );
  if (openingDate === bounds.startDate && transitions.length === 0) return null;
  return JSON.stringify([periodKey, startDay, startedOn, opening, ...transitions]);
}

export function validateSimplePeriodBase(value: SimplePeriodBase): SimplePeriodBase {
  customPayPeriodBounds(value.periodKey, value.startDay);
  if (
    typeof value.sourceSignature !== 'string' ||
    value.sourceSignature.length < 1 ||
    value.sourceSignature.length > 25_000 ||
    !Number.isSafeInteger(value.netMinorUnits) ||
    !Number.isSafeInteger(value.grossMinorUnits) ||
    value.netMinorUnits < 0 ||
    value.grossMinorUnits < value.netMinorUnits ||
    value.grossMinorUnits > MAX_MONEY ||
    !Number.isSafeInteger(value.paidMinutes) ||
    value.paidMinutes < 0 ||
    value.paidMinutes > 31 * 1440 ||
    (value.paidMinutes === 0 && value.grossMinorUnits !== 0)
  )
    throw new Error('INVALID_SIMPLE_PERIOD_BASE');
  return {
    periodKey: value.periodKey,
    startDay: value.startDay,
    sourceSignature: value.sourceSignature,
    netMinorUnits: value.netMinorUnits,
    grossMinorUnits: value.grossMinorUnits,
    paidMinutes: value.paidMinutes,
  };
}

export function confirmSimplePeriodBase(
  profile: SimplePayProfile,
  periodKey: string,
  startDay: number,
  amounts: Pick<SimplePeriodBase, 'netMinorUnits' | 'grossMinorUnits' | 'paidMinutes'>,
): SimplePeriodBase {
  const sourceSignature = simplePeriodBaseSource(profile, periodKey, startDay);
  if (sourceSignature === null) throw new Error('SIMPLE_PERIOD_BASE_NOT_APPLICABLE');
  return validateSimplePeriodBase({ ...amounts, periodKey, startDay, sourceSignature });
}
