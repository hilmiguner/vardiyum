import { customPayPeriodBounds, payPeriodForDate, type CustomPayPeriod } from './pay-period.ts';
import {
  addCalendarDays,
  calendarOrdinal,
  plannedWallMinutes,
  validateTemplate,
  type ShiftTemplate,
} from './shift-engine.ts';
import { estimateSimpleEarningsPeriod } from './simple-earnings.ts';
import { mvpLeaveDays } from './simple-mvp-pay.ts';
import type { SimplePlannedHours } from './simple-planned-hours.ts';
import type { SimpleStoredEarnings, SimpleEarningsChange } from './simple-earnings-store.ts';
import {
  validateSimpleOvertimeEntry,
  type SimpleOvertimeEntry,
  type SimpleOvertimeKind,
} from './simple-overtime.ts';
import {
  displayedAnnualLeaveBalance,
  type SimpleLeaveEntry,
  type SimpleLeaveKind,
} from './simple-leave.ts';

export type SimpleEntryRow =
  { type: 'overtime'; entry: SimpleOvertimeEntry } | { type: 'leave'; entry: SimpleLeaveEntry };

export type SimpleEntryDraft =
  | { type: 'overtime'; date: string; kind: SimpleOvertimeKind; hours: string; minutes: string }
  | { type: 'leave'; date: string; kind: SimpleLeaveKind; hours: string; minutes: string };

function within(date: string, period: CustomPayPeriod) {
  return date >= period.startDate && date < period.endExclusiveDate;
}

export function simplePeriodEntries(
  stored: SimpleStoredEarnings,
  period: CustomPayPeriod,
): SimpleEntryRow[] {
  const rows: SimpleEntryRow[] = [
    ...stored.inputs.overtime
      .filter((entry) => within(entry.date, period))
      .map((entry) => ({ type: 'overtime' as const, entry })),
    ...stored.inputs.leave
      .filter((entry) => within(entry.date, period))
      .map((entry) => ({ type: 'leave' as const, entry })),
  ];
  return rows.sort(
    (a, b) =>
      b.entry.date.localeCompare(a.entry.date) ||
      a.type.localeCompare(b.type) ||
      a.entry.id.localeCompare(b.entry.id),
  );
}

export function adjacentSimplePeriod(
  period: CustomPayPeriod,
  today: string,
  employmentStart: string,
  direction: -1 | 1,
): string | null {
  const first = payPeriodForDate(employmentStart, period.startDay);
  const current = payPeriodForDate(today, period.startDay);
  const canonical = customPayPeriodBounds(period.periodKey, period.startDay);
  if (direction === -1 && canonical.periodKey <= first) return null;
  if (direction === 1 && canonical.periodKey >= current) return null;
  const next = payPeriodForDate(
    direction === -1 ? addCalendarDays(canonical.startDate, -1) : canonical.endExclusiveDate,
    canonical.startDay,
  );
  return next < first || next > current ? null : next;
}

export function parseEntryDuration(hours: string, minutes: string): number {
  const h = hours.trim() || '0';
  const m = minutes.trim() || '0';
  if (!/^[0-9]{1,2}$/.test(h) || !/^[0-9]{1,2}$/.test(m))
    throw new Error('INVALID_ENTRY_DURATION');
  const total = Number(h) * 60 + Number(m);
  if (Number(m) > 59 || total < 1 || total > 1440) throw new Error('INVALID_ENTRY_DURATION');
  return total;
}

export function buildSimpleEntryChange(
  stored: SimpleStoredEarnings,
  period: CustomPayPeriod,
  today: string,
  draft: SimpleEntryDraft,
  editingId?: string,
): SimpleEarningsChange {
  const date = draft.date.trim();
  calendarOrdinal(date);
  calendarOrdinal(today);
  const canonical = customPayPeriodBounds(period.periodKey, period.startDay);
  if (
    !within(date, canonical) ||
    date < stored.inputs.profile.employment.startedOn ||
    date > today
  )
    throw new Error('ENTRY_DATE_OUTSIDE_PERIOD');
  const entries = draft.type === 'overtime' ? stored.inputs.overtime : stored.inputs.leave;
  const id =
    editingId ?? (draft.type === 'overtime' ? 'ot_' : 'leave_') + String(stored.revision + 1);
  if (editingId !== undefined) {
    if (!entries.some((entry) => entry.id === editingId && within(entry.date, canonical)))
      throw new Error('ENTRY_NOT_IN_PERIOD');
  } else if (entries.some((entry) => entry.id === id)) {
    throw new Error('ENTRY_ID_COLLISION');
  }
  if (draft.type === 'overtime') {
    const entry = validateSimpleOvertimeEntry({
      id,
      date,
      kind: draft.kind,
      minutes: parseEntryDuration(draft.hours, draft.minutes),
    });
    if (stored.inputs.leave.some((row) => row.date === date))
      throw new Error('SIMPLE_LEAVE_OVERTIME_CONFLICT');
    const otherMinutes = stored.inputs.overtime
      .filter((row) => row.id !== id && row.date === date)
      .reduce((sum, row) => sum + row.minutes, 0);
    if (otherMinutes + entry.minutes > 1440) throw new Error('OVERTIME_DAILY_LIMIT');
    return { kind: 'put_overtime', entry };
  }
  if (draft.type !== 'leave' || !['annual', 'paid_other', 'unpaid'].includes(draft.kind))
    throw new Error('INVALID_LEAVE_KIND');
  if (stored.inputs.overtime.some((row) => row.date === date))
    throw new Error('SIMPLE_LEAVE_OVERTIME_CONFLICT');
  if (stored.inputs.leave.some((row) => row.id !== id && row.date === date))
    throw new Error('DUPLICATE_LEAVE');
  return {
    kind: 'put_leave',
    entry: {
      id,
      date,
      kind: draft.kind,
      unpaidMinutes:
        draft.kind === 'unpaid' ? parseEntryDuration(draft.hours, draft.minutes) : null,
    },
  };
}

export function simpleEntryDraft(row: SimpleEntryRow): SimpleEntryDraft {
  const minutes = row.type === 'overtime' ? row.entry.minutes : (row.entry.unpaidMinutes ?? 0);
  const duration = { hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60) };
  return row.type === 'overtime'
    ? { type: 'overtime', date: row.entry.date, kind: row.entry.kind, ...duration }
    : { type: 'leave', date: row.entry.date, kind: row.entry.kind, ...duration };
}

// A full day uses the selected shift's planned working time, excluding its break.
// Rest days have no inferred duration: the worker must enter actual overtime.
export function fullDayEntryDuration(template: ShiftTemplate | null): {
  hours: string;
  minutes: string;
} | null {
  if (!template) return null;
  const checked = validateTemplate(template);
  if (checked.isRestDay) return null;
  const total = plannedWallMinutes(checked) - checked.breakMinutes;
  return { hours: String(Math.floor(total / 60)), minutes: String(total % 60) };
}

// Read-only preview: use the same validated change and period estimator as the
// saved report. Replacing an entry must not add the old entry a second time.
export function previewSimpleEntryImpact(
  stored: SimpleStoredEarnings,
  period: CustomPayPeriod,
  today: string,
  draft: SimpleEntryDraft,
  editingId?: string,
  plannedHours?: SimplePlannedHours | null,
): { netDeltaMinorUnits: number; netTotalMinorUnits: number } | null {
  const change = buildSimpleEntryChange(stored, period, today, draft, editingId);
  const before = estimateSimpleEarningsPeriod(
    stored.inputs,
    period.periodKey,
    period.startDay,
    plannedHours,
  );
  const inputs =
    change.kind === 'put_overtime'
      ? {
          ...stored.inputs,
          overtime: [
            ...stored.inputs.overtime.filter((row) => row.id !== change.entry.id),
            change.entry,
          ],
        }
      : change.kind === 'put_leave'
        ? {
            ...stored.inputs,
            leave: [
              ...stored.inputs.leave.filter((row) => row.id !== change.entry.id),
              change.entry,
            ],
          }
        : null;
  if (!inputs) return null;
  const after = estimateSimpleEarningsPeriod(
    inputs,
    period.periodKey,
    period.startDay,
    plannedHours,
  );
  if (before.status !== 'estimated' || after.status !== 'estimated') return null;
  return {
    netDeltaMinorUnits: after.total.netMinorUnits - before.total.netMinorUnits,
    netTotalMinorUnits: after.total.netMinorUnits,
  };
}

/** A leave-day preview is independent of whether a wage estimate is available. */
export function previewAnnualLeaveImpact(
  stored: SimpleStoredEarnings,
  period: CustomPayPeriod,
  today: string,
  draft: SimpleEntryDraft,
  editingId?: string,
): { days: number; basis: 'estimated' | 'recorded' } | null {
  if (draft.type !== 'leave') return null;
  const change = buildSimpleEntryChange(stored, period, today, draft, editingId);
  if (change.kind !== 'put_leave') return null;
  const employment = stored.inputs.profile.employment;
  const before = stored.inputs.leave.find((row) => row.id === editingId);
  if (change.entry.kind !== 'annual' && before?.kind !== 'annual') return null;
  // Editing a previously reconciled unpaid absence invalidates service review
  // in the journal. Do not preview an accrual using that stale confirmation.
  if (
    stored.inputs.serviceReconciledThrough !== undefined &&
    [before, change.entry].some(
      (row) => row?.kind === 'unpaid' && row.date <= stored.inputs.serviceReconciledThrough!,
    )
  )
    return null;
  // A historical edit inside an inclusive opening snapshot requires review.
  if (
    [before, change.entry].some(
      (row) =>
        row?.kind === 'annual' &&
        (row.date < employment.leaveBalanceAsOf ||
          (row.date === employment.leaveBalanceAsOf && !employment.openingDayEntriesExcluded)),
    )
  )
    return null;
  return displayedAnnualLeaveBalance(
    employment,
    [...stored.inputs.leave.filter((row) => row.id !== change.entry.id), change.entry],
    today,
    stored.qualifyingLeaveServiceConfirmed,
    stored.inputs.serviceReconciledThrough,
  );
}

/** Preview and saved card use the same manual balance, including backdated entries. */
export function previewMvpAnnualLeaveImpact(
  stored: SimpleStoredEarnings,
  period: CustomPayPeriod,
  today: string,
  draft: SimpleEntryDraft,
  editingId?: string,
): { days: number; basis: 'recorded' } | null {
  if (draft.type !== 'leave') return null;
  const change = buildSimpleEntryChange(stored, period, today, draft, editingId);
  if (change.kind !== 'put_leave') return null;
  const before = stored.inputs.leave.find((row) => row.id === editingId);
  if (change.entry.kind !== 'annual' && before?.kind !== 'annual') return null;
  const days = mvpLeaveDays(stored, today, [
    ...stored.inputs.leave.filter((row) => row.id !== change.entry.id),
    change.entry,
  ]);
  return days === null ? null : { days, basis: 'recorded' };
}
