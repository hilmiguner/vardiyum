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
} from './simple-pay-profile.ts';
import {
  estimateSimpleSeverance,
  type SeveranceEstimate,
  type SeveranceInput,
} from './simple-severance.ts';
import { calendarOrdinal } from './shift-engine.ts';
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
  | 'planned_partial_employment_not_payroll';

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

/**
 * Full agreed period estimate, with explicitly entered period records only.
 * No legacy work, statutory tax calculation or severance.
 * A new hire with a single known hourly/daily rate may use the dated plan
 * from employment start. Monthly salary, unknown rates and mixed rates
 * require confirmation instead of guessed calendar-day proration.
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
  const automaticPartial =
    partial &&
    !unknownOpening &&
    !transition &&
    !confirmed &&
    matchingPlan !== null &&
    (rate.unit === 'daily' || (rate.unit === 'hourly' && rate.paidMonthlyMinutes === null));
  if (automaticPartial && matchingPlan) {
    // Verify the complete dated plan before zeroing pre-employment days.
    try {
      const checked = validateRecordedPeriodPlan({
        ...matchingPlan,
        observedOn: bounds.startDate,
      });
      const dailyMinutes = Object.fromEntries(
        Object.entries(checked.dailyMinutes).map(([day, minutes]) => [
          day,
          day < openingDate ? 0 : minutes,
        ]),
      );
      matchingPlan = {
        periodKey,
        startDay,
        dailyMinutes,
        totalMinutes: Object.values(dailyMinutes).reduce((sum, minutes) => sum + minutes, 0),
      };
    } catch {
      return block('amount_out_of_range');
    }
  }
  const estimatedDivisor =
    !partial &&
    !transition &&
    rate.unit === 'monthly' &&
    rate.paidMonthlyMinutes === null &&
    matchingPlan &&
    matchingPlan.totalMinutes > 0 &&
    Number.isSafeInteger(matchingPlan.totalMinutes) &&
    matchingPlan.totalMinutes <= 31 * 1440
      ? matchingPlan.totalMinutes
      : null;
  const adjustmentProfile =
    estimatedDivisor === null
      ? profile
      : {
          ...profile,
          rates: profile.rates.map((row) =>
            row.effectiveFrom === rate.effectiveFrom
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
  let paidMinutes = estimatedDivisor ?? rate.paidMonthlyMinutes;
  let basis: EstimateBasis =
    estimatedDivisor === null
      ? 'full_period_known_rates_not_payroll'
      : 'planned_monthly_divisor_not_payroll';
  if ((partial || transition || unknownOpening) && !automaticPartial) {
    if (!confirmed)
      return block(
        unknownOpening
          ? 'missing_rate'
          : partial
            ? 'partial_employment_period'
            : 'rate_transition',
      );
    if (confirmed.sourceSignature !== simplePeriodBaseSource(profile, periodKey, startDay))
      return block('stale_period_base');
    base = confirmed;
    paidMinutes = confirmed.paidMinutes;
    basis = 'confirmed_period_base_not_payroll';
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
    basis = automaticPartial
      ? 'planned_partial_employment_not_payroll'
      : 'planned_daily_wages_not_payroll';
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
    basis = automaticPartial
      ? 'planned_partial_employment_not_payroll'
      : 'planned_schedule_not_payroll';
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
  if (estimatedDivisor !== null && matchingPlan) {
    for (const row of input.leave) {
      if (
        inPeriod(row.date) &&
        row.kind === 'unpaid' &&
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
