import { customPayPeriodBounds, payPeriodForDate } from './pay-period.ts';
import {
  addCalendarDays,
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
