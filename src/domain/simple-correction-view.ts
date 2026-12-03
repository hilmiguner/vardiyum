import { minorUnitsToInput, parseMoneyMinor } from './money-text.ts';
import { calendarOrdinal } from './shift-engine.ts';
import { validateSimplePayProfile, validateSimplePayRate } from './simple-pay-profile.ts';
import {
  validateSimplePolicyHistory,
  type HolidayPayPolicy,
  type DeductionPolicy,
} from './simple-pay-policy.ts';
import { parsePayDuration, type SimpleRateDraft } from './simple-pay-settings-view.ts';
import type { SimpleStoredEarnings, SimpleEarningsChange } from './simple-earnings-store.ts';

export interface EmploymentCorrectionDraft {
  startedOn: string;
  birthDate: string;
  initialEffectiveFrom: string;
  balanceDate: string;
  remainingDays: string;
  annualOverride: string;
  holidayPolicy: HolidayPayPolicy | null;
  deductionPolicy: DeductionPolicy;
  leaveService: boolean;
  severanceService: boolean;
  benefits: string;
  compensationDays: string;
  reason: string;
}

function whole(text: string): number {
  if (!/^(0|[1-9][0-9]{0,5})$/.test(text.trim())) throw new Error('INVALID_WHOLE_NUMBER');
  return Number(text.trim());
}

function correctionReason(text: string): string {
  const value = text.trim();
  if (value.length < 3 || value.length > 300) throw new Error('INVALID_CORRECTION_REASON');
  return value;
}

export function employmentCorrectionDraft(
  stored: SimpleStoredEarnings,
): EmploymentCorrectionDraft {
  const employment = stored.inputs.profile.employment;
  return {
    startedOn: employment.startedOn,
    birthDate: employment.birthDate,
    initialEffectiveFrom: stored.inputs.profile.rates[0].effectiveFrom,
    balanceDate: employment.leaveBalanceAsOf,
    remainingDays: String(employment.remainingAnnualLeaveDays),
    annualOverride:
      employment.annualLeaveDaysOverride === null
        ? ''
        : String(employment.annualLeaveDaysOverride),
    holidayPolicy: stored.inputs.holidayPolicy,
    deductionPolicy: stored.inputs.deductionPolicy,
    // Never preselect a new confirmation of qualifying service.
    leaveService: false,
    severanceService: false,
    benefits:
      stored.severance.monthlyBenefitsMinorUnits === null
        ? ''
        : minorUnitsToInput(stored.severance.monthlyBenefitsMinorUnits),
    compensationDays: String(stored.severance.compensationDaysPerYear),
    reason: '',
  };
}

export function buildEmploymentCorrection(
  stored: SimpleStoredEarnings,
  draft: EmploymentCorrectionDraft,
  today: string,
): SimpleEarningsChange {
  calendarOrdinal(today);
  const employment = {
    startedOn: draft.startedOn.trim(),
    birthDate: draft.birthDate.trim(),
    leaveBalanceAsOf: draft.balanceDate.trim(),
    remainingAnnualLeaveDays: whole(draft.remainingDays),
    annualLeaveDaysOverride: draft.annualOverride.trim() ? whole(draft.annualOverride) : null,
  };
  const initialEffectiveFrom = draft.initialEffectiveFrom.trim();
  const checked = validateSimplePayProfile({
    employment,
    rates: stored.inputs.profile.rates.map((row, index) =>
      index === 0 ? { ...row, effectiveFrom: initialEffectiveFrom } : row,
    ),
  });
  if (employment.leaveBalanceAsOf > today) throw new Error('FUTURE_OPENING_BALANCE');
  if (
    [...stored.inputs.overtime, ...stored.inputs.leave].some(
      (row) => row.date < employment.startedOn,
    )
  )
    throw new Error('CORRECTION_CONFLICTS_WITH_ENTRIES');
  validateSimplePolicyHistory(employment.startedOn, stored.inputs.policyHistory ?? []);
  const benefits = draft.benefits.trim() ? parseMoneyMinor(draft.benefits) : null;
  const days = whole(draft.compensationDays);
  if ((benefits !== null && benefits < 0) || days < 30 || days > 366)
    throw new Error('INVALID_SEVERANCE_SETUP');
  return {
    kind: 'correct_setup',
    employment: checked.employment,
    initialEffectiveFrom,
    holidayPolicy: draft.holidayPolicy,
    deductionPolicy: draft.deductionPolicy,
    qualifyingLeaveServiceConfirmed: draft.leaveService,
    severance: {
      ...stored.severance,
      qualifyingServiceConfirmed: draft.severanceService,
      monthlyBenefitsMinorUnits: benefits,
      compensationDaysPerYear: days,
    },
    reviewedOn: today,
    reason: correctionReason(draft.reason),
  };
}

export function buildRateCorrection(
  stored: SimpleStoredEarnings,
  originalEffectiveFrom: string,
  draft: SimpleRateDraft,
  reason: string,
  today: string,
): SimpleEarningsChange {
  calendarOrdinal(today);
  const rate = validateSimplePayRate({
    effectiveFrom: draft.effectiveFrom.trim(),
    unit: draft.unit,
    agreement: draft.agreement,
    netMinorUnits: parseMoneyMinor(draft.net),
    grossMinorUnits: parseMoneyMinor(draft.gross),
    weeklyMinutes: parsePayDuration(draft.weekly),
    paidMonthlyMinutes:
      draft.unit !== 'daily' && draft.monthly.trim() ? parsePayDuration(draft.monthly) : null,
    ...(draft.unit === 'daily'
      ? { paidDailyMinutes: parsePayDuration(draft.daily ?? '') }
      : {}),
  });
  if (rate.effectiveFrom > today) throw new Error('FUTURE_PAY_CHANGE');
  const index = stored.inputs.profile.rates.findIndex(
    (row) => row.effectiveFrom === originalEffectiveFrom,
  );
  if (index < 0) throw new Error('SIMPLE_RATE_NOT_FOUND');
  validateSimplePayProfile({
    ...stored.inputs.profile,
    rates: stored.inputs.profile.rates.map((row, i) => (i === index ? rate : row)),
  });
  return {
    kind: 'correct_rate',
    originalEffectiveFrom,
    rate,
    reason: correctionReason(reason),
  };
}
