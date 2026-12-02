import { getDatabase } from './database';
import { loadSchedule } from './shift-repository';
import { loadPayPeriodStartDay } from './pay-period-repository';
import { loadSimpleEarningsViewFromSources } from '../domain/simple-earnings-view';
import {
  appendSimpleEarningsChange,
  readSimpleEarnings,
  type SimpleEarningsChange,
  type SimpleEarningsStore,
  type SimpleEarningsTransaction,
} from '../domain/simple-earnings-store';

async function store(): Promise<SimpleEarningsStore> {
  const db = await getDatabase();
  return {
    async withExclusiveTransaction<T>(
      operation: (tx: SimpleEarningsTransaction) => Promise<T>,
    ): Promise<T> {
      let result: { value: T } | undefined;
      await db.withExclusiveTransactionAsync(async (tx) => {
        result = { value: await operation(tx) };
      });
      if (!result) throw new Error('SIMPLE_TRANSACTION_NOT_COMMITTED');
      return result.value;
    },
  };
}

export async function loadSimpleEarnings() {
  return readSimpleEarnings(await store());
}

export async function saveSimpleEarningsChange(revision: number, change: SimpleEarningsChange) {
  return appendSimpleEarningsChange(await store(), revision, change);
}

export function loadSimpleEarningsView(
  date: string,
  selectedPeriodKey?: string,
  selectedDate?: string,
) {
  return loadSimpleEarningsViewFromSources(
    date,
    {
      readStartDay: loadPayPeriodStartDay,
      readJournal: loadSimpleEarnings,
      readSchedule: loadSchedule,
    },
    selectedPeriodKey,
    selectedDate,
  );
}
