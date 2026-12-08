import { calendarOrdinal } from './shift-engine.ts';

export type HolidayPayPolicy = 'double_additional' | 'double_total_base_paid';
export type DeductionPolicy = 'confirmed_paid_minutes' | null;

export interface SimplePolicyRevision {
  readonly effectiveFrom: string;
  readonly holidayPolicy: HolidayPayPolicy | null;
  readonly deductionPolicy: DeductionPolicy;
}

export function validateSimplePolicyHistory(
  startedOn: string,
  history: readonly SimplePolicyRevision[],
): SimplePolicyRevision[] {
  if (!Array.isArray(history)) throw new Error('INVALID_SIMPLE_POLICY_HISTORY');
  let previous = '';
  return history.map((row) => {
    calendarOrdinal(row.effectiveFrom);
    if (
      row.effectiveFrom < startedOn ||
      row.effectiveFrom <= previous ||
      (row.holidayPolicy !== null &&
        row.holidayPolicy !== 'double_additional' &&
        row.holidayPolicy !== 'double_total_base_paid') ||
      (row.deductionPolicy !== null && row.deductionPolicy !== 'confirmed_paid_minutes')
    )
      throw new Error('INVALID_SIMPLE_POLICY_HISTORY');
    previous = row.effectiveFrom;
    return {
      effectiveFrom: row.effectiveFrom,
      holidayPolicy: row.holidayPolicy,
      deductionPolicy: row.deductionPolicy,
    };
  });
}

export function simplePolicyOn(
  history: readonly SimplePolicyRevision[],
  date: string,
): SimplePolicyRevision | undefined {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].effectiveFrom <= date) return history[i];
  }
  return undefined;
}
