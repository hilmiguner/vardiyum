import { useCallback, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useAppState } from '../../state/app-state';
import { SimpleEarningsContent } from '../../components/simple-earnings-panel';
import { Action, Muted, Page, Panel } from '../../components/ui';
import { calendarDateInZone } from '../../domain/shift-engine';

export default function EarningsScreen() {
  const { t, i18n } = useTranslation();
  const { schedule, loading, error, reload } = useAppState();
  const [clock, setClock] = useState(() => Date.now());
  const tr = i18n.language.startsWith('tr');
  useFocusEffect(
    useCallback(() => {
      const refresh = () => setClock(Date.now());
      refresh();
      const timer = setInterval(refresh, 15_000);
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') refresh();
      });
      return () => {
        clearInterval(timer);
        subscription.remove();
      };
    }, []),
  );
  if (loading || error) {
    return (
      <Page title={t('earnings')}>
        <Panel>
          <Muted>{loading ? t('loading') : t('databaseError')}</Muted>
          {error ? <Action label={t('retry')} onPress={() => void reload()} /> : null}
        </Panel>
      </Page>
    );
  }
  return (
    <Page
      title={t('earnings')}
      subtitle={tr ? 'Maaş, mesai ve izin takibi' : 'Pay, overtime and leave'}
    >
      <SimpleEarningsContent
        date={calendarDateInZone(schedule.timeZone, new Date(clock))}
      />
    </Page>
  );
}

