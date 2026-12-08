import { customPayPeriodBounds, payPeriodForDate } from './pay-period.ts';
import {
  estimateAnnualLeaveBalance,
  estimateSimpleLeaveDeduction,
  type AnnualLeaveBalance,
  type SimpleLeaveEntry,
} from './simple-leave.ts';
import {
  estimateSimpleOvertime,
  type HolidayPayPolicy,
  type SimpleOvertimeAmount,
  type SimpleOvertimeEntry,
} from './simple-overtime.ts';
import {
  estimateSimpleMonthlyBase,
  simplePayRateOn,
  validateSimplePayProfile,
  type SimplePayProfile,
  type SimplePayRate,
} from './simple-pay-profile.ts';
import {
  estimateSimpleSeverance,
  type SeveranceEstimate,
  type SeveranceInput,
} from './simple-severance.ts';
import { addCalendarDays, calendarOrdinal } from './shift-engine.ts';
import {
  validateRecordedPeriodPlan,
  type RecordedPeriodPlan,
  type SimplePlannedHours,
} from './simple-planned-hours.ts';
import type { SimplePolicyRevision } from './simple-pay-policy.ts';
import {
  simplePeriodBaseSource,
  validateSimplePeriodBase,
  type SimplePeriodBase,
} from './simple-period-base.ts';

export interface SimpleEarningsInputs {
  readonly profile: SimplePayProfile;
  readonly overtime: readonly SimpleOvertimeEntry[];
  readonly leave: readonly SimpleLeaveEntry[];
  readonly holidayPolicy: HolidayPayPolicy | null;
  readonly deductionPolicy: 'confirmed_paid_minutes' | null;
  readonly policyHistory?: readonly SimplePolicyRevision[];
  readonly confirmedBases?: readonly SimplePeriodBase[];
  readonly recordedPlans?: readonly RecordedPeriodPlan[];
  readonly serviceReconciledThrough?: string;
}

type BlockReason =
  | 'partial_employment_period'
  | 'missing_rate'
  | 'rate_transition'
  | 'stale_period_base'
  | 'missing_paid_hours'
  | 'holiday_policy'
  | 'deduction_policy'
  | 'leave_overtime_conflict'
  | 'deduction_exceeds_base'
  | 'amount_out_of_range';

type EstimateBasis =
  | 'full_period_known_rates_not_payroll'
  | 'confirmed_period_base_not_payroll'
  | 'planned_schedule_not_payroll'
  | 'planned_monthly_divisor_not_payroll'
  | 'planned_daily_wages_not_payroll'
  | 'planned_partial_employment_not_payroll'
  | 'automatic_transition_not_payroll'
  | 'estimated_monthly_divisor_not_payroll';

export type SimpleEarningsReport =
  | { status: 'blocked'; reason: BlockReason; periodKey: string; startDay: number }
  | {
      status: 'estimated';
      periodKey: string;
      startDay: number;
      basis: EstimateBasis;
      currency: 'TRY';
      base: SimpleOvertimeAmount;
      extra: SimpleOvertimeAmount;
      holiday: SimpleOvertimeAmount;
      unpaidDeduction: SimpleOvertimeAmount;
      total: SimpleOvertimeAmount;
    };

export interface SimpleDashboardReport {
  readonly asOf: string;
  readonly earnings: SimpleEarningsReport;
  readonly annualLeave: AnnualLeaveBalance;
  readonly severance: SeveranceEstimate;
}

const MAX_MONEY = 1_000_000_000_000n;

/** Approximate pay only: no payroll, tax or inferred actual work. */
const DEFAULT_MONTHLY_MINUTES = 225 * 60;

/** One complete plan when available, otherwise calendar-day weights for monthly pay. */
function automaticPeriodBase(
  rates: readonly SimplePayRate[],
  start: string,
  end: string,
  openingDate: string,
  plan: SimplePlannedHours | null,
): { base: SimpleOvertimeAmount; paidMinutes: number } | null {
  const days = calendarOrdinal(end) - calendarOrdinal(start);
  const usePlanWeights = plan !== null && plan.totalMinutes > 0;
  const weights = usePlanWeights ? plan.totalMinutes : days;
  const denominator = BigInt(weights) * 60n;
  let net = 0n;
  let gross = 0n;
  let paid = 0n;
  let cursor = -1;
  for (let day = start; day < end; day = addCalendarDays(day, 1)) {
    while (cursor + 1 < rates.length && rates[cursor + 1].effectiveFrom <= day) cursor++;
    if (day < openingDate || cursor < 0) continue;
    const rate = rates[cursor];
    const minutes = plan?.dailyMinutes[day] ?? 0;
    const weight = BigInt(usePlanWeights ? minutes : 1);
    let factor: bigint;
    if (rate.unit === 'daily') {
      if (!plan) return null;
      factor = minutes > 0 ? denominator : 0n;
      paid += BigInt(minutes) * BigInt(weights);
    } else if (rate.unit === 'hourly' && rate.paidMonthlyMinutes === null) {
      if (!plan) return null;
      factor = BigInt(minutes) * BigInt(weights);
      paid += BigInt(minutes) * BigInt(weights);
    } else {
      const monthly =
        rate.paidMonthlyMinutes ?? (plan?.totalMinutes || DEFAULT_MONTHLY_MINUTES);
      factor = rate.unit === 'monthly' ? weight * 60n : weight * BigInt(monthly);
      paid += weight * BigInt(monthly);
    }
    net += BigInt(rate.netMinorUnits) * factor;
    gross += BigInt(rate.grossMinorUnits) * factor;
  }
  const round = (value: bigint, divisor: bigint) => (value + divisor / 2n) / divisor;
  const n = round(net, denominator);
  const g = round(gross, denominator);
  const m = round(paid, BigInt(weights));
  if (n < 0n || g < n || g > MAX_MONEY || m > BigInt(31 * 1440)) return null;
  return {
    base: { netMinorUnits: Number(n), grossMinorUnits: Number(g) },
    paidMinutes: Number(m),
  };
}

/**
 * Current/recorded plan estimates dated earnings. Valid explicit overrides
 * retain priority; unknown earlier rates are never backfilled.
 */
export function estimateSimpleEarningsPeriod(
  input: SimpleEarningsInputs,
  periodKey: string,
  startDay: number,
  plannedHours?: SimplePlannedHours | null,
): SimpleEarningsReport {
  const profile = validateSimplePayProfile(input.profile);
  const bounds = customPayPeriodBounds(periodKey, startDay);
  const block = (reason: BlockReason): SimpleEarningsReport => ({
    status: 'blocked',
    reason,
    periodKey,
    startDay,
  });
  const inPeriod = (date: string) => date >= bounds.startDate && date < bounds.endExclusiveDate;

  const partial = profile.employment.startedOn > bounds.startDate;
  if (profile.employment.startedOn >= bounds.endExclusiveDate)
    return block('partial_employment_period');
  const openingDate = partial ? profile.employment.startedOn : bounds.startDate;
  const openingRate = simplePayRateOn(profile, openingDate);
  const rate =
    openingRate ??
    profile.rates.find((row) => row.effectiveFrom > openingDate && inPeriod(row.effectiveFrom));
  if (!rate) return block(partial ? 'partial_employment_period' : 'missing_rate');
  const unknownOpening = openingRate === null;
  const transition = profile.rates.some(
    (row) => row.effectiveFrom > openingDate && inPeriod(row.effectiveFrom),
  );
  const confirmations = (input.confirmedBases ?? []).map(validateSimplePeriodBase);
  const keys = confirmations.map((row) => row.periodKey + ':' + row.startDay);
  if (new Set(keys).size !== keys.length) throw new Error('DUPLICATE_SIMPLE_PERIOD_BASE');
  const confirmed = confirmations.find(
    (row) => row.periodKey === periodKey && row.startDay === startDay,
  );
  let matchingPlan =
    plannedHours?.periodKey === periodKey && plannedHours.startDay === startDay
      ? plannedHours
      : null;
  if (matchingPlan) {
    try {
      matchingPlan = validateRecordedPeriodPlan({
        ...matchingPlan,
        observedOn: bounds.startDate,
      });
    } catch {
      return block('amount_out_of_range');
    }
  }
  const specialPeriod = partial || transition || unknownOpening;
  const validConfirmed =
    confirmed &&
    confirmed.sourceSignature === simplePeriodBaseSource(profile, periodKey, startDay)
      ? confirmed
      : null;
  const autoBase =
    specialPeriod && !validConfirmed
      ? automaticPeriodBase(
          profile.rates,
          bounds.startDate,
          bounds.endExclusiveDate,
          openingDate,
          matchingPlan,
        )
      : null;
  // Use the agreed monthly divisor when known; otherwise the period plan,
  // or a clearly approximate 225-hour fallback. Never persist the fallback.
  const estimatedDivisor = matchingPlan?.totalMinutes || DEFAULT_MONTHLY_MINUTES;
  const usesEstimatedDivisor = profile.rates.some(
    (row) =>
      row.unit === 'monthly' &&
      row.paidMonthlyMinutes === null &&
      row.effectiveFrom < bounds.endExclusiveDate &&
      (row.effectiveFrom === rate.effectiveFrom || row.effectiveFrom >= openingDate),
  );
  const adjustmentProfile = {
    ...profile,
    rates: profile.rates.map((row) =>
      row.unit === 'monthly' && row.paidMonthlyMinutes === null
        ? { ...row, paidMonthlyMinutes: estimatedDivisor }
        : row,
    ),
  };
  // Daily wages require the selected period's own schedule, not today's
  // schedule reconstructed for an earlier month.
  if (!partial && !transition && rate.unit === 'daily' && !matchingPlan)
    return block('missing_paid_hours');
  const overtime = estimateSimpleOvertime(
    adjustmentProfile,
    periodKey,
    startDay,
    input.overtime,
    input.holidayPolicy,
    input.policyHistory,
  );
  const deduction = estimateSimpleLeaveDeduction(
    adjustmentProfile,
    periodKey,
    startDay,
    input.leave,
    input.deductionPolicy,
    input.policyHistory,
    matchingPlan?.dailyMinutes,
  );

  let base: SimpleOvertimeAmount;
  let paidMinutes =
    rate.paidMonthlyMinutes ?? (rate.unit === 'monthly' ? estimatedDivisor : null);
  let basis: EstimateBasis = usesEstimatedDivisor
    ? matchingPlan?.totalMinutes
      ? 'planned_monthly_divisor_not_payroll'
      : 'estimated_monthly_divisor_not_payroll'
    : 'full_period_known_rates_not_payroll';
  if (specialPeriod) {
    if (validConfirmed) {
      base = validConfirmed;
      paidMinutes = validConfirmed.paidMinutes;
      basis = 'confirmed_period_base_not_payroll';
    } else if (autoBase) {
      base = autoBase.base;
      paidMinutes = autoBase.paidMinutes;
      basis =
        partial &&
        !unknownOpening &&
        !transition &&
        matchingPlan &&
        (rate.unit === 'daily' || (rate.unit === 'hourly' && rate.paidMonthlyMinutes === null))
          ? 'planned_partial_employment_not_payroll'
          : 'automatic_transition_not_payroll';
    } else {
      return block(confirmed ? 'stale_period_base' : 'missing_paid_hours');
    }
  } else if (rate.unit === 'daily' && matchingPlan) {
    let days = 0;
    let minutes = 0;
    for (const [day, duration] of Object.entries(matchingPlan.dailyMinutes)) {
      if (!inPeriod(day) || !Number.isSafeInteger(duration) || duration < 0 || duration > 1440)
        return block('amount_out_of_range');
      calendarOrdinal(day);
      if (duration > 0) days++;
      minutes += duration;
    }
    const periodDays =
      calendarOrdinal(bounds.endExclusiveDate) - calendarOrdinal(bounds.startDate);
    if (
      Object.keys(matchingPlan.dailyMinutes).length !== periodDays ||
      minutes !== matchingPlan.totalMinutes
    )
      return block('amount_out_of_range');
    const net = BigInt(rate.netMinorUnits) * BigInt(days);
    const gross = BigInt(rate.grossMinorUnits) * BigInt(days);
    if (gross > MAX_MONEY) return block('amount_out_of_range');
    base = { netMinorUnits: Number(net), grossMinorUnits: Number(gross) };
    paidMinutes = minutes;
    basis = 'planned_daily_wages_not_payroll';
  } else if (rate.unit === 'hourly' && rate.paidMonthlyMinutes === null && matchingPlan) {
    if (
      !Number.isSafeInteger(matchingPlan.totalMinutes) ||
      matchingPlan.totalMinutes < 0 ||
      matchingPlan.totalMinutes > 31 * 1440
    )
      return block('amount_out_of_range');
    for (const row of input.leave) {
      if (
        inPeriod(row.date) &&
        row.kind === 'unpaid' &&
        row.unpaidMinutes! > (matchingPlan.dailyMinutes[row.date] ?? 0)
      )
        return block('deduction_exceeds_base');
    }
    paidMinutes = matchingPlan.totalMinutes;
    basis = 'planned_schedule_not_payroll';
    if (paidMinutes === 0) base = { netMinorUnits: 0, grossMinorUnits: 0 };
    else {
      const estimated = estimateSimpleMonthlyBase({ ...rate, paidMonthlyMinutes: paidMinutes });
      if (estimated.status !== 'estimated') return block('missing_paid_hours');
      base = estimated;
    }
  } else {
    const estimated = estimateSimpleMonthlyBase(rate);
    if (estimated.status !== 'estimated') return block('missing_paid_hours');
    base = estimated;
  }
  if (usesEstimatedDivisor && matchingPlan && matchingPlan.totalMinutes > 0) {
    for (const row of input.leave) {
      if (
        inPeriod(row.date) &&
        row.kind === 'unpaid' &&
        simplePayRateOn(profile, row.date)?.unit === 'monthly' &&
        simplePayRateOn(profile, row.date)?.paidMonthlyMinutes === null &&
        row.unpaidMinutes! > (matchingPlan.dailyMinutes[row.date] ?? 0)
      )
        return block('deduction_exceeds_base');
    }
  }
  if (overtime.status !== 'estimated') return block(overtime.reason);
  if (deduction.status !== 'estimated') return block(deduction.reason);

  // Leave currently represents a whole charged civil day. An overtime entry
  // on the same day requires review rather than assuming independent hours.
  const leaveDates = new Set(
    input.leave.filter((row) => inPeriod(row.date)).map((row) => row.date),
  );
  if (input.overtime.some((row) => leaveDates.has(row.date)))
    return block('leave_overtime_conflict');

  const unpaidMinutes = input.leave
    .filter((row) => inPeriod(row.date) && row.kind === 'unpaid')
    .reduce((sum, row) => sum + row.unpaidMinutes!, 0);
  if (
    (paidMinutes !== null && unpaidMinutes > paidMinutes) ||
    deduction.netMinorUnits > base.netMinorUnits ||
    deduction.grossMinorUnits > base.grossMinorUnits
  )
    return block('deduction_exceeds_base');

  const net =
    BigInt(base.netMinorUnits) +
    BigInt(overtime.total.netMinorUnits) -
    BigInt(deduction.netMinorUnits);
  const gross =
    BigInt(base.grossMinorUnits) +
    BigInt(overtime.total.grossMinorUnits) -
    BigInt(deduction.grossMinorUnits);
  if (net < 0n || gross < net || gross > MAX_MONEY) return block('amount_out_of_range');

  return {
    status: 'estimated',
    periodKey,
    startDay,
    basis,
    currency: 'TRY',
    base: { netMinorUnits: base.netMinorUnits, grossMinorUnits: base.grossMinorUnits },
    extra: overtime.extra,
    holiday: overtime.holiday,
    unpaidDeduction: {
      netMinorUnits: deduction.netMinorUnits,
      grossMinorUnits: deduction.grossMinorUnits,
    },
    total: { netMinorUnits: Number(net), grossMinorUnits: Number(gross) },
  };
}

/** Active MVP dashboard: pay and leave only. No severance calculation. */
export function estimateSimplePayDashboard(
  input: SimpleEarningsInputs,
  asOf: string,
  startDay: number,
  qualifyingLeaveServiceConfirmed: boolean,
  selectedPeriodKey?: string,
  plannedHours?: SimplePlannedHours | null,
): Omit<SimpleDashboardReport, 'severance'> {
  calendarOrdinal(asOf);
  const profile = validateSimplePayProfile(input.profile);
  if (asOf < profile.employment.startedOn) throw new Error('DASHBOARD_BEFORE_EMPLOYMENT');
  const earnings = estimateSimpleEarningsPeriod(
    input,
    selectedPeriodKey ?? payPeriodForDate(asOf, startDay),
    startDay,
    plannedHours,
  );
  const annualLeave = estimateAnnualLeaveBalance(
    profile.employment,
    input.leave,
    asOf,
    qualifyingLeaveServiceConfirmed,
    input.serviceReconciledThrough,
  );
  return { asOf, earnings, annualLeave };
}

/** Shared read-only source for the future Today and Earnings views. */
export function estimateSimpleDashboard(
  input: SimpleEarningsInputs,
  asOf: string,
  startDay: number,
  qualifyingLeaveServiceConfirmed: boolean,
  severanceInput: Omit<SeveranceInput, 'asOf'>,
  selectedPeriodKey?: string,
  plannedHours?: SimplePlannedHours | null,
): SimpleDashboardReport {
  calendarOrdinal(asOf);
  const profile = validateSimplePayProfile(input.profile);
  if (asOf < profile.employment.startedOn) throw new Error('DASHBOARD_BEFORE_EMPLOYMENT');
  const currentPeriod = payPeriodForDate(asOf, startDay);
  const earnings = estimateSimpleEarningsPeriod(
    input,
    selectedPeriodKey ?? currentPeriod,
    startDay,
    plannedHours,
  );
  const annualLeave = estimateAnnualLeaveBalance(
    profile.employment,
    input.leave,
    asOf,
    qualifyingLeaveServiceConfirmed,
    input.serviceReconciledThrough,
  );
  // A recorded unpaid absence might interrupt qualifying service. Do not
  // silently count it as continuous service even if the initial setup did.
  const unpaidServiceReview = input.leave.some(
    (row) =>
      row.kind === 'unpaid' &&
      row.date <= asOf &&
      (input.serviceReconciledThrough === undefined ||
        row.date > input.serviceReconciledThrough),
  );
  const severance = estimateSimpleSeverance(profile, {
    ...severanceInput,
    asOf,
    qualifyingServiceConfirmed:
      severanceInput.qualifyingServiceConfirmed === true && !unpaidServiceReview,
  });
  return { asOf, earnings, annualLeave, severance };
}
