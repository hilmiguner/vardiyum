import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { formatMoneyMinor, formatMvpPayMinor } from '../src/domain/money-text.ts';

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

test('MVP Turkish pay uses TL for display only; legacy and English currency labels are unchanged', () => {
  assert.equal(formatMvpPayMinor(4880000, 'tr'), '48.800,00 TL');
  assert.equal(formatMvpPayMinor(-20000, 'tr'), '-200,00 TL');
  assert.equal(formatMvpPayMinor(4880000, 'en'), '48,800.00 TRY');
  assert.equal(formatMoneyMinor(4880000, 'TRY', 'tr'), '48.800,00 TRY');
  const source = read('src/components/simple-earnings-panel.tsx');
  assert.equal((source.match(/formatMvpPayMinor\(/g) ?? []).length, 3);
  assert.ok(!source.includes('formatMoneyMinor('));
});

test('approved polish separates pay settings and secondary cancel from primary actions', () => {
  const source = read('src/components/simple-earnings-panel.tsx');
  assert.ok(source.includes("{l('Maaş', 'Pay')}"));
  assert.ok(source.includes('onPress={() => setSettings(true)}'));
  assert.ok(!source.includes('>⚙</Text>'));
  assert.equal((source.match(/<CancelAction\b/g) ?? []).length, 2);
  const cancel = source.slice(
    source.indexOf('function CancelAction('),
    source.indexOf('function Option('),
  );
  assert.ok(cancel.includes('borderColor: c.border'));
  assert.ok(!cancel.includes('backgroundColor: c.accent'));
});

test('duration inputs share a wrapping row without changing the existing draft fields', () => {
  const source = read('src/components/simple-earnings-panel.tsx');
  const row = source.indexOf("flexDirection: 'row', flexWrap: 'wrap', gap: 10");
  assert.ok(row >= 0);
  const fields = source.slice(row, source.indexOf('{impact ? (', row));
  for (const field of ['hours', 'minutes']) {
    assert.ok(fields.includes('value={draft.' + field + '}'));
    assert.ok(fields.includes("changeField('" + field + "', value)"));
  }
});

test('active earnings card and annual entry preview share manual tracked balance', () => {
  const source = read('src/components/simple-earnings-panel.tsx');
  assert.ok(source.includes('mvpLeaveDays(view.stored, view.report.asOf)'));
  assert.ok(
    source.includes('previewMvpAnnualLeaveImpact(stored, period, date, draft, editor?.id)'),
  );
  assert.ok(!source.includes('previewAnnualLeaveImpact'));
});
