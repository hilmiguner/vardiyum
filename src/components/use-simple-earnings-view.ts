import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { AppState } from 'react-native';
import { loadSimpleEarningsView } from '../data/simple-earnings-repository';
import type { SimpleEarningsView } from '../domain/simple-earnings-view';

type State =
  { status: 'loading' } | { status: 'error' } | { status: 'loaded'; view: SimpleEarningsView };

export function useSimpleEarningsView(date: string, selectedPeriodKey?: string) {
  const [request, setRequest] = useState(0);
  const [loaded, setLoaded] = useState<{
    date: string;
    selectedPeriodKey: string | undefined;
    request: number;
    state: State;
  } | null>(null);
  const refresh = useCallback(() => setRequest((before) => before + 1), []);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      let generation = 0;
      const read = () => {
        const current = ++generation;
        const publish = (state: State) => {
          if (active && current === generation)
            setLoaded({ date, selectedPeriodKey, request, state });
        };
        publish({ status: 'loading' });
        void loadSimpleEarningsView(date, selectedPeriodKey)
          .then((view) => publish({ status: 'loaded', view }))
          .catch(() => publish({ status: 'error' }));
      };
      read();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') read();
      });
      return () => {
        active = false;
        subscription.remove();
      };
    }, [date, selectedPeriodKey, request]),
  );

  const state: State =
    loaded?.date === date &&
    loaded.selectedPeriodKey === selectedPeriodKey &&
    loaded.request === request
      ? loaded.state
      : { status: 'loading' };
  return { state, refresh };
}
