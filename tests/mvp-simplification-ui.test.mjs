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

test('earnings groups three corrections under a single update entry without merging write modes', () => {
  const source = read('src/components/simple-earnings-panel.tsx');
  const main = source.slice(
    source.indexOf("<Heading>{l('Ücret bilgileri', 'Pay details')}</Heading>"),
    source.indexOf('{canConfirmBase ? ('),
  );
  assert.ok(main.includes("setSettings('update')"));
  assert.ok(main.includes("setSettings('rate')"));
  for (const mode of ['policy', 'correct_rate', 'employment']) {
    assert.ok(!main.includes("setSettings('" + mode + "')"));
    const hub = source.slice(
      source.indexOf("if (settings === 'update')"),
      source.indexOf("if (settings === 'employment')"),
    );
    assert.ok(hub.includes("setSettings('" + mode + "')"));
  }
  assert.ok(source.includes('buildRateCorrection(stored, original, rate, reason, date)'));
  assert.ok(source.includes('buildPolicyChange(stored, policy, date)'));
  assert.ok(source.includes('buildEmploymentCorrection(view.stored, draft, date)'));
});

test('unpaid leave copy and optional historical rules preserve the original policy value', () => {
  const source = read('src/components/simple-earnings-panel.tsx');
  assert.ok(source.includes('İzin alınan süre kadar'));
  assert.ok(!source.includes('Teyitli ücret dakikasına göre'));
  assert.ok(source.includes("deductionPolicy: 'confirmed_paid_minutes'"));
  assert.ok(source.includes("set('deductionPolicy', 'confirmed_paid_minutes')"));
  assert.ok(source.includes('const [showInitialRules, setShowInitialRules] = useState(false)'));
  assert.ok(source.includes('{showInitialRules ? ('));
});

test('blocked severance explains unpaid leave review without bypassing service checks', () => {
  const source = read('src/components/simple-earnings-panel.tsx');
  assert.ok(source.includes("severance.reason === 'service_history'"));
  assert.ok(source.includes('Ücretsiz izin kaydın var.'));
  assert.ok(source.includes('İş ve ödeme bilgilerini güncelle → İş, izin ve kıdem bilgileri.'));
  assert.ok(source.includes('Ücretsiz izinler dahil bugüne kadar kesintisiz hak kazandıran'));
  assert.ok(read('src/domain/simple-earnings.ts').includes('&& !unpaidServiceReview'));
});

test('minimal earnings setup keeps optional personal and gross inputs behind details', () => {
  const source = read('src/components/simple-earnings-panel.tsx');
  const setup = source.slice(
    source.indexOf('function SetupForm('),
    source.indexOf('function Summary('),
  );
  const optional = setup.indexOf('{details ? (');
  assert.ok(optional > 0);
  const net = setup.search(/\bfield\s*\(\s*'net'\s*,/);
  assert.ok(net >= 0 && net < optional);
  for (const key of ['gross', 'startedOn', 'birthDate', 'weeklyHours']) {
    const field = new RegExp("\\bfield\\s*\\(\\s*'" + key + "'\\s*,", 'g');
    const matches = [...setup.matchAll(field)];
    assert.equal(matches.length, 1, key);
    assert.ok(matches[0].index > optional, key);
  }
  assert.ok(source.includes('Dönem tahminini düzelt (isteğe bağlı)'));
});
