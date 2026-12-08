import { getDatabase } from './database';
import { loadScheduleFrom } from './shift-repository';
import { readPayPeriodStartDay } from '../domain/pay-period-settings';
import { calendarDateInZone } from '../domain/shift-engine';
import { nextPeriodPlan } from '../domain/simple-planned-hours';
import { loadSimpleEarningsViewFromSources } from '../domain/simple-earnings-view';
import {
  appendSimpleEarningsChange,
  appendSimpleEarningsChanges,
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

/** Save both visible settings atomically with existing journal event types. */
export async function saveSimpleEarningsChanges(
  revision: number,
  changes: readonly SimpleEarningsChange[],
) {
  return appendSimpleEarningsChanges(await store(), revision, changes);
}

/**
 * Record a changed current plan and read the selected view in one SQLite
 * transaction. The pure view loader itself remains read-only.
 */
export async function loadSimpleEarningsView(
  date: string,
  selectedPeriodKey?: string,
  selectedDate?: string,
) {
  const db = await getDatabase();
  let result: Awaited<ReturnType<typeof loadSimpleEarningsViewFromSources>> | undefined;
  await db.withExclusiveTransactionAsync(async (tx) => {
    const journal: SimpleEarningsStore = {
      withExclusiveTransaction: (operation) => operation(tx),
    };
    const startDay = await readPayPeriodStartDay(tx);
    let stored = await readSimpleEarnings(journal);
    const schedule = await loadScheduleFrom(tx);
    // A stale render around midnight must not write yesterday's plan.
    if (
      stored &&
      date === calendarDateInZone(schedule.timeZone) &&
      date >= stored.inputs.profile.employment.startedOn
    ) {
      const plan = nextPeriodPlan(stored.inputs.recordedPlans ?? [], schedule, date, startDay);
      if (plan)
        stored = await appendSimpleEarningsChange(journal, stored.revision, {
          kind: 'record_period_plan',
          plan,
        });
    }
    result = await loadSimpleEarningsViewFromSources(
      date,
      {
        readStartDay: async () => startDay,
        readJournal: async () => stored,
        readSchedule: async () => schedule,
      },
      selectedPeriodKey,
      selectedDate,
    );
  });
  if (!result) throw new Error('SIMPLE_VIEW_TRANSACTION_NOT_COMMITTED');
  return result;
}
