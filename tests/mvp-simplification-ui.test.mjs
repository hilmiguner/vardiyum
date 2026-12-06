import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('Today and Calendar hide overnight marker without changing stored shift offset', () => {
  for (const screen of ['index', 'calendar']) {
    const source = read('src/app/(tabs)/' + screen + '.tsx');
    assert.ok(!source.includes("' (+1)'"));
  }
  assert.ok(read('src/domain/shift-engine.ts').includes('endDayOffset'));
});

test('Calendar uses a localized month and selected-day routine checklist', () => {
  const source = read('src/app/(tabs)/calendar.tsx');
  assert.ok(source.includes('new Intl.DateTimeFormat'));
  assert.ok(source.includes("timeZone: 'UTC'"));
  assert.ok(
    source.includes(
      '<RoutineDayChecklist key={selectedDate} date={selectedDate} showHistory />',
    ),
  );
  assert.ok(source.includes('showWorkDetails ? ('));
});

test('planned duration subtracts configured break for display only', () => {
  const source = read('src/components/scheduled-duration.tsx');
  assert.ok(source.includes('interval.wallMinutes * 60 - interval.breakMinutesPlanned * 60'));
  assert.ok(!source.includes("t('scheduledTimeZone'"));
  assert.ok(!source.includes("t('notActualWorkRecord'"));
});

test('Calendar refreshes civil day at midnight and foreground without moving selected day', () => {
  const source = read('src/app/(tabs)/calendar.tsx');
  assert.ok(
    source.includes('refreshCalendarClockInstant(previous, Date.now(), schedule.timeZone)'),
  );
  assert.ok(source.includes('setInterval(refreshDate, 15_000)'));
  assert.ok(source.includes("if (state === 'active') refreshDate()"));
  const refresh = source.slice(
    source.indexOf('const refreshDate ='),
    source.indexOf('const today = calendarDateInZone'),
  );
  assert.ok(!refresh.includes('setSelectedDate('));
  assert.ok(!refresh.includes('setNoteDraft('));
  assert.ok(
    read('src/data/simple-earnings-repository.ts').includes(
      'date === calendarDateInZone(schedule.timeZone)',
    ),
  );
});

test('approved MVP earnings exposes only pay, remaining leave and entry controls', () => {
  const source = read('src/components/simple-earnings-panel.tsx');
  for (const label of [
    'Aylık net maaş (TL)',
    'Kalan yıllık izin',
    'Maaş geçmişi',
    'Mesai / izin ekle',
    'Normal mesai (1,5×)',
    'Tatil mesaisi',
    'Ücretsiz izin',
  ]) {
    assert.ok(source.includes(label), label);
  }
  for (const label of [
    'Kıdem',
    'Brüt ücret',
    'Doğum tarihi',
    'İşe giriş',
    'Dönem tahminini düzelt',
    'Ödeme kuralları',
    'Eski raporlar',
    'Eski kazanç raporları',
  ]) {
    assert.ok(!source.includes(label), label);
  }
  assert.ok(!source.includes('onLegacy'));
  assert.ok(!read('src/app/(tabs)/earnings.tsx').includes('LegacyEarningsScreen'));
});
test('active dashboard never calls legacy severance calculator', () => {
  const source = read('src/domain/simple-earnings-view.ts');
  assert.ok(source.includes('report: estimateSimplePayDashboard('));
  assert.ok(!source.includes('report: estimateSimpleDashboard('));
});
