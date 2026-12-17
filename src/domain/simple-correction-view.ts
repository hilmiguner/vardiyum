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
    startedOn: employment.startedOnKnown === false ? '' : employment.startedOn,
    birthDate: employment.birthDate ?? '',
    initialEffectiveFrom: stored.inputs.profile.rates[0].effectiveFrom,
    balanceDate: employment.leaveBalanceAsOf,
    remainingDays:
      employment.openingBalanceKnown === false
        ? ''
        : String(employment.remainingAnnualLeaveDays),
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
  const previous = stored.inputs.profile.employment;
  const startedOn = draft.startedOn.trim();
  const balanceKnown = draft.remainingDays.trim() !== '';
  const remainingDays = balanceKnown ? whole(draft.remainingDays) : 0;
  const balanceDate = draft.balanceDate.trim();
  const employment = {
    startedOn: startedOn || previous.startedOn,
    ...(!startedOn ? { startedOnKnown: false as const } : {}),
    birthDate: draft.birthDate.trim() || null,
    leaveBalanceAsOf: balanceDate,
    remainingAnnualLeaveDays: remainingDays,
    ...(!balanceKnown
      ? { openingBalanceKnown: false as const }
      : { openingBalanceReviewed: true as const }),
    ...(previous.openingDayEntriesExcluded &&
    balanceDate === previous.leaveBalanceAsOf &&
    remainingDays === previous.remainingAnnualLeaveDays &&
    (previous.openingBalanceKnown !== false) === balanceKnown
      ? { openingDayEntriesExcluded: true as const }
      : {}),
    annualLeaveDaysOverride: draft.annualOverride.trim() ? whole(draft.annualOverride) : null,
  };
  const initialEffectiveFrom =
    draft.initialEffectiveFrom.trim() || stored.inputs.profile.rates[0].effectiveFrom;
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
  const net = parseMoneyMinor(draft.net);
  const grossKnown = draft.gross.trim() !== '';
  const rate = validateSimplePayRate({
    effectiveFrom: draft.effectiveFrom.trim(),
    unit: draft.unit,
    agreement: draft.agreement,
    netMinorUnits: net,
    grossMinorUnits: grossKnown ? parseMoneyMinor(draft.gross) : net,
    ...(!grossKnown ? { grossKnown: false as const } : {}),
    weeklyMinutes: draft.weekly.trim() ? parsePayDuration(draft.weekly) : 45 * 60,
    paidMonthlyMinutes:
      draft.unit !== 'daily' && draft.monthly.trim() ? parsePayDuration(draft.monthly) : null,
    ...(draft.unit === 'daily'
      ? { paidDailyMinutes: draft.daily?.trim() ? parsePayDuration(draft.daily) : 450 }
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
