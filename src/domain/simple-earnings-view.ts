import { parseMoneyMinor } from './money-text.ts';
import { customPayPeriodBounds, payPeriodForDate } from './pay-period.ts';
import { estimateSimplePayDashboard, type SimpleDashboardReport } from './simple-earnings.ts';
import type { SimpleSetup, SimpleStoredEarnings } from './simple-earnings-store.ts';
import {
  validateSimplePayProfile,
  type SimplePayUnit,
  type SimplePayAgreement,
} from './simple-pay-profile.ts';
import type { HolidayPayPolicy, DeductionPolicy } from './simple-pay-policy.ts';
import { calendarOrdinal, type ShiftSchedule } from './shift-engine.ts';
import {
  canObservePeriodPlan,
  projectCurrentPlannedHours,
  recordedPlanFor,
  type SimplePlannedHours,
} from './simple-planned-hours.ts';

export interface SimpleSetupDraft {
  birthDate: string;
  startedOn: string;
  leaveBalanceAsOf: string;
  remainingDays: string;
  annualOverride: string;
  effectiveFrom: string;
  unit: SimplePayUnit;
  agreement: SimplePayAgreement;
  net: string;
  gross: string;
  weeklyHours: string;
  paidMonthlyHours: string;
  dailyHours?: string;
  holidayPolicy: HolidayPayPolicy | null;
  deductionPolicy: DeductionPolicy;
  serviceConfirmed: boolean;
  benefits: string;
  compensationDays: string;
}

function whole(value: string): number {
  if (!/^(0|[1-9][0-9]{0,5})$/.test(value.trim())) throw new Error('INVALID_WHOLE_NUMBER');
  return Number(value);
}

/** Accept decimal hours with dot/comma; reject non-whole-minute results. */
export function parseSimpleHours(value: string): number {
  const match = /^(0|[1-9][0-9]{0,3})(?:[.,]([0-9]{1,2}))?$/.exec(value.trim());
  if (!match) throw new Error('INVALID_HOURS');
  const hundredths = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  const numerator = hundredths * 60;
  if (numerator % 100 !== 0) throw new Error('INVALID_HOURS');
  return numerator / 100;
}

export function buildSimpleSetup(
  draft: SimpleSetupDraft,
  today: string,
  newOpeningBalance = false,
  startDay = 1,
): SimpleSetup {
  calendarOrdinal(today);
  if (newOpeningBalance && draft.leaveBalanceAsOf.trim() !== today)
    throw new Error('INVALID_OPENING_LEAVE_BASIS');
  const periodStart = customPayPeriodBounds(
    payPeriodForDate(today, startDay),
    startDay,
  ).startDate;
  const startedOn = draft.startedOn.trim();
  const effectiveFrom = draft.effectiveFrom.trim() || startedOn || periodStart;
  const net = parseMoneyMinor(draft.net);
  const grossKnown = draft.gross.trim() !== '';
  const balanceKnown = draft.remainingDays.trim() !== '';
  const profile = validateSimplePayProfile({
    employment: {
      birthDate: draft.birthDate.trim() || null,
      startedOn: startedOn || effectiveFrom,
      ...(!startedOn ? { startedOnKnown: false as const } : {}),
      ...(!balanceKnown ? { openingBalanceKnown: false as const } : {}),
      leaveBalanceAsOf: draft.leaveBalanceAsOf.trim(),
      ...(newOpeningBalance ? { openingDayEntriesExcluded: true as const } : {}),
      remainingAnnualLeaveDays: balanceKnown ? whole(draft.remainingDays) : 0,
      annualLeaveDaysOverride: draft.annualOverride.trim() ? whole(draft.annualOverride) : null,
    },
    rates: [
      {
        effectiveFrom,
        unit: draft.unit,
        agreement: draft.agreement,
        netMinorUnits: net,
        grossMinorUnits: grossKnown ? parseMoneyMinor(draft.gross) : net,
        ...(!grossKnown ? { grossKnown: false as const } : {}),
        weeklyMinutes: draft.weeklyHours.trim() ? parseSimpleHours(draft.weeklyHours) : 45 * 60,
        paidMonthlyMinutes:
          draft.unit !== 'daily' && draft.paidMonthlyHours.trim()
            ? parseSimpleHours(draft.paidMonthlyHours)
            : null,
        ...(draft.unit === 'daily'
          ? {
              paidDailyMinutes: draft.dailyHours?.trim()
                ? parseSimpleHours(draft.dailyHours)
                : 450,
            }
          : {}),
      },
    ],
  });
  if (profile.employment.leaveBalanceAsOf > today) throw new Error('FUTURE_OPENING_BALANCE');
  const benefits = draft.benefits.trim() ? parseMoneyMinor(draft.benefits) : null;
  const compensationDays = draft.compensationDays.trim() ? whole(draft.compensationDays) : 30;
  if ((benefits !== null && benefits < 0) || compensationDays < 30 || compensationDays > 366)
    throw new Error('INVALID_SEVERANCE_SETUP');
  return {
    profile,
    holidayPolicy: draft.holidayPolicy,
    deductionPolicy: draft.deductionPolicy,
    qualifyingLeaveServiceConfirmed: draft.serviceConfirmed,
    severance: {
      qualifyingServiceConfirmed: draft.serviceConfirmed,
      termination: 'hypothetical',
      monthlyBenefitsMinorUnits: benefits,
      compensationDaysPerYear: compensationDays,
    },
  };
}

export type SimpleEarningsView =
  | { status: 'unconfigured'; startDay: number }
  | {
      status: 'ready';
      stored: SimpleStoredEarnings;
      period: ReturnType<typeof customPayPeriodBounds>;
      report: Omit<SimpleDashboardReport, 'severance'>;
      plannedHours?: SimplePlannedHours | null;
      planObservedOn?: string;
    };

export async function loadSimpleEarningsViewFromSources(
  date: string,
  sources: {
    readStartDay: () => Promise<number>;
    readJournal: () => Promise<SimpleStoredEarnings | null>;
    readSchedule?: () => Promise<ShiftSchedule>;
  },
  selectedPeriodKey?: string,
  selectedDate?: string,
): Promise<SimpleEarningsView> {
  const startDay = await sources.readStartDay();
  if (selectedDate !== undefined) calendarOrdinal(selectedDate);
  const key = selectedPeriodKey ?? payPeriodForDate(selectedDate ?? date, startDay);
  const period = customPayPeriodBounds(key, startDay);
  const stored = await sources.readJournal();
  const profile = stored?.inputs.profile;
  const openingDate =
    profile && profile.employment.startedOn > period.startDate
      ? profile.employment.startedOn
      : period.startDate;
  const rate = profile?.rates
    .slice()
    .reverse()
    .find((row) => row.effectiveFrom <= openingDate);
  const plans = stored?.inputs.recordedPlans ?? [];
  const recorded = recordedPlanFor(plans, key, startDay);
  const current = key === payPeriodForDate(date, startDay);
  const liveAllowed = current && canObservePeriodPlan(plans, date, startDay);
  // Use a stored period plan even for a rate with explicit monthly hours:
  // the period's full-day shortcut must not read today's changed template.
  const firstKnownInPeriod = profile?.rates.find(
    (row) => row.effectiveFrom >= openingDate && row.effectiveFrom < period.endExclusiveDate,
  );
  const needsProjection =
    (rate ?? firstKnownInPeriod)?.paidMonthlyMinutes === null ||
    (profile !== undefined &&
      (openingDate > period.startDate ||
        rate === undefined ||
        profile.rates.some(
          (row) =>
            row.effectiveFrom > openingDate && row.effectiveFrom < period.endExclusiveDate,
        )));
  const plannedHours =
    liveAllowed && needsProjection && sources.readSchedule
      ? projectCurrentPlannedHours(await sources.readSchedule(), date, key, startDay)
      : !liveAllowed
        ? recorded
        : null;
  if ((await sources.readStartDay()) !== startDay) throw new Error('STALE_PAY_PERIOD');
  if (stored === null) return { status: 'unconfigured', startDay };
  return {
    status: 'ready',
    stored,
    period,
    plannedHours,
    ...(!liveAllowed && recorded && plannedHours
      ? { planObservedOn: recorded.observedOn }
      : {}),
    report: estimateSimplePayDashboard(
      stored.inputs,
      date,
      startDay,
      stored.qualifyingLeaveServiceConfirmed,
      key,
      plannedHours,
    ),
  };
}
