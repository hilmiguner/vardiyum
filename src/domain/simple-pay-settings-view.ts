import { parseMoneyMinor, minorUnitsToInput } from './money-text.ts';
import { calendarOrdinal } from './shift-engine.ts';
import {
  appendSimplePayRate,
  validateSimplePayRate,
  type SimplePayRate,
  type SimplePayUnit,
  type SimplePayAgreement,
} from './simple-pay-profile.ts';
import { validateSimplePolicyHistory, type SimplePolicyRevision } from './simple-pay-policy.ts';
import { confirmSimplePeriodBase } from './simple-period-base.ts';
import type { SimpleStoredEarnings, SimpleEarningsChange } from './simple-earnings-store.ts';
import type { CustomPayPeriod } from './pay-period.ts';

export interface SimpleRateDraft {
  effectiveFrom: string;
  unit: SimplePayUnit;
  agreement: SimplePayAgreement;
  net: string;
  gross: string;
  weekly: string;
  monthly: string;
  daily?: string;
}

export function durationInput(minutes: number | null): string {
  if (minutes === null) return '';
  if (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > 31 * 1440)
    throw new Error('INVALID_PAY_DURATION');
  return String(Math.floor(minutes / 60)) + ':' + String(minutes % 60).padStart(2, '0');
}

export function parsePayDuration(value: string): number {
  const match = /^([0-9]{1,3})(?::([0-5][0-9]))?$/.exec(value.trim());
  if (!match) throw new Error('INVALID_PAY_DURATION');
  const minutes = Number(match[1]) * 60 + Number(match[2] ?? 0);
  if (minutes > 31 * 1440) throw new Error('INVALID_PAY_DURATION');
  return minutes;
}

export function rateDraft(rate: SimplePayRate, effectiveFrom: string): SimpleRateDraft {
  return {
    effectiveFrom,
    unit: rate.unit,
    agreement: rate.agreement,
    net: minorUnitsToInput(rate.netMinorUnits),
    gross: rate.grossKnown === false ? '' : minorUnitsToInput(rate.grossMinorUnits),
    weekly: durationInput(rate.weeklyMinutes),
    monthly: durationInput(rate.paidMonthlyMinutes),
    ...(rate.unit === 'daily' ? { daily: durationInput(rate.paidDailyMinutes ?? null) } : {}),
  };
}

export function buildRateChange(
  stored: SimpleStoredEarnings,
  draft: SimpleRateDraft,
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
  appendSimplePayRate(stored.inputs.profile, rate);
  return { kind: 'raise', rate };
}

export function buildPolicyChange(
  stored: SimpleStoredEarnings,
  policy: SimplePolicyRevision,
  today: string,
): SimpleEarningsChange {
  calendarOrdinal(today);
  const revision = { ...policy, effectiveFrom: policy.effectiveFrom.trim() };
  if (revision.effectiveFrom > today) throw new Error('FUTURE_PAY_CHANGE');
  const history = validateSimplePolicyHistory(stored.inputs.profile.employment.startedOn, [
    ...(stored.inputs.policyHistory ?? []),
    revision,
  ]);
  return { kind: 'policy', policy: history[history.length - 1] };
}

export function buildPeriodBaseChange(
  stored: SimpleStoredEarnings,
  period: CustomPayPeriod,
  net: string,
  gross: string,
  paid: string,
): SimpleEarningsChange {
  return {
    kind: 'confirm_period_base',
    base: confirmSimplePeriodBase(stored.inputs.profile, period.periodKey, period.startDay, {
      netMinorUnits: parseMoneyMinor(net),
      grossMinorUnits: parseMoneyMinor(gross),
      paidMinutes: parsePayDuration(paid),
    }),
  };
}
