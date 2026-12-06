import { buildSimpleSetup } from './simple-earnings-view.ts';
import { parseMoneyMinor } from './money-text.ts';
import { calendarOrdinal } from './shift-engine.ts';
import {
  appendSimplePayRate,
  validateSimplePayProfile,
  validateSimplePayRate,
} from './simple-pay-profile.ts';
import { openingMvpLeaveCredit, type SimpleLeaveEntry } from './simple-leave.ts';
import type { SimpleEarningsChange, SimpleStoredEarnings } from './simple-earnings-store.ts';

/** New profiles use the same v8 journal with only the two visible inputs. */
export function buildMvpPaySetup(
  net: string,
  remainingDays: string,
  today: string,
  startDay: number,
) {
  return buildSimpleSetup(
    {
      birthDate: '',
      startedOn: '',
      leaveBalanceAsOf: today,
      remainingDays,
      annualOverride: '',
      effectiveFrom: '',
      unit: 'monthly',
      agreement: 'fixed_net',
      net,
      gross: '',
      weeklyHours: '',
      paidMonthlyHours: '225',
      holidayPolicy: 'double_additional',
      deductionPolicy: 'confirmed_paid_minutes',
      serviceConfirmed: false,
      benefits: '',
      compensationDays: '',
    },
    today,
    true,
    startDay,
  );
}

/** Manual credit minus all active annual days through today. */
export function mvpLeaveDays(
  stored: SimpleStoredEarnings,
  today: string,
  entries: readonly SimpleLeaveEntry[] = stored.inputs.leave,
): number | null {
  calendarOrdinal(today);
  const employment = stored.inputs.profile.employment;
  if (today < employment.leaveBalanceAsOf) return null;
  const credit =
    stored.mvpLeaveCredit === undefined
      ? openingMvpLeaveCredit(employment, stored.inputs.leave)
      : stored.mvpLeaveCredit;
  if (credit === null) return null;
  return credit - entries.filter((row) => row.kind === 'annual' && row.date <= today).length;
}

/** Reuse existing append-only event types; do not rewrite past entries or invent gross pay. */
export function buildMvpPayChanges(
  stored: SimpleStoredEarnings,
  net: string,
  remainingDays: string,
  effectiveFrom: string,
  today: string,
): SimpleEarningsChange[] {
  calendarOrdinal(today);
  const changes: SimpleEarningsChange[] = [];
  const profile = stored.inputs.profile;
  const latest = profile.rates[profile.rates.length - 1];
  const amount = net.trim() ? parseMoneyMinor(net) : null;
  if (amount === null && latest.unit === 'monthly') throw new Error('INVALID_NET_RATE');
  if (amount !== null && (latest.unit !== 'monthly' || amount !== latest.netMinorUnits)) {
    calendarOrdinal(effectiveFrom);
    if (effectiveFrom > today || effectiveFrom < latest.effectiveFrom)
      throw new Error('INVALID_RATE_DATE');
    const rate = validateSimplePayRate({
      effectiveFrom,
      unit: 'monthly',
      agreement: 'fixed_net',
      netMinorUnits: amount,
      grossMinorUnits: amount,
      grossKnown: false,
      weeklyMinutes: 45 * 60,
      paidMonthlyMinutes: 225 * 60,
    });
    if (effectiveFrom === latest.effectiveFrom) {
      validateSimplePayProfile({ ...profile, rates: [...profile.rates.slice(0, -1), rate] });
      changes.push({
        kind: 'correct_rate',
        originalEffectiveFrom: latest.effectiveFrom,
        rate,
        reason: 'MVP net pay correction',
      });
    } else {
      appendSimplePayRate(profile, rate);
      changes.push({ kind: 'raise', rate });
    }
  }
  const previousBalance = mvpLeaveDays(stored, today);
  if (remainingDays.trim() === String(previousBalance) && previousBalance !== null) {
    // An unchanged signed deficit is a no-op, too.
    return changes;
  }
  if (remainingDays.trim() !== '') {
    if (!/^(0|[1-9][0-9]{0,4})$/.test(remainingDays.trim()))
      throw new Error('INVALID_OPENING_LEAVE_BALANCE');
    const days = Number(remainingDays.trim());
    if (days > 36600) throw new Error('INVALID_OPENING_LEAVE_BALANCE');
    if (days !== previousBalance) {
      // The entered balance includes today's existing usage. Store the
      // pre-entry equivalent so later same-day adds/removes still count.
      const sameDay = stored.inputs.leave.filter(
        (row) => row.kind === 'annual' && row.date === today,
      ).length;
      const employment = { ...profile.employment };
      delete employment.openingBalanceKnown;
      const checked = validateSimplePayProfile({
        ...profile,
        employment: {
          ...employment,
          leaveBalanceAsOf: today,
          remainingAnnualLeaveDays: days + sameDay,
          openingBalanceReviewed: true,
          openingDayEntriesExcluded: true,
        },
      });
      changes.push({
        kind: 'correct_setup',
        employment: checked.employment,
        initialEffectiveFrom: profile.rates[0].effectiveFrom,
        holidayPolicy: stored.inputs.holidayPolicy,
        deductionPolicy: stored.inputs.deductionPolicy,
        qualifyingLeaveServiceConfirmed: false,
        severance: { ...stored.severance, qualifyingServiceConfirmed: false },
        reviewedOn: today,
        reason: 'MVP manual leave balance',
      });
    }
  } else if (previousBalance !== null) {
    throw new Error('INVALID_OPENING_LEAVE_BALANCE');
  }
  return changes;
}
