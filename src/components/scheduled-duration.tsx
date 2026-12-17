import { useMemo } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { ShiftTemplate } from '../domain/shift-engine';
import { resolveShiftInterval, type ShiftInterval } from '../domain/zoned-shift-time';
import { effectiveBoundaryPolicy } from '../domain/work-records';
import { useAppState } from '../state/app-state';
import { usePalette } from '../theme/colors';

interface Props {
  date: string;
  template: ShiftTemplate;
  timeZone: string;
}

const REASONS = {
  NONEXISTENT_START: 'nonexistentStart',
  NONEXISTENT_END: 'nonexistentEnd',
  AMBIGUOUS_START: 'ambiguousStart',
  AMBIGUOUS_END: 'ambiguousEnd',
  END_NOT_AFTER_START: 'invalidElapsedInterval',
} as const;

/**
 * Display-only planned work after configured break. This never populates a payroll/work entry.
 * Ambiguous boundaries are intentionally NOT guessed.
 */
export function ScheduledDuration({ date, template, timeZone }: Props) {
  const { t } = useTranslation();
  const c = usePalette();
  const { boundaryChoices } = useAppState();
  const interval = useMemo<ShiftInterval | null>(() => {
    try {
      const policy = effectiveBoundaryPolicy(date, template, timeZone, boundaryChoices[date]);
      return resolveShiftInterval(date, template, timeZone, policy);
    } catch {
      // A corrupt/unsupported zone must not crash the entire calendar.
      return null;
    }
  }, [date, template, timeZone, boundaryChoices]);

  if (interval?.status === 'rest') return null;

  const displayedDuration = (totalSeconds: number) => {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return t('hoursAndMinutes', {
      hours,
      minutes: String(minutes).padStart(2, '0'),
      seconds: seconds ? `:${String(seconds).padStart(2, '0')}` : '',
    });
  };

  return (
    <View style={{ gap: 4 }} accessibilityRole="summary">
      {interval?.status === 'resolved' ? (
        <>
          <Text style={{ color: c.text, fontSize: 14, fontWeight: '700' }}>
            {t('plannedWorkDuration', {
              duration: displayedDuration(
                interval.wallMinutes * 60 - interval.breakMinutesPlanned * 60,
              ),
            })}
          </Text>
          {interval.breakMinutesPlanned > 0 ? (
            <Text style={{ color: c.muted, fontSize: 12 }}>
              {t('plannedBreakShort', { minutes: interval.breakMinutesPlanned })}
            </Text>
          ) : null}
        </>
      ) : (
        <Text style={{ color: c.danger, fontSize: 13, fontWeight: '600' }}>
          {interval?.status === 'unresolved'
            ? t(REASONS[interval.reason])
            : t('invalidScheduleTimeZone')}
        </Text>
      )}
    </View>
  );
}
