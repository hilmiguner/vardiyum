import { useRef, useState } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useRouter } from 'expo-router';

import {
  saveSimpleEarningsChange,
  saveSimpleEarningsChanges,
} from '../data/simple-earnings-repository';
import type { SimpleEarningsView } from '../domain/simple-earnings-view';
import { formatMvpPayMinor, minorUnitsToInput } from '../domain/money-text';
import { buildMvpPaySetup, buildMvpPayChanges, mvpLeaveDays } from '../domain/simple-mvp-pay';
import { estimateSimpleEarningsPeriod } from '../domain/simple-earnings';
import { simplePolicyOn } from '../domain/simple-pay-policy';
import { payPeriodForDate } from '../domain/pay-period';
import {
  adjacentSimplePeriod,
  buildSimpleEntryChange,
  fullDayEntryDuration,
  previewSimpleEntryImpact,
  previewAnnualLeaveImpact,
  simpleEntryDraft,
  simplePeriodEntries,
  type SimpleEntryDraft,
  type SimpleEntryRow,
} from '../domain/simple-entry-view';
import type { SimpleEarningsChange } from '../domain/simple-earnings-store';
import type { ShiftTemplate } from '../domain/shift-engine';
import { simplePayRateOn } from '../domain/simple-pay-profile';
import { usePalette } from '../theme/colors';
import { Action, Heading, Muted, Panel } from './ui';
import { NativeDateField } from './native-date-field';
import { useSimpleEarningsView } from './use-simple-earnings-view';

function useCopy(): { locale: 'tr' | 'en'; l: (tr: string, en: string) => string } {
  const { i18n } = useTranslation();
  const locale = i18n.language.startsWith('tr') ? 'tr' : 'en';
  const l = (tr: string, en: string) => (locale === 'tr' ? tr : en);
  return { locale, l };
}

function Field({
  label,
  value,
  onChange,
  numeric = false,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  numeric?: boolean;
  maxLength?: number;
}) {
  const c = usePalette();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: c.text, fontSize: 16 }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        keyboardType={numeric ? 'decimal-pad' : 'default'}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={maxLength ?? (numeric ? 14 : 10)}
        style={{
          color: c.text,
          borderColor: c.border,
          borderWidth: 1,
          borderRadius: 12,
          padding: 14,
          fontSize: 18,
          minHeight: 48,
        }}
      />
    </View>
  );
}

function CancelAction({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
}) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 48,
        padding: 12,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 14,
        borderWidth: 1,
        borderColor: c.border,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text style={{ color: c.text, fontSize: 16, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

function Option({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        borderColor: selected ? c.accent : c.border,
        borderWidth: 2,
        borderRadius: 12,
        padding: 14,
        minHeight: 48,
      }}
    >
      <Text style={{ color: c.text, fontSize: 16, fontWeight: selected ? '700' : '400' }}>
        {selected ? '● ' : '○ '}
        {label}
      </Text>
    </Pressable>
  );
}

function SetupForm({
  date,
  startDay,
  onSaved,
}: {
  date: string;
  startDay: number;
  onSaved: () => void;
}) {
  const { l } = useCopy();
  const [net, setNet] = useState('');
  const [days, setDays] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const save = () => {
    if (lock.current) return;
    try {
      const setup = buildMvpPaySetup(net, days, date, startDay);
      lock.current = true;
      setBusy(true);
      void saveSimpleEarningsChange(0, { kind: 'setup', setup })
        .then(onSaved)
        .catch(() => Alert.alert(l('Kayıt başarısız.', 'Could not save.')))
        .finally(() => {
          lock.current = false;
          setBusy(false);
        });
    } catch {
      Alert.alert(
        l('Maaş ve izin bilgilerini kontrol et.', 'Check your pay and leave balance.'),
      );
    }
  };
  return (
    <Panel>
      <Heading>{l('Maaş ve izin ayarları', 'Pay and leave settings')}</Heading>
      <Field
        label={l('Aylık net maaş (TL)', 'Monthly net pay (TRY)')}
        value={net}
        onChange={setNet}
        numeric
      />
      <Field
        label={l(
          'Kalan yıllık izin (gün, isteğe bağlı)',
          'Remaining annual leave (days, optional)',
        )}
        value={days}
        onChange={setDays}
        numeric
      />
      <Muted>
        {l(
          'İzin bakiyeni dilediğin zaman güncelleyebilirsin.',
          'You can update your leave balance anytime.',
        )}
      </Muted>
      <Action label={l('Kaydet', 'Save')} onPress={save} disabled={busy} />
    </Panel>
  );
}

function Summary({
  view,
  compact = false,
  showLeave = false,
}: {
  view: Extract<SimpleEarningsView, { status: 'ready' }>;
  compact?: boolean;
  showLeave?: boolean;
}) {
  const { l, locale } = useCopy();
  const c = usePalette();
  const { earnings } = view.report;
  const days = mvpLeaveDays(view.stored, view.report.asOf);
  const minutes = simplePeriodEntries(view.stored, view.period).reduce(
    (sum, row) => sum + (row.type === 'overtime' ? row.entry.minutes : 0),
    0,
  );
  const money = (amount: number) => formatMvpPayMinor(amount, locale);
  const line = (label: string, value: string, color = '#FFFFFF') => (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
      <Text style={{ color: '#DCECE6', flex: 1, fontSize: 15 }}>{label}</Text>
      <Text style={{ color, fontSize: 16, fontWeight: '600' }}>{value}</Text>
    </View>
  );
  return (
    <>
      <View style={{ backgroundColor: '#173F35', borderRadius: 20, padding: 18, gap: 12 }}>
        <Text style={{ color: '#BBDDD0', fontSize: 15 }}>
          {l('Tahmini net kazanç', 'Estimated net earnings')}
        </Text>
        <Text style={{ color: '#FFFFFF', fontSize: 32, fontWeight: '800' }}>
          {earnings.status === 'estimated' ? money(earnings.total.netMinorUnits) : '—'}
        </Text>
        {!compact && earnings.status === 'estimated' ? (
          <>
            <View style={{ height: 1, backgroundColor: '#42665B' }} />
            {line(l('Maaş', 'Pay'), money(earnings.base.netMinorUnits))}
            {line(
              l('Mesai', 'Overtime'),
              '+' + money(earnings.extra.netMinorUnits + earnings.holiday.netMinorUnits),
              '#86E4AE',
            )}
            {line(
              l('Ücretsiz izin', 'Unpaid leave'),
              '−' + money(earnings.unpaidDeduction.netMinorUnits),
              '#FFB3B3',
            )}
          </>
        ) : null}
        <Text style={{ color: '#DCECE6', fontSize: 13 }}>
          {earnings.status === 'estimated'
            ? l('Yaklaşık tutar; resmi bordro değildir.', 'Approximate amount; not a payslip.')
            : l('Tahmin için yeterli bilgi yok.', 'Not enough information for an estimate.')}
        </Text>
      </View>
      {!compact || showLeave ? (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View
            style={{
              flex: 1,
              padding: 14,
              borderRadius: 16,
              backgroundColor: c.card,
              borderWidth: 1,
              borderColor: c.border,
              gap: 5,
            }}
          >
            <Muted>{l('Kalan yıllık izin', 'Remaining annual leave')}</Muted>
            <Text style={{ color: c.text, fontSize: 23, fontWeight: '800' }}>
              {days === null ? '—' : days + l(' gün', ' days')}
            </Text>
          </View>
          <View
            style={{
              flex: 1,
              padding: 14,
              borderRadius: 16,
              backgroundColor: c.card,
              borderWidth: 1,
              borderColor: c.border,
              gap: 5,
            }}
          >
            <Muted>{l('Toplam mesai', 'Total overtime')}</Muted>
            <Text style={{ color: c.text, fontSize: 23, fontWeight: '800' }}>
              {Math.floor(minutes / 60) +
                l(' sa', ' h') +
                (minutes % 60 ? ' ' + (minutes % 60) + l(' dk', ' min') : '')}
            </Text>
          </View>
        </View>
      ) : null}
    </>
  );
}

function PaySettings({
  view,
  date,
  busy,
  onSave,
  onCancel,
  onError,
}: {
  view: Extract<SimpleEarningsView, { status: 'ready' }>;
  date: string;
  busy: boolean;
  onSave: (changes: SimpleEarningsChange[]) => void;
  onCancel: () => void;
  onError: (error: unknown) => void;
}) {
  const { l, locale } = useCopy();
  const c = usePalette();
  const rates = view.stored.inputs.profile.rates;
  const last = rates[rates.length - 1];
  const [net, setNet] = useState(
    last.unit === 'monthly' ? minorUnitsToInput(last.netMinorUnits) : '',
  );
  const [days, setDays] = useState(() => {
    const value = mvpLeaveDays(view.stored, date);
    return value === null ? '' : String(value);
  });
  const [effectiveFrom, setEffectiveFrom] = useState(date);
  const [history, setHistory] = useState(false);
  const changed =
    net.trim() !== '' &&
    (last.unit !== 'monthly' || net !== minorUnitsToInput(last.netMinorUnits));
  return (
    <Panel>
      <Heading>{l('Maaş ve izin ayarları', 'Pay and leave settings')}</Heading>
      {last.unit !== 'monthly' ? (
        <Muted>
          {l(
            'Eski ücret kayıtların korunur. Yeni aylık maaş girebilirsin.',
            'Your old rates are kept. You may enter a new monthly salary.',
          )}
        </Muted>
      ) : null}
      <Field
        label={l('Aylık net maaş (TL)', 'Monthly net pay (TRY)')}
        value={net}
        onChange={setNet}
        numeric
      />
      {changed ? (
        <NativeDateField
          label={l('Maaş başlangıç tarihi', 'Pay effective date')}
          value={effectiveFrom}
          onChange={setEffectiveFrom}
          minimum={last.effectiveFrom}
          maximum={date}
        />
      ) : null}
      <Field
        label={l('Kalan yıllık izin (gün)', 'Remaining annual leave (days)')}
        value={days}
        onChange={setDays}
        numeric
      />
      <Muted>
        {l(
          'İzin bakiyeni dilediğin zaman güncelleyebilirsin.',
          'You can update your leave balance anytime.',
        )}
      </Muted>
      <Action
        label={l('Kaydet', 'Save')}
        disabled={busy}
        onPress={() => {
          try {
            onSave(buildMvpPayChanges(view.stored, net, days, effectiveFrom, date));
          } catch (error) {
            onError(error);
          }
        }}
      />
      <CancelAction label={l('Vazgeç', 'Cancel')} disabled={busy} onPress={onCancel} />
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: history }}
        onPress={() => setHistory(!history)}
        style={{ paddingVertical: 12, borderTopWidth: 1, borderColor: c.border }}
      >
        <Text style={{ color: c.text, fontWeight: '700', fontSize: 16 }}>
          {l('Maaş geçmişi', 'Pay history')} {history ? '⌃' : '›'}
        </Text>
      </Pressable>
      {history
        ? [...rates].reverse().map((rate) => (
            <View
              key={rate.effectiveFrom}
              style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}
            >
              <Muted>{rate.effectiveFrom}</Muted>
              <Text style={{ color: c.text, fontWeight: '600', flexShrink: 1 }}>
                {formatMvpPayMinor(rate.netMinorUnits, locale)}
                {rate.unit === 'daily'
                  ? l('/gün', '/day')
                  : rate.unit === 'hourly'
                    ? l('/saat', '/hour')
                    : ''}
              </Text>
            </View>
          ))
        : null}
    </Panel>
  );
}

function ReadyEarnings({
  view,
  date,
  refresh,
  onPeriod,
  selectedDate,
  selectedTemplate,
}: {
  view: Extract<SimpleEarningsView, { status: 'ready' }>;
  date: string;
  refresh: () => void;
  onPeriod: (key: string | undefined) => void;
  selectedDate?: string;
  selectedTemplate?: ShiftTemplate | null;
}) {
  const { l, locale } = useCopy();
  const c = usePalette();
  const [editor, setEditor] = useState<{ draft: SimpleEntryDraft; id?: string } | null>(null);
  const [settings, setSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const { stored, period } = view;
  const periodRows = simplePeriodEntries(stored, period);
  const rows = selectedDate
    ? periodRows.filter((row) => row.entry.date === selectedDate)
    : periodRows;
  const current = payPeriodForDate(date, period.startDay);
  const firstDay = stored.inputs.profile.employment.startedOn;
  const previous = adjacentSimplePeriod(period, date, firstDay, -1);
  const next = adjacentSimplePeriod(period, date, firstDay, 1);
  const lastDay = date < period.endDateInclusive ? date : period.endDateInclusive;
  const entryDay = selectedDate ?? lastDay;
  const canAdd = entryDay >= firstDay && entryDay >= period.startDate && entryDay <= lastDay;
  const duration = (minutes: number) =>
    String(Math.floor(minutes / 60)) +
    l(' sa ', ' h ') +
    String(minutes % 60) +
    l(' dk', ' min');
  const leaveName = (kind: 'annual' | 'paid_other' | 'unpaid') =>
    kind === 'annual'
      ? l('Yıllık izin', 'Annual leave')
      : kind === 'paid_other'
        ? l('Diğer ücretli izin', 'Other paid leave')
        : l('Ücretsiz izin', 'Unpaid leave');
  const overtimeName = (kind: 'extra' | 'holiday') =>
    kind === 'extra' ? l('Normal mesai', 'Overtime') : l('Tatil mesaisi', 'Holiday overtime');
  const rowLabel = (row: SimpleEntryRow) =>
    row.type === 'overtime'
      ? overtimeName(row.entry.kind) + ' · ' + duration(row.entry.minutes)
      : leaveName(row.entry.kind) +
        (row.entry.unpaidMinutes === null
          ? l(' · 1 gün', ' · 1 day')
          : ' · ' + duration(row.entry.unpaidMinutes));

  const showError = (reason: unknown) => {
    const code = reason instanceof Error ? reason.message : '';
    const messages: Record<string, string> = {
      SIMPLE_JOURNAL_LIMIT: l(
        'Kazanç kayıt sınırına ulaşıldı. Kayıtlar korunuyor. Şifreli yedek al ve uygulama güncellemesini kontrol et.',
        'Earnings history limit reached. Records are preserved. Export an encrypted backup and check for an app update.',
      ),
      SIMPLE_JOURNAL_BACKUP_LIMIT: l(
        'Kazanç geçmişi için ayrılan yedekleme kapasitesi doldu. Yeni kayıt eklenmedi. Şifreli yedek al ve uygulama güncellemesini kontrol et.',
        'Earnings backup capacity reached. No new entry was saved. Export an encrypted backup and check for an app update.',
      ),
      INVALID_NET_RATE: l('Geçerli bir net maaş gir.', 'Enter a valid net salary.'),
      INVALID_OPENING_LEAVE_BALANCE: l(
        'Kalan izin gününü kontrol et.',
        'Check the remaining leave days.',
      ),
      INVALID_RATE_DATE: l(
        'Maaş başlangıç tarihini kontrol et.',
        'Check the pay effective date.',
      ),
      INVALID_ENTRY_DURATION: l(
        'Saat 0–24, dakika 0–59 olmalı. Toplam süre 1 dakika ile 24 saat arasında olmalı.',
        'Use 0–24 hours and 0–59 minutes; total must be 1 minute to 24 hours.',
      ),
      ENTRY_DATE_OUTSIDE_PERIOD: l(
        'Tarih seçili kayıt döneminde ve bugünden ileri olmamalı.',
        'Choose a date in the tracked period and not in the future.',
      ),
      SIMPLE_LEAVE_OVERTIME_CONFLICT: l(
        'Aynı güne izin ve mesai eklenemez. Önce mevcut kaydı düzenle veya sil.',
        'Leave and overtime cannot share a day. Edit or remove the existing entry first.',
      ),
      DUPLICATE_LEAVE: l(
        'Bu tarihte zaten izin kaydı var.',
        'A leave entry already exists on this date.',
      ),
      OVERTIME_DAILY_LIMIT: l(
        'Bir gündeki toplam mesai 24 saati aşamaz.',
        'Daily overtime cannot exceed 24 hours.',
      ),
      STALE_SIMPLE_REVISION: l(
        'Kayıtlar değişti. Güncel bilgiler yükleniyor; tekrar dene.',
        'Records changed. Reloading the latest data; try again.',
      ),
      ENTRY_NOT_IN_PERIOD: l(
        'Kayıt bu döneme ait değil.',
        'This entry does not belong to this period.',
      ),
    };
    Alert.alert(
      l('İşlem yapılamadı', 'Could not complete action'),
      messages[code] ??
        l('Bilgileri kontrol et veya yeniden dene.', 'Check your details or retry.'),
    );
    if (code === 'STALE_SIMPLE_REVISION') refresh();
  };
  const commit = (change: SimpleEarningsChange) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    void saveSimpleEarningsChange(stored.revision, change)
      .then(() => {
        setEditor(null);
        setSettings(false);
        refresh();
      })
      .catch(showError)
      .finally(() => {
        lock.current = false;
        setBusy(false);
      });
  };
  const saveSettings = (changes: SimpleEarningsChange[]) => {
    if (lock.current) return;
    if (!changes.length) {
      setSettings(false);
      return;
    }
    lock.current = true;
    setBusy(true);
    void saveSimpleEarningsChanges(stored.revision, changes)
      .then(() => {
        setSettings(false);
        refresh();
      })
      .catch(showError)
      .finally(() => {
        lock.current = false;
        setBusy(false);
      });
  };
  const save = () => {
    if (!editor || lock.current) return;
    try {
      const change = buildSimpleEntryChange(stored, period, date, editor.draft, editor.id);
      commit(change);
    } catch (reason) {
      showError(reason);
    }
  };
  const remove = (row: SimpleEntryRow) => {
    Alert.alert(
      l('Kayıt silinsin mi?', 'Delete entry?'),
      row.entry.date + ' · ' + rowLabel(row),
      [
        { text: l('Vazgeç', 'Cancel'), style: 'cancel' },
        {
          text: l('Sil', 'Delete'),
          style: 'destructive',
          onPress: () =>
            commit(
              row.type === 'overtime'
                ? { kind: 'remove_overtime', id: row.entry.id }
                : { kind: 'remove_leave', id: row.entry.id },
            ),
        },
      ],
    );
  };
  const add = (type: 'overtime' | 'leave') => {
    const common = { date: entryDay, hours: '', minutes: '' };
    setEditor({
      draft:
        type === 'overtime'
          ? { ...common, type, kind: 'extra' }
          : { ...common, type, kind: 'annual' },
    });
  };
  const changeField = (field: 'date' | 'hours' | 'minutes', value: string) =>
    setEditor((old) => (old ? { ...old, draft: { ...old.draft, [field]: value } } : null));
  const draft = editor?.draft;
  const datedPolicy = draft
    ? simplePolicyOn(stored.inputs.policyHistory ?? [], draft.date)
    : undefined;
  const holidayPolicy = datedPolicy ? datedPolicy.holidayPolicy : stored.inputs.holidayPolicy;
  const dayRate = selectedDate ? simplePayRateOn(stored.inputs.profile, selectedDate) : null;
  const planMinutes = selectedDate ? view.plannedHours?.dailyMinutes[selectedDate] : undefined;
  const plannedFullDay =
    planMinutes !== undefined
      ? planMinutes > 0
        ? { hours: String(Math.floor(planMinutes / 60)), minutes: String(planMinutes % 60) }
        : null
      : !view.planObservedOn && period.periodKey === current && selectedTemplate
        ? fullDayEntryDuration(selectedTemplate)
        : null;
  const dailyMinutes = dayRate?.unit === 'daily' ? dayRate.paidDailyMinutes : undefined;
  const fullDay =
    plannedFullDay ??
    (!view.planObservedOn &&
    period.periodKey === current &&
    (planMinutes === 0 || (planMinutes === undefined && selectedTemplate?.isRestDay)) &&
    draft?.type === 'overtime' &&
    dailyMinutes
      ? { hours: String(Math.floor(dailyMinutes / 60)), minutes: String(dailyMinutes % 60) }
      : null);
  let impact: ReturnType<typeof previewSimpleEntryImpact> = null;
  let leaveImpact: ReturnType<typeof previewAnnualLeaveImpact> = null;
  if (draft) {
    try {
      impact = previewSimpleEntryImpact(
        stored,
        period,
        date,
        draft,
        editor?.id,
        view.plannedHours,
      );
    } catch {
      // Incomplete or invalid input must never display a guessed amount.
    }
  }
  if (draft?.type === 'leave') {
    try {
      leaveImpact = previewAnnualLeaveImpact(stored, period, date, draft, editor?.id);
    } catch {
      // An invalid draft has no leave balance preview.
    }
  }
  const money = (minor: number) => formatMvpPayMinor(minor, locale);
  if (settings) {
    return (
      <PaySettings
        view={view}
        date={date}
        busy={busy}
        onSave={saveSettings}
        onCancel={() => setSettings(false)}
        onError={showError}
      />
    );
  }
  return (
    <>
      {!editor &&
        (!selectedDate ? (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={l('Önceki dönem', 'Previous period')}
                disabled={!previous || busy}
                onPress={() => {
                  if (previous) onPeriod(previous);
                }}
                style={{ padding: 12, opacity: previous ? 1 : 0.4 }}
              >
                <Text style={{ color: c.text, fontSize: 25 }}>‹</Text>
              </Pressable>
              <View style={{ flex: 1, alignItems: 'center' }}>
                <Heading>
                  {period.startDay === 1
                    ? new Intl.DateTimeFormat(locale, {
                        month: 'long',
                        year: 'numeric',
                        timeZone: 'UTC',
                      }).format(new Date(period.startDate + 'T12:00:00Z'))
                    : period.startDate + ' – ' + period.endDateInclusive}
                </Heading>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={l('Sonraki dönem', 'Next period')}
                disabled={!next || busy}
                onPress={() => {
                  if (next) onPeriod(next === current ? undefined : next);
                }}
                style={{ padding: 12, opacity: next ? 1 : 0.4 }}
              >
                <Text style={{ color: c.text, fontSize: 25 }}>›</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={l('Maaş ve izin ayarları', 'Pay and leave settings')}
                disabled={busy}
                onPress={() => setSettings(true)}
                style={{
                  minHeight: 44,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  justifyContent: 'center',
                  borderWidth: 1,
                  borderColor: c.border,
                  borderRadius: 10,
                  opacity: busy ? 0.45 : 1,
                }}
              >
                <Text style={{ color: c.accent, fontSize: 14, fontWeight: '700' }}>
                  {l('Maaş', 'Pay')}
                </Text>
              </Pressable>
            </View>
            <Summary view={view} />
          </>
        ) : (
          <Summary view={view} compact showLeave />
        ))}
      {!editor ? (
        <Action
          label={l('+ Mesai / izin ekle', '+ Add overtime / leave')}
          disabled={!canAdd || busy}
          onPress={() => add('overtime')}
        />
      ) : null}
      {editor && draft ? (
        <Panel>
          <>
            <Heading>
              {editor.id
                ? l('Kaydı düzenle', 'Edit entry')
                : l('Mesai / izin ekle', 'Add overtime / leave')}
            </Heading>
            {selectedDate ? (
              <Muted>{selectedDate}</Muted>
            ) : (
              <NativeDateField
                label={l('Tarih', 'Date')}
                value={draft.date}
                onChange={(value) => changeField('date', value)}
                minimum={firstDay > period.startDate ? firstDay : period.startDate}
                maximum={lastDay}
              />
            )}
            <Muted>{l('Kayıt türü', 'Entry type')}</Muted>
            {(
              [
                {
                  type: 'overtime',
                  kind: 'extra',
                  label: l('Normal mesai (1,5×)', 'Overtime (1.5×)'),
                },
                {
                  type: 'overtime',
                  kind: 'holiday',
                  label:
                    overtimeName('holiday') +
                    (holidayPolicy === 'double_additional' ? ' (2×)' : ''),
                },
                { type: 'leave', kind: 'annual', label: leaveName('annual') },
                { type: 'leave', kind: 'unpaid', label: leaveName('unpaid') },
                ...(editor.id && draft.type === 'leave' && draft.kind === 'paid_other'
                  ? [{ type: 'leave', kind: 'paid_other', label: leaveName('paid_other') }]
                  : []),
              ] as const
            )
              .filter((option) => !editor.id || option.type === draft.type)
              .map((option) => (
                <Option
                  key={option.kind}
                  label={option.label}
                  selected={draft.kind === option.kind}
                  onPress={() => {
                    const common = {
                      date: draft.date,
                      hours: draft.hours,
                      minutes: draft.minutes,
                    };
                    const nextDraft: SimpleEntryDraft =
                      option.type === 'overtime'
                        ? {
                            ...common,
                            type: 'overtime',
                            kind: option.kind as 'extra' | 'holiday',
                          }
                        : {
                            ...common,
                            type: 'leave',
                            kind: option.kind as 'annual' | 'unpaid' | 'paid_other',
                          };
                    setEditor({ ...editor, draft: nextDraft });
                  }}
                />
              ))}
            {draft.type === 'leave' && draft.kind === 'annual' ? (
              <Muted>{l('1 gün yıllık izin', '1 day annual leave')}</Muted>
            ) : null}
            {draft.type === 'overtime' || draft.kind === 'unpaid' ? (
              <>
                {draft.kind === 'unpaid' ? (
                  <Muted>{l('Kesilecek çalışma süresi.', 'Working time to deduct.')}</Muted>
                ) : null}
                {fullDay ? (
                  <Action
                    label={l('Tam gün', 'Full day')}
                    disabled={busy}
                    onPress={() => setEditor({ ...editor, draft: { ...draft, ...fullDay } })}
                  />
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                  <View style={{ flex: 1, minWidth: 100 }}>
                    <Field
                      label={l('Saat', 'Hours')}
                      numeric
                      value={draft.hours}
                      onChange={(value) => changeField('hours', value)}
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 100 }}>
                    <Field
                      label={l('Dakika', 'Minutes')}
                      numeric
                      value={draft.minutes}
                      onChange={(value) => changeField('minutes', value)}
                    />
                  </View>
                </View>
              </>
            ) : null}
            {impact ? (
              <View style={{ gap: 4 }}>
                <Muted>{l('Maaşa etkisi', 'Pay impact')}</Muted>
                <Text style={{ color: c.text, fontSize: 20, fontWeight: '700' }}>
                  {impact.netDeltaMinorUnits >= 0 ? '+' : '−'}
                  {money(Math.abs(impact.netDeltaMinorUnits))}
                </Text>
                <Muted>
                  {l('Yeni tahmini net maaş', 'New estimated net pay')}:{' '}
                  {money(impact.netTotalMinorUnits)}
                </Muted>
              </View>
            ) : null}
            {leaveImpact ? (
              <View style={{ gap: 4 }}>
                <Muted>{l('Kayıttan sonra kalan izin', 'Leave remaining after saving')}</Muted>
                <Text style={{ color: c.text, fontSize: 20, fontWeight: '700' }}>
                  {leaveImpact.days + l(' gün', ' days')}
                </Text>
                {leaveImpact.basis === 'recorded' ? (
                  <Muted>
                    {l('Yeni hak edişler dahil değil.', 'New accruals not included.')}
                  </Muted>
                ) : null}
              </View>
            ) : null}
            <Action label={l('Kaydet', 'Save')} disabled={busy} onPress={save} />
            <CancelAction
              label={l('Vazgeç', 'Cancel')}
              disabled={busy}
              onPress={() => setEditor(null)}
            />
          </>
        </Panel>
      ) : null}
      {!editor ? (
        <Panel>
          <Heading>
            {selectedDate
              ? l('Günün kayıtları', 'Day entries')
              : l('Bu dönemin kayıtları', 'Period entries')}
          </Heading>
          {rows.length === 0 ? (
            <Muted>
              {l('Henüz mesai veya izin kaydı yok.', 'No overtime or leave entries yet.')}
            </Muted>
          ) : null}
          {rows.map((row) => {
            let delta: number | null = null;
            try {
              const without = estimateSimpleEarningsPeriod(
                {
                  ...stored.inputs,
                  overtime:
                    row.type === 'overtime'
                      ? stored.inputs.overtime.filter((entry) => entry.id !== row.entry.id)
                      : stored.inputs.overtime,
                  leave:
                    row.type === 'leave'
                      ? stored.inputs.leave.filter((entry) => entry.id !== row.entry.id)
                      : stored.inputs.leave,
                },
                period.periodKey,
                period.startDay,
                view.plannedHours,
              );
              const total = view.report.earnings;
              delta =
                total.status === 'estimated' && without.status === 'estimated'
                  ? total.total.netMinorUnits - without.total.netMinorUnits
                  : null;
            } catch {
              // A row without a valid comparable estimate has no amount.
            }
            const value =
              row.type === 'leave' && row.entry.kind === 'annual'
                ? l('−1 gün', '−1 day')
                : delta === null
                  ? '—'
                  : (delta < 0 ? '−' : '+') + money(Math.abs(delta));
            return (
              <View
                key={row.type + ':' + row.entry.id}
                style={{
                  gap: 6,
                  paddingVertical: 8,
                  borderBottomWidth: 1,
                  borderColor: c.border,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={{ backgroundColor: c.cardAlt, padding: 8, borderRadius: 8 }}>
                    <Text style={{ color: c.text, fontSize: 12 }}>
                      {new Intl.DateTimeFormat(locale, {
                        day: 'numeric',
                        month: 'short',
                        timeZone: 'UTC',
                      }).format(new Date(row.entry.date + 'T12:00:00Z'))}
                    </Text>
                  </View>
                  <Text style={{ color: c.text, fontSize: 15, flex: 1 }}>{rowLabel(row)}</Text>
                  <Text
                    style={{
                      color: delta !== null && delta < 0 ? c.danger : c.text,
                      fontWeight: '700',
                    }}
                  >
                    {value}
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 16 }}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy || row.entry.date > date}
                    onPress={() =>
                      setEditor({ draft: simpleEntryDraft(row), id: row.entry.id })
                    }
                    style={{ padding: 10 }}
                  >
                    <Text style={{ color: c.accent }}>{l('Düzenle', 'Edit')}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => remove(row)}
                    style={{ padding: 10 }}
                  >
                    <Text style={{ color: c.danger }}>{l('Sil', 'Delete')}</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </Panel>
      ) : null}
    </>
  );
}

export function SimpleEarningsContent({ date }: { date: string }) {
  const { l } = useCopy();
  const [periodKey, setPeriodKey] = useState<string | undefined>();
  const { state, refresh } = useSimpleEarningsView(date, periodKey);
  return (
    <>
      {state.status === 'loading' ? (
        <Panel>
          <Muted>{l('Yükleniyor…', 'Loading…')}</Muted>
        </Panel>
      ) : state.status === 'error' ? (
        <Panel>
          <Muted>
            {l(
              'Kazanç bilgileri okunamadı. Yanlış tutar gösterilmiyor.',
              'Could not read earnings. No unverified amount is displayed.',
            )}
          </Muted>
          <Action label={l('Yeniden dene', 'Retry')} onPress={refresh} />
        </Panel>
      ) : state.view.status === 'unconfigured' ? (
        <>
          <SetupForm date={date} startDay={state.view.startDay} onSaved={refresh} />
        </>
      ) : (
        <ReadyEarnings
          key={
            state.view.period.periodKey +
            ':' +
            state.view.period.startDay +
            ':' +
            state.view.stored.revision
          }
          view={state.view}
          date={date}
          refresh={refresh}
          onPeriod={setPeriodKey}
        />
      )}
    </>
  );
}

export function SimpleTodayEarningsPanel({ date }: { date: string }) {
  const { l } = useCopy();
  const router = useRouter();
  const { state, refresh } = useSimpleEarningsView(date);
  return (
    <>
      {state.status === 'loaded' && state.view.status === 'ready' ? (
        <Summary view={state.view} compact />
      ) : (
        <Panel>
          <Heading>{l('Tahmini net kazanç', 'Estimated net earnings')}</Heading>
          <Muted>
            {state.status === 'loading'
              ? l('Yükleniyor…', 'Loading…')
              : state.status === 'error'
                ? l('Kazanç bilgileri okunamadı.', 'Could not read earnings.')
                : l(
                    'Kazanç ekranından ücret bilgilerini tanımla.',
                    'Set up your pay on the Earnings tab.',
                  )}
          </Muted>
          {state.status === 'error' ? (
            <Action label={l('Yeniden dene', 'Retry')} onPress={refresh} />
          ) : null}
        </Panel>
      )}
      <Action
        label={l('Kazanç ekranını aç', 'Open Earnings')}
        onPress={() => router.push('/earnings')}
      />
    </>
  );
}

/** Calendar uses the same journal, validation, revision guard and estimator. */
export function SimpleCalendarEarningsPanel({
  today,
  selectedDate,
  template,
}: {
  today: string;
  selectedDate: string;
  template: ShiftTemplate | null;
}) {
  const { l } = useCopy();
  const router = useRouter();
  const { state, refresh } = useSimpleEarningsView(today, undefined, selectedDate);
  if (state.status === 'loading') return <Muted>{l('Yükleniyor…', 'Loading…')}</Muted>;
  if (state.status === 'error')
    return (
      <Panel>
        <Muted>{l('Kazanç bilgileri okunamadı.', 'Could not read earnings.')}</Muted>
        <Action label={l('Yeniden dene', 'Retry')} onPress={refresh} />
      </Panel>
    );
  if (state.view.status === 'unconfigured')
    return (
      <Panel>
        <Heading>{l('Mesai ve izin', 'Overtime and leave')}</Heading>
        <Action
          label={l('Ücret bilgilerini tanımla', 'Set up your pay')}
          onPress={() => router.push('/earnings')}
        />
      </Panel>
    );
  return (
    <ReadyEarnings
      key={selectedDate + ':' + state.view.period.startDay + ':' + state.view.stored.revision}
      view={state.view}
      date={today}
      refresh={refresh}
      onPeriod={() => undefined}
      selectedDate={selectedDate}
      selectedTemplate={template}
    />
  );
}
