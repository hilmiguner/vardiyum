import { customPayPeriodBounds, payPeriodForDate } from './pay-period.ts';
import {
  addCalendarDays,
  calendarOrdinal,
  plannedWallMinutes,
  resolveShift,
  validateTemplate,
  type ShiftSchedule,
} from './shift-engine.ts';

export interface SimplePlannedHours {
  readonly periodKey: string;
  readonly startDay: number;
  readonly dailyMinutes: Readonly<Record<string, number>>;
  readonly totalMinutes: number;
}

/** A live schedule projection for the current period, not historical actual work. */
export function projectCurrentPlannedHours(
  schedule: ShiftSchedule,
  today: string,
  periodKey: string,
  startDay: number,
): SimplePlannedHours | null {
  if (!schedule.pattern || periodKey !== payPeriodForDate(today, startDay)) return null;
  const bounds = customPayPeriodBounds(periodKey, startDay);
  const dailyMinutes: Record<string, number> = {};
  let totalMinutes = 0;
  for (
    let day = bounds.startDate;
    day < bounds.endExclusiveDate;
    day = addCalendarDays(day, 1)
  ) {
    const shift = resolveShift(day, schedule);
    if (!shift) return null;
    const template = validateTemplate(shift.template);
    const minutes = template.isRestDay
      ? 0
      : plannedWallMinutes(template) - template.breakMinutes;
    dailyMinutes[day] = minutes;
    totalMinutes += minutes;
  }
  return { periodKey, startDay, dailyMinutes, totalMinutes };
}

/** Last observed current-period plan, not a payslip or an actual-work record. */
export interface RecordedPeriodPlan extends SimplePlannedHours {
  readonly observedOn: string;
}

export function validateRecordedPeriodPlan(value: RecordedPeriodPlan): RecordedPeriodPlan {
  const bounds = customPayPeriodBounds(value.periodKey, value.startDay);
  calendarOrdinal(value.observedOn);
  if (payPeriodForDate(value.observedOn, value.startDay) !== value.periodKey)
    throw new Error('PLAN_OBSERVATION_OUTSIDE_PERIOD');
  if (
    !value.dailyMinutes ||
    typeof value.dailyMinutes !== 'object' ||
    Array.isArray(value.dailyMinutes)
  )
    throw new Error('INVALID_PERIOD_PLAN');
  const dailyMinutes: Record<string, number> = {};
  let totalMinutes = 0;
  for (
    let day = bounds.startDate;
    day < bounds.endExclusiveDate;
    day = addCalendarDays(day, 1)
  ) {
    const duration = value.dailyMinutes[day];
    if (!Number.isSafeInteger(duration) || duration < 0 || duration > 1440)
      throw new Error('INVALID_PERIOD_PLAN_DAY');
    dailyMinutes[day] = duration;
    totalMinutes += duration;
  }
  if (
    Object.keys(value.dailyMinutes).length !== Object.keys(dailyMinutes).length ||
    value.totalMinutes !== totalMinutes
  )
    throw new Error('INVALID_PERIOD_PLAN_TOTAL');
  return {
    periodKey: value.periodKey,
    startDay: value.startDay,
    dailyMinutes,
    totalMinutes,
    observedOn: value.observedOn,
  };
}

export function recordedPlanFor(
  plans: readonly RecordedPeriodPlan[],
  periodKey: string,
  startDay: number,
): RecordedPeriodPlan | null {
  return plans.find((row) => row.periodKey === periodKey && row.startDay === startDay) ?? null;
}

/** Never reopen a previously observed period after a later one or date was recorded. */
export function canObservePeriodPlan(
  plans: readonly RecordedPeriodPlan[],
  today: string,
  startDay: number,
): boolean {
  calendarOrdinal(today);
  const key = payPeriodForDate(today, startDay);
  return !plans.some(
    (row) => row.startDay === startDay && (row.periodKey > key || row.observedOn > today),
  );
}

/** A changed current plan creates one journal event; identical observations are no-ops. */
export function nextPeriodPlan(
  plans: readonly RecordedPeriodPlan[],
  schedule: ShiftSchedule,
  today: string,
  startDay: number,
): RecordedPeriodPlan | null {
  if (!canObservePeriodPlan(plans, today, startDay)) return null;
  const key = payPeriodForDate(today, startDay);
  const projected = projectCurrentPlannedHours(schedule, today, key, startDay);
  if (!projected) return null;
  const next = validateRecordedPeriodPlan({ ...projected, observedOn: today });
  const previous = recordedPlanFor(plans, key, startDay);
  if (previous && JSON.stringify(previous.dailyMinutes) === JSON.stringify(next.dailyMinutes))
    return null;
  return next;
}
