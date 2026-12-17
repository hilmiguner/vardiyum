import { calendarOrdinal, localDateString } from './shift-engine.ts';

export type DateFieldMode = 'date' | 'month' | 'month_start';

/** Use local civil noon rather than UTC midnight, avoiding date shifts in the native picker. */
export function civilPickerDate(value: string): Date {
  calendarOrdinal(value);
  const date = new Date(0);
  date.setHours(12, 0, 0, 0);
  date.setFullYear(
    Number(value.slice(0, 4)),
    Number(value.slice(5, 7)) - 1,
    Number(value.slice(8, 10)),
  );
  if (localDateString(date) !== value) throw new Error('INVALID_LOCAL_PICKER_DATE');
  return date;
}

export function pickerValue(date: Date, mode: DateFieldMode = 'date'): string {
  if (!Number.isFinite(date.getTime())) throw new Error('INVALID_DATE');
  const value = localDateString(date);
  calendarOrdinal(value);
  if (mode === 'month') return value.slice(0, 7);
  if (mode === 'month_start') return value.slice(0, 7) + '-01';
  return value;
}

export function pickerInitialDate(
  value: string,
  mode: DateFieldMode,
  fallback: string,
  minimum?: string,
  maximum?: string,
): Date {
  let date = value ? (mode === 'month' ? value + '-01' : value) : fallback;
  try {
    civilPickerDate(date);
  } catch {
    date = fallback;
  }
  if (minimum && date < minimum) date = minimum;
  if (maximum && date > maximum) date = maximum;
  return civilPickerDate(date);
}
