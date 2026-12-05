import { useRef, useState } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useRouter } from 'expo-router';

import { saveSimpleEarningsChange } from '../data/simple-earnings-repository';
import {
  buildSimpleSetup,
  type SimpleSetupDraft,
  type SimpleEarningsView,
} from '../domain/simple-earnings-view';
import { formatMoneyMinor, minorUnitsToInput, parseMoneyMinor } from '../domain/money-text';
import {
  buildRateChange,
  buildPolicyChange,
  buildPeriodBaseChange,
  rateDraft,
  durationInput,
  type SimpleRateDraft,
} from '../domain/simple-pay-settings-view';
import { simplePeriodBaseSource } from '../domain/simple-period-base';
import type { SimplePolicyRevision } from '../domain/simple-pay-policy';
import {
  buildEmploymentCorrection,
  buildRateCorrection,
  employmentCorrectionDraft,
  type EmploymentCorrectionDraft,
} from '../domain/simple-correction-view';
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
import { displayedAnnualLeaveBalance } from '../domain/simple-leave';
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
  const c = usePalette();
  const [draft, setDraft] = useState<SimpleSetupDraft>(() => ({
    birthDate: '',
    startedOn: '',
    leaveBalanceAsOf: date,
    remainingDays: '',
    annualOverride: '',
    effectiveFrom: '',
    unit: 'monthly',
    agreement: 'fixed_net',
    net: '',
    gross: '',
    weeklyHours: '',
    paidMonthlyHours: '',
    dailyHours: '',
    holidayPolicy: 'double_additional',
    deductionPolicy: 'confirmed_paid_minutes',
    serviceConfirmed: false,
    benefits: '',
    compensationDays: '',
  }));
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  function set<K extends keyof SimpleSetupDraft>(key: K, value: SimpleSetupDraft[K]) {
    setDraft((old) => ({ ...old, [key]: value }));
  }
  type TextKey = {
    [K in keyof SimpleSetupDraft]-?: SimpleSetupDraft[K] extends string ? K : never;
  }[keyof SimpleSetupDraft];
  const field = (key: TextKey, label: string, numeric = false) =>
    key === 'birthDate' || key === 'startedOn' || key === 'effectiveFrom' ? (
      <NativeDateField
        label={label}
        value={draft[key]}
        onChange={(value) => set(key, value)}
        maximum={date}
        initialDate={key === 'birthDate' ? '1990-01-01' : date}
      />
    ) : (
      <Field
        label={label}
        value={draft[key]}
        onChange={(value) => set(key, value)}
        numeric={numeric}
      />
    );
  const save = () => {
    if (lock.current) return;
    try {
      const setup = buildSimpleSetup(
        { ...draft, leaveBalanceAsOf: date },
        date,
        true,
        startDay,
      );
      lock.current = true;
      setBusy(true);
      void saveSimpleEarningsChange(0, { kind: 'setup', setup })
        .then(onSaved)
        .catch(() =>
          Alert.alert(l('Kayıt başarısız. Yeniden dene.', 'Could not save. Try again.')),
        )
        .finally(() => {
          lock.current = false;
          setBusy(false);
        });
    } catch {
      Alert.alert(
        l('Bilgileri kontrol et', 'Check your details'),
        l(
          'Tarihleri, ücretleri ve çalışma saatlerini kontrol et. Net ücret brüt ücreti aşmamalı.',
          'Check dates, pay and work hours. Net pay must not exceed gross pay.',
        ),
      );
    }
  };
  return (
    <Panel>
      <Heading>{l('Ücret bilgilerini tanımla', 'Set up your pay')}</Heading>
      <Muted>
        {l(
          'Net ücretini gir, tahmini kazancını takip et.',
          'Enter your net pay to track estimated earnings.',
        )}
      </Muted>
      <Heading>{l('Ücret türü', 'Pay frequency')}</Heading>
      <Option
        label={l('Aylık ücret', 'Monthly pay')}
        selected={draft.unit === 'monthly'}
        onPress={() => set('unit', 'monthly')}
      />
      <Option
        label={l('Saatlik ücret', 'Hourly pay')}
        selected={draft.unit === 'hourly'}
        onPress={() => set('unit', 'hourly')}
      />
      <Option
        label={l('Günlük ücret', 'Daily pay')}
        selected={draft.unit === 'daily'}
        onPress={() => set('unit', 'daily')}
      />
      {field(
        'net',
        draft.unit === 'hourly'
          ? l('Saatlik net ücret (TL)', 'Net hourly pay (TRY)')
          : draft.unit === 'daily'
            ? l('Günlük net ücret (TL)', 'Net daily pay (TRY)')
            : l('Aylık net maaş (TL)', 'Net monthly pay (TRY)'),
        true,
      )}
      {field(
        'remainingDays',
        l('Kalan yıllık izin (gün, isteğe bağlı)', 'Remaining annual leave (days, optional)'),
        true,
      )}
      <Action
        label={
          details
            ? l('Ek bilgileri kapat', 'Hide details')
            : l('Ek bilgiler (isteğe bağlı)', 'Optional details')
        }
        onPress={() => setDetails((old) => !old)}
      />
      {details ? (
        <>
          <View style={{ height: 1, backgroundColor: c.border, marginVertical: 8 }} />
          <Heading>{l('Maaş anlaşması', 'Pay agreement')}</Heading>
          <Option
            label={l('Net maaş sabit', 'Fixed net pay')}
            selected={draft.agreement === 'fixed_net'}
            onPress={() => set('agreement', 'fixed_net')}
          />
          <Option
            label={l('Brüt maaş sabit', 'Fixed gross pay')}
            selected={draft.agreement === 'gross_based'}
            onPress={() => set('agreement', 'gross_based')}
          />
          <Muted>
            {l(
              'Brüt maaşta ele geçen tutar kesintilerle değişebilir.',
              'Take-home pay can change with deductions on gross pay.',
            )}
          </Muted>
          {field(
            'gross',
            l('Brüt ücret (isteğe bağlı, TL)', 'Gross pay (optional, TRY)'),
            true,
          )}
          {field('startedOn', l('İşe giriş (isteğe bağlı)', 'Employment start (optional)'))}
          {field('birthDate', l('Doğum tarihi (isteğe bağlı)', 'Birth date (optional)'))}
          {field(
            'effectiveFrom',
            l('Ücret başlangıç tarihi (isteğe bağlı)', 'Rate start date (optional)'),
          )}
          <Muted>
            {l(
              'Tarih girmezsen ücret bu maaş döneminin başlangıcından takip edilir. İşe giriş tarihi olarak varsayılmaz.',
              'Without a date, pay tracking starts at the current pay period. This is not treated as your hire date.',
            )}
          </Muted>
          {field(
            'weeklyHours',
            l('Haftalık çalışma saati (isteğe bağlı)', 'Weekly work hours (optional)'),
            true,
          )}
          {draft.unit === 'daily' ? (
            <Field
              label={l('Günlük ücret saati (boş: 7,5)', 'Daily paid hours (blank: 7.5)')}
              numeric
              value={draft.dailyHours ?? ''}
              onChange={(value) => set('dailyHours', value)}
            />
          ) : null}
          {draft.unit !== 'daily' ? (
            <>
              {field(
                'paidMonthlyHours',
                l('Maaş hesabında kullanılan aylık saat', 'Monthly paid hours'),
                true,
              )}
              <Muted>
                {l(
                  'Boş bırakırsan vardiya planı, plan yoksa aylık ücrette 225 saat kullanılır.',
                  'Uses the shift plan when blank, or 225 hours for monthly pay without a plan.',
                )}
              </Muted>
            </>
          ) : null}
          <Option
            label={l(
              'İşe girişten beri izin ve kıdemimi etkileyen bir hizmet kesintim olmadı.',
              'No break in service affecting my leave or severance.',
            )}
            selected={draft.serviceConfirmed}
            onPress={() => set('serviceConfirmed', !draft.serviceConfirmed)}
          />
          {field(
            'annualOverride',
            l(
              'Yıllık izin hakkın (standarttan fazlaysa, gün)',
              'Annual leave entitlement (if above standard, days)',
            ),
            true,
          )}
          {field(
            'benefits',
            l(
              'Kıdeme dahil yemek, yol vb. (aylık brüt TL, yoksa 0)',
              'Monthly gross meal, travel, etc. included in severance (TRY, none 0)',
            ),
            true,
          )}
          {field(
            'compensationDays',
            l(
              'Kıdem hesabında yıl başına gün (boş: 30)',
              'Severance days per year (blank: 30)',
            ),
            true,
          )}
        </>
      ) : null}
      <Action
        label={l('Ücret bilgilerimi kaydet', 'Save my pay details')}
        onPress={save}
        disabled={busy}
      />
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
  const { earnings, annualLeave, severance } = view.report;
  const opening = view.stored.inputs.profile.employment;
  const unpaidServiceReview = view.stored.inputs.leave.some(
    (row) =>
      row.kind === 'unpaid' &&
      row.date <= view.report.asOf &&
      (view.stored.inputs.serviceReconciledThrough === undefined ||
        row.date > view.stored.inputs.serviceReconciledThrough),
  );
  const leaveDisplay = displayedAnnualLeaveBalance(
    opening,
    view.stored.inputs.leave,
    view.report.asOf,
    view.stored.qualifyingLeaveServiceConfirmed,
    view.stored.inputs.serviceReconciledThrough,
  );
  const knownOpeningBalance =
    opening.openingBalanceKnown !== false &&
    !opening.openingDayEntriesExcluded &&
    view.report.asOf === opening.leaveBalanceAsOf &&
    view.stored.inputs.serviceReconciledThrough === undefined &&
    annualLeave.status === 'blocked' &&
    annualLeave.reason === 'service_history';
  const rows = simplePeriodEntries(view.stored, view.period);
  const overtimeMinutes = rows.reduce(
    (total, row) => total + (row.type === 'overtime' ? row.entry.minutes : 0),
    0,
  );
  const overtimeDuration =
    Math.floor(overtimeMinutes / 60) +
    l(' sa ', ' h ') +
    (overtimeMinutes % 60) +
    l(' dk', ' min');
  const money = (value: number) => formatMoneyMinor(value, 'TRY', locale);
  const reasons: Record<string, string> = {
    partial_employment_period: l(
      'Kısmi dönem için teyitli temel ücret gerekli.',
      'A confirmed partial-period base is required.',
    ),
    missing_rate: l(
      'Dönemin başındaki ücret bilinmiyor. Ücret tarihini veya dönem temel ücretini kontrol et.',
      'The opening rate is unknown. Check the rate date or confirm the period base.',
    ),
    rate_transition: l(
      'Zam dönemi için teyitli temel ücret gerekli.',
      'A confirmed transition-period base is required.',
    ),
    stale_period_base: l(
      'Ücret değişti. Dönem tutarı yeniden teyit edilmeli.',
      'Rate changed. Confirm the period base again.',
    ),
    missing_paid_hours: l(
      'Ücret hesabı için çalışma süresi eksik.',
      'Working hours are missing for the pay estimate.',
    ),
    holiday_policy: l(
      'Tatil mesaisi ödeme kuralı eksik.',
      'Holiday overtime policy is missing.',
    ),
    deduction_policy: l(
      'Ücretsiz izin kesinti kuralı eksik.',
      'Unpaid leave deduction policy is missing.',
    ),
    leave_overtime_conflict: l(
      'Aynı güne izin ve mesai kaydı var.',
      'Leave and overtime conflict on the same day.',
    ),
    deduction_exceeds_base: l(
      'Kesinti temel ücreti veya ücret saatini aşıyor.',
      'Deduction exceeds base pay or paid hours.',
    ),
    amount_out_of_range: l('Tutar doğrulanamadı.', 'Amount could not be validated.'),
    service_history: l(
      'İzin ve kıdem hesabı için iş bilgilerini tamamla.',
      'Complete employment details for leave and severance.',
    ),
    before_opening_balance: l(
      'Açılış izin bakiyesi henüz geçerli değil.',
      'Opening leave balance is not yet applicable.',
    ),
    insufficient_days: l(
      'İzin kayıtları mevcut bakiyeyi aşıyor.',
      'Leave entries exceed the available balance.',
    ),
    missing_gross: l(
      'Kıdem tahmini için brüt ücret ekle.',
      'Add gross pay for a severance estimate.',
    ),
    benefits: l(
      'Kıdem için ek ücret bilgisi eksik.',
      'Severance needs additional pay details.',
    ),
    cap: l(
      'Bu tarih için kıdem tavanı tanımlı değil.',
      'No severance cap is configured for this date.',
    ),
    under_one_year: l(
      'Bir yıllık hizmet tamamlanmadı.',
      'One year of service has not been completed.',
    ),
    termination: l(
      'Girilen fesih nedeni hak kazandırmıyor.',
      'The entered termination reason is not eligible.',
    ),
  };
  const reason = (key: string) =>
    reasons[key] ?? l('Bilgileri kontrol et.', 'Review your details.');
  const line = (label: string, amount: string) => (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        gap: 8,
      }}
    >
      <Text style={{ color: c.muted, fontSize: 16 }}>{label}</Text>
      <Text style={{ color: c.text, fontSize: 16, fontWeight: '600' }}>{amount}</Text>
    </View>
  );
  return (
    <>
      <Panel>
        <Heading>{l('Tahmini net kazanç', 'Estimated net earnings')}</Heading>
        <Muted>
          {view.period.startDate} – {view.period.endDateInclusive}
        </Muted>
        {earnings.status === 'estimated' ? (
          <>
            <Text style={{ color: c.text, fontSize: 30, fontWeight: '800' }}>
              {money(earnings.total.netMinorUnits)}
            </Text>
            {!compact ? (
              <>
                {line(l('Temel ücret', 'Base pay'), money(earnings.base.netMinorUnits))}
                {line(l('Toplam mesai', 'Total overtime'), overtimeDuration)}
                {line(
                  l('Toplam mesai kazancı', 'Total overtime pay'),
                  '+' + money(earnings.extra.netMinorUnits + earnings.holiday.netMinorUnits),
                )}
                {line(l('Normal mesai', 'Overtime'), '+' + money(earnings.extra.netMinorUnits))}
                {line(
                  l('Tatil mesaisi', 'Holiday overtime'),
                  '+' + money(earnings.holiday.netMinorUnits),
                )}
                {line(
                  l('Ücretsiz izin kesintisi', 'Unpaid leave deduction'),
                  '−' + money(earnings.unpaidDeduction.netMinorUnits),
                )}
              </>
            ) : null}
          </>
        ) : (
          <Muted>{reason(earnings.reason)}</Muted>
        )}
        <Muted>
          {earnings.status === 'estimated' &&
          earnings.basis === 'automatic_transition_not_payroll'
            ? l(
                'Ücret tarihleri ve vardiya planına göre tahmin. Aylık saat bilinmiyorsa plan veya 225 saat kullanılır.',
                'Estimated using rate dates and the shift plan. Unknown monthly hours use the plan or 225 hours.',
              )
            : earnings.status === 'estimated' &&
                earnings.basis === 'estimated_monthly_divisor_not_payroll'
              ? l(
                  'Aylık ücret için 225 saat varsayımıyla tahmin.',
                  'Estimated using 225 monthly hours.',
                )
              : earnings.status === 'estimated' &&
                  earnings.basis === 'planned_partial_employment_not_payroll'
                ? l(
                    'İşe girişten dönem sonuna kadar vardiya ve molalara göre tahmin. Ücretli dinlenme günleri dahil değildir.',
                    'Estimate from employment start to period end using shifts and breaks. Paid rest days are not included.',
                  )
                : earnings.status === 'estimated' &&
                    (earnings.basis === 'planned_schedule_not_payroll' ||
                      earnings.basis === 'planned_daily_wages_not_payroll')
                  ? l(
                      'Vardiya ve molalara göre tahmin. Ücretli dinlenme günleri dahil değildir.',
                      'Estimate from shifts and breaks. Paid rest days are not included.',
                    )
                  : earnings.status === 'estimated' &&
                      earnings.basis === 'planned_monthly_divisor_not_payroll'
                    ? l(
                        'Mesai ve kesintiler vardiya planına göre tahmin edilir.',
                        'Overtime and deductions are estimated from the shift plan.',
                      )
                    : l(
                        'Tahmini tutar; resmi bordro değildir.',
                        'Estimated amount; not an official payslip.',
                      )}
        </Muted>
      </Panel>
      {!compact || showLeave ? (
        <Panel>
          <Heading>{l('Kalan yıllık izin', 'Remaining annual leave')}</Heading>
          <Text style={{ color: c.text, fontSize: 24, fontWeight: '700' }}>
            {leaveDisplay
              ? leaveDisplay.days + l(' gün', ' days')
              : knownOpeningBalance
                ? opening.remainingAnnualLeaveDays + l(' gün', ' days')
                : '—'}
          </Text>
          {leaveDisplay?.basis === 'recorded' ? (
            <Muted>
              {l(
                'Kayıtlı bakiye; yeni hak edişler dahil değil.',
                'Recorded balance; new accruals not included.',
              )}
            </Muted>
          ) : opening.openingBalanceKnown === false ? (
            <Muted>
              {l('İstersen izin bakiyeni ekle.', 'Add your leave balance if you wish.')}
            </Muted>
          ) : annualLeave.status === 'blocked' ? (
            <Muted>
              {knownOpeningBalance
                ? l('Girdiğin izin bakiyesi.', 'Your recorded leave balance.')
                : reason(annualLeave.reason)}
            </Muted>
          ) : null}
        </Panel>
      ) : null}
      {!compact &&
      opening.startedOnKnown !== false &&
      simplePayRateOn(view.stored.inputs.profile, view.report.asOf)?.grossKnown !== false ? (
        <>
          <Panel>
            <Heading>{l('Tahmini brüt kıdem tazminatı', 'Estimated gross severance')}</Heading>
            <Text style={{ color: c.text, fontSize: 24, fontWeight: '700' }}>
              {severance.status === 'estimated' ? money(severance.grossMinorUnits) : '—'}
            </Text>
            {severance.status !== 'estimated' ? (
              <Muted>
                {severance.reason === 'service_history'
                  ? unpaidServiceReview
                    ? l(
                        'Ücretsiz izin kaydın var. Kıdem hesabı için hizmet süreni yeniden teyit et.',
                        'An unpaid leave entry requires a new service confirmation for severance.',
                      )
                    : l(
                        'Kıdeme esas hizmet süreni teyit et.',
                        'Confirm your qualifying service for severance.',
                      )
                  : reason(severance.reason)}
              </Muted>
            ) : null}
            {severance.status === 'blocked' && severance.reason === 'service_history' ? (
              <Muted>
                {l(
                  'İş ve ödeme bilgilerini güncelle → İş, izin ve kıdem bilgileri.',
                  'Update employment and pay → Employment, leave and severance.',
                )}
              </Muted>
            ) : null}
            <Muted>
              {l(
                'Hak kazandıran fesih varsayımıyla brüt tahmin; kazanılmış hak veya aylık maaş değildir.',
                'Conditional gross estimate for qualifying termination; not guaranteed entitlement or monthly wages.',
              )}
            </Muted>
          </Panel>
        </>
      ) : null}
    </>
  );
}

type PaySettingsMode = 'rate' | 'policy' | 'base' | 'correct_rate' | 'employment';

function PaySettingsForm({
  mode,
  view,
  date,
  busy,
  onSave,
  onCancel,
  onError,
}: {
  mode: PaySettingsMode;
  view: Extract<SimpleEarningsView, { status: 'ready' }>;
  date: string;
  busy: boolean;
  onSave: (change: SimpleEarningsChange) => void;
  onCancel: () => void;
  onError: (error: unknown) => void;
}) {
  const { l, locale } = useCopy();
  const { stored, period } = view;
  const rates = stored.inputs.profile.rates;
  const lastRate = rates[rates.length - 1];
  const history = stored.inputs.policyHistory ?? [];
  const lastPolicy = history[history.length - 1];
  const base = stored.inputs.confirmedBases?.find(
    (row) =>
      row.periodKey === period.periodKey &&
      row.startDay === period.startDay &&
      row.sourceSignature ===
        simplePeriodBaseSource(stored.inputs.profile, period.periodKey, period.startDay),
  );
  const [original, setOriginal] = useState(lastRate.effectiveFrom);
  const reason = l('Ücret bilgisi güncellendi', 'Pay details updated');
  const [showDetails, setShowDetails] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [rate, setRate] = useState(() =>
    mode === 'correct_rate'
      ? rateDraft(lastRate, lastRate.effectiveFrom)
      : { ...rateDraft(lastRate, date), gross: '' },
  );
  const [policy, setPolicy] = useState<SimplePolicyRevision>(() => ({
    effectiveFrom: date,
    holidayPolicy: lastPolicy ? lastPolicy.holidayPolicy : stored.inputs.holidayPolicy,
    deductionPolicy: lastPolicy ? lastPolicy.deductionPolicy : stored.inputs.deductionPolicy,
  }));
  const estimatedBase =
    view.report.earnings.status === 'estimated' ? view.report.earnings.base : null;
  const [net, setNet] = useState(
    base || estimatedBase ? minorUnitsToInput((base ?? estimatedBase)!.netMinorUnits) : '',
  );
  const [gross, setGross] = useState('');
  const [paid, setPaid] = useState(
    durationInput(
      base?.paidMinutes ??
        lastRate.paidMonthlyMinutes ??
        view.plannedHours?.totalMinutes ??
        13_500,
    ),
  );
  const money = (value: number) => formatMoneyMinor(value, 'TRY', locale);
  const editRate = <K extends keyof SimpleRateDraft>(key: K, value: SimpleRateDraft[K]) =>
    setRate((old) => ({ ...old, [key]: value }));
  const save = () => {
    if (busy) return;
    try {
      const change =
        mode === 'rate'
          ? buildRateChange(stored, rate, date)
          : mode === 'correct_rate'
            ? buildRateCorrection(stored, original, rate, reason, date)
            : mode === 'policy'
              ? buildPolicyChange(stored, policy, date)
              : buildPeriodBaseChange(
                  stored,
                  period,
                  net,
                  gross.trim() ||
                    minorUnitsToInput(
                      Math.max(
                        parseMoneyMinor(net),
                        base?.grossMinorUnits ?? estimatedBase?.grossMinorUnits ?? 0,
                      ),
                    ),
                  paid,
                );
      if (mode === 'rate' || mode === 'policy') {
        onSave(change);
        return;
      }
      Alert.alert(
        l('Bilgileri kaydet', 'Save details'),
        mode === 'base'
          ? l(
              'Girilen temel tutar, mesai eklenmeden ve ücretsiz izin düşülmeden önceki tutardır. Onaylıyor musun?',
              'Confirm the base amounts before overtime and unpaid leave deductions.',
            )
          : mode === 'correct_rate'
            ? l(
                'Düzeltme ilgili geçmiş hesaplamaları değiştirebilir. Eski kayıt silinmez. Onaylıyor musun?',
                'This correction can change historical estimates. The original record is retained. Confirm?',
              )
            : l(
                'Yeni kayıt belirtilen tarihten itibaren hesaplamaları etkiler. Önceki kayıtlar korunur.',
                'The new record affects estimates from its effective date. Earlier records are preserved.',
              ),
        [
          { text: l('Vazgeç', 'Cancel'), style: 'cancel' },
          { text: l('Kaydet', 'Save'), onPress: () => onSave(change) },
        ],
      );
    } catch (error) {
      onError(error);
    }
  };
  return (
    <Panel>
      {mode === 'rate' || mode === 'correct_rate' ? (
        <>
          <Heading>
            {mode === 'correct_rate'
              ? l('Mevcut ücret kaydını düzelt', 'Correct an existing pay record')
              : l('Yeni ücret bilgisi', 'New pay details')}
          </Heading>
          {mode === 'correct_rate' ? (
            <>
              <Muted>
                {l(
                  'Düzeltilecek kaydı seç. Zam için yeni ücret kaydı kullan.',
                  'Select the incorrect rate. For a raise, add a new rate instead.',
                )}
              </Muted>
              {[...rates].reverse().map((row) => (
                <Option
                  key={row.effectiveFrom}
                  label={row.effectiveFrom + ' · ' + money(row.netMinorUnits)}
                  selected={original === row.effectiveFrom}
                  onPress={() => {
                    setOriginal(row.effectiveFrom);
                    setRate(rateDraft(row, row.effectiveFrom));
                  }}
                />
              ))}
            </>
          ) : null}
          <Muted>
            {l(
              'Zam kaydı yeni bir tarih ekler; düzeltme ise seçili kaydın hesaplamalarını günceller.',
              'A raise adds a dated rate; a correction updates estimates for the selected record.',
            )}
          </Muted>
          <NativeDateField
            label={l('Geçerlilik tarihi', 'Effective date')}
            value={rate.effectiveFrom}
            onChange={(v) => editRate('effectiveFrom', v)}
            maximum={date}
          />
          <Muted>
            {l('Son kayıt tarihi: ', 'Last recorded date: ')}
            {lastRate.effectiveFrom}
          </Muted>
          <Heading>{l('Ücret türü', 'Pay frequency')}</Heading>
          <Option
            label={l('Aylık ücret', 'Monthly pay')}
            selected={rate.unit === 'monthly'}
            onPress={() => editRate('unit', 'monthly')}
          />
          <Option
            label={l('Saatlik ücret', 'Hourly pay')}
            selected={rate.unit === 'hourly'}
            onPress={() => editRate('unit', 'hourly')}
          />
          <Option
            label={l('Günlük ücret', 'Daily pay')}
            selected={rate.unit === 'daily'}
            onPress={() => editRate('unit', 'daily')}
          />
          <Field
            label={l('Net ücret (TL)', 'Net pay (TRY)')}
            numeric
            value={rate.net}
            onChange={(v) => editRate('net', v)}
          />
          <Action
            label={
              showDetails
                ? l('Ek bilgileri gizle', 'Hide details')
                : l('Ek bilgiler (isteğe bağlı)', 'Optional details')
            }
            disabled={busy}
            onPress={() => setShowDetails((old) => !old)}
          />
          {showDetails ? (
            <>
              <Heading>{l('Maaş anlaşması', 'Pay agreement')}</Heading>
              <Option
                label={l('Net maaş sabit', 'Fixed net pay')}
                selected={rate.agreement === 'fixed_net'}
                onPress={() => editRate('agreement', 'fixed_net')}
              />
              <Option
                label={l('Brüt maaş sabit', 'Fixed gross pay')}
                selected={rate.agreement === 'gross_based'}
                onPress={() => editRate('agreement', 'gross_based')}
              />
              <Field
                label={l('Brüt ücret (isteğe bağlı, TL)', 'Gross pay (optional, TRY)')}
                numeric
                value={rate.gross}
                onChange={(v) => editRate('gross', v)}
              />
              <Field
                label={l(
                  'Haftalık süre (isteğe bağlı, ör. 45:00)',
                  'Weekly duration (optional, e.g. 45:00)',
                )}
                value={rate.weekly}
                onChange={(v) => editRate('weekly', v)}
              />
              {rate.unit === 'daily' ? (
                <Field
                  label={l(
                    'Bir günlük ücretin çalışma süresi (ör. 7:30)',
                    'Working time per daily wage (e.g. 7:30)',
                  )}
                  value={rate.daily ?? ''}
                  onChange={(v) => editRate('daily', v)}
                />
              ) : (
                <Field
                  label={l(
                    'Maaş hesabında kullanılan aylık saat (isteğe bağlı)',
                    'Monthly paid hours (optional, e.g. 225:00)',
                  )}
                  value={rate.monthly}
                  onChange={(v) => editRate('monthly', v)}
                />
              )}
            </>
          ) : null}
          {mode === 'rate' ? (
            <Action
              label={
                showHistory
                  ? l('Ücret geçmişini gizle', 'Hide pay history')
                  : l('Ücret geçmişi', 'Pay history')
              }
              disabled={busy}
              onPress={() => setShowHistory((old) => !old)}
            />
          ) : null}
          {mode === 'rate' && showHistory ? (
            <>
              {[...rates].reverse().map((row) => (
                <Muted key={row.effectiveFrom}>
                  {row.effectiveFrom} · {money(row.netMinorUnits)} {l('net', 'net')} /{' '}
                  {row.grossKnown === false
                    ? l('brüt belirtilmedi', 'gross not entered')
                    : money(row.grossMinorUnits) + ' ' + l('brüt', 'gross')}{' '}
                  ·{' '}
                  {row.unit === 'monthly'
                    ? l('aylık', 'monthly')
                    : row.unit === 'daily'
                      ? l('günlük', 'daily')
                      : l('saatlik', 'hourly')}
                </Muted>
              ))}
            </>
          ) : null}
        </>
      ) : mode === 'policy' ? (
        <>
          <Heading>{l('Ödeme kuralları', 'Payment rules')}</Heading>
          <Muted>
            {l(
              'İşyerinden teyit ettiğin kuralların geçerli olduğu ilk günü gir. Bilinmeyen kuralı tahmin etme.',
              'Enter the first date of employer-confirmed rules. Leave unknown rules unconfirmed.',
            )}
          </Muted>
          <NativeDateField
            label={l('Geçerlilik tarihi', 'Effective date')}
            value={policy.effectiveFrom}
            onChange={(effectiveFrom) => setPolicy((old) => ({ ...old, effectiveFrom }))}
            maximum={date}
          />
          {lastPolicy ? (
            <Muted>
              {l('Son kayıt tarihi: ', 'Last recorded date: ')}
              {lastPolicy.effectiveFrom}
            </Muted>
          ) : null}
          <Heading>{l('Tatil mesaisi', 'Holiday overtime')}</Heading>
          {([null, 'double_additional', 'double_total_base_paid'] as const).map((value) => (
            <Option
              key={value ?? 'unknown'}
              label={
                value === null
                  ? l('Bilinmiyor', 'Unknown')
                  : value === 'double_additional'
                    ? l('Normal ücrete ilave 2 kat', 'Additional 2× pay')
                    : l(
                        'Toplam 2 kat, normal ücret zaten ödeniyor',
                        'Total 2×, base already paid',
                      )
              }
              selected={policy.holidayPolicy === value}
              onPress={() => setPolicy((old) => ({ ...old, holidayPolicy: value }))}
            />
          ))}
          <Heading>{l('Ücretsiz izin kesintisi', 'Unpaid leave deduction')}</Heading>
          <Option
            label={l('Bilinmiyor', 'Unknown')}
            selected={policy.deductionPolicy === null}
            onPress={() => setPolicy((old) => ({ ...old, deductionPolicy: null }))}
          />
          <Option
            label={l('İzin alınan süre kadar', 'For the time taken off')}
            selected={policy.deductionPolicy === 'confirmed_paid_minutes'}
            onPress={() =>
              setPolicy((old) => ({ ...old, deductionPolicy: 'confirmed_paid_minutes' }))
            }
          />
          <Heading>{l('Kural geçmişi', 'Policy history')}</Heading>
          {[
            {
              effectiveFrom: stored.inputs.profile.employment.startedOn,
              holidayPolicy: stored.inputs.holidayPolicy,
              deductionPolicy: stored.inputs.deductionPolicy,
            },
            ...history,
          ].map((row, index) => (
            <Muted key={index + ':' + row.effectiveFrom}>
              {index === 0 ? l('İlk kurulum', 'Initial setup') : row.effectiveFrom} ·{' '}
              {row.holidayPolicy === null
                ? l('Tatil bilinmiyor', 'Holiday unknown')
                : row.holidayPolicy === 'double_additional'
                  ? l('İlave 2 kat', 'Additional 2×')
                  : l('Toplam 2 kat', 'Total 2×')}{' '}
              ·{' '}
              {row.deductionPolicy === null
                ? l('Kesinti bilinmiyor', 'Deduction unknown')
                : l('İzin alınan süre kadar', 'For the time taken off')}
            </Muted>
          ))}
        </>
      ) : (
        <>
          <Heading>{l('Dönem tahminini düzelt', 'Adjust period estimate')}</Heading>
          <Muted>
            {period.startDate} – {period.endDateInclusive}
          </Muted>
          <Muted>
            {l(
              'İstersen mesai ve kesinti öncesindeki dönem tahminini değiştir. Ek bilgiler otomatik doldurulur.',
              'Optionally adjust the period estimate before overtime and deductions. Extra details are filled automatically.',
            )}
          </Muted>
          {base ? (
            <Muted>
              {l(
                'Önceki teyitli değerler gösteriliyor. Yeniden kontrol et.',
                'Previous confirmed values are shown. Review them again.',
              )}
            </Muted>
          ) : null}
          <Field
            label={l('Temel net ücret (TL)', 'Net base pay (TRY)')}
            numeric
            value={net}
            onChange={setNet}
          />
          <Action
            label={
              showDetails
                ? l('Ek bilgileri gizle', 'Hide details')
                : l('Ek bilgiler (isteğe bağlı)', 'Optional details')
            }
            disabled={busy}
            onPress={() => setShowDetails((old) => !old)}
          />
          {showDetails ? (
            <>
              <Field
                label={l(
                  'Temel brüt ücret (isteğe bağlı, TL)',
                  'Gross base pay (optional, TRY)',
                )}
                numeric
                value={gross}
                onChange={setGross}
              />
              <Field
                label={l(
                  'Kesinti öncesi ücret süresi (saat:dakika)',
                  'Paid duration before deductions (hours:minutes)',
                )}
                value={paid}
                onChange={setPaid}
              />
            </>
          ) : null}
        </>
      )}
      <Action label={l('Kaydet', 'Save')} disabled={busy} onPress={save} />
      <Action label={l('Vazgeç', 'Cancel')} disabled={busy} onPress={onCancel} />
    </Panel>
  );
}

function EmploymentCorrectionForm({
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
  onSave: (change: SimpleEarningsChange) => void;
  onCancel: () => void;
  onError: (error: unknown) => void;
}) {
  const { l } = useCopy();
  const [draft, setDraft] = useState(() => ({
    ...employmentCorrectionDraft(view.stored),
    reason: l('İş ve izin bilgileri güncellendi', 'Employment and leave details updated'),
    ...(view.stored.inputs.profile.employment.openingBalanceKnown === false
      ? { balanceDate: date }
      : {}),
  }));
  const [showInitialRules, setShowInitialRules] = useState(false);
  const [showServiceDetails, setShowServiceDetails] = useState(
    view.stored.qualifyingLeaveServiceConfirmed ||
      view.stored.severance.qualifyingServiceConfirmed,
  );
  function set<K extends keyof EmploymentCorrectionDraft>(
    key: K,
    value: EmploymentCorrectionDraft[K],
  ) {
    setDraft((old) => ({ ...old, [key]: value }));
  }
  type TextKey = {
    [K in keyof EmploymentCorrectionDraft]: EmploymentCorrectionDraft[K] extends string
      ? K
      : never;
  }[keyof EmploymentCorrectionDraft];
  const field = (key: TextKey, label: string, numeric = false) =>
    key === 'startedOn' ||
    key === 'birthDate' ||
    key === 'initialEffectiveFrom' ||
    key === 'balanceDate' ? (
      <NativeDateField
        label={label}
        value={draft[key]}
        onChange={(value) => set(key, value)}
        maximum={date}
      />
    ) : (
      <Field
        label={label}
        value={draft[key]}
        onChange={(value) => set(key, value)}
        numeric={numeric}
        maxLength={key === 'reason' ? 300 : undefined}
      />
    );
  const save = () => {
    if (busy) return;
    try {
      const change = buildEmploymentCorrection(view.stored, draft, date);
      Alert.alert(
        l('Bilgi düzeltmesini onayla', 'Confirm correction'),
        l(
          'Değişiklikler geçmiş tahminleri de etkileyebilir. Eski kayıtlar korunur.',
          'Changes may affect past estimates. Original records are retained.',
        ),
        [
          { text: l('Vazgeç', 'Cancel'), style: 'cancel' },
          { text: l('Kaydet', 'Save'), onPress: () => onSave(change) },
        ],
      );
    } catch (error) {
      onError(error);
    }
  };
  return (
    <Panel>
      <Heading>{l('İş, izin ve kıdem bilgileri', 'Employment, leave and severance')}</Heading>
      <Muted>
        {l(
          'İşyerinden teyit ettiğin gerçek bilgileri gir. Hizmet süresi kesintileri varsa otomatik olarak hak kazandırdığı varsayılmaz.',
          'Enter employer-confirmed details. Interrupted service is not automatically treated as qualifying.',
        )}
      </Muted>
      <Heading>{l('İş bilgileri', 'Employment details')}</Heading>
      {field('startedOn', l('İşe giriş', 'Employment start'))}
      {field('birthDate', l('Doğum tarihi', 'Birth date'))}
      {field(
        'initialEffectiveFrom',
        l('İlk bilinen ücretin başlangıcı', 'First known rate effective date'),
      )}
      <Heading>{l('Yıllık izin', 'Annual leave')}</Heading>
      {field('balanceDate', l('İzin bakiyesi tarihi', 'Leave balance date'))}
      {field(
        'remainingDays',
        l('O tarihte kalan izin (gün)', 'Remaining leave on that date (days)'),
        true,
      )}
      <Muted>
        {l(
          'Seçilen tarihteki tüm izin kullanımlarını düşerek kalan bakiyeyi gir.',
          'Enter the remaining balance after all leave used through the selected date.',
        )}
      </Muted>
      <Action
        label={
          showServiceDetails
            ? l('Kıdem ve izin ayrıntılarını gizle', 'Hide severance and leave details')
            : l(
                'Kıdem ve izin hesabı (isteğe bağlı)',
                'Severance and leave estimate (optional)',
              )
        }
        disabled={busy}
        onPress={() => setShowServiceDetails((old) => !old)}
      />
      {showServiceDetails ? (
        <>
          {field(
            'annualOverride',
            l(
              'Sözleşmede daha yüksek izin hakkı (boş: yok)',
              'Higher contractual leave days (blank: none)',
            ),
            true,
          )}
          <Heading>{l('Hizmet süresi', 'Qualifying service')}</Heading>
          <Muted>
            {l('Onay tarihi: ', 'Review date: ')}
            {date}
          </Muted>
          <Option
            label={l(
              'Yıllık izin için hizmet süremi teyit ettim',
              'I confirmed my qualifying annual-leave service',
            )}
            selected={draft.leaveService}
            onPress={() => set('leaveService', !draft.leaveService)}
          />
          <Option
            label={l(
              'Kıdem için hizmet süremi teyit ettim',
              'I confirmed my qualifying severance service',
            )}
            selected={draft.severanceService}
            onPress={() => set('severanceService', !draft.severanceService)}
          />
          <Muted>
            {l(
              'Ücretsiz izinler dahil bugüne kadar kesintisiz hak kazandıran hizmet süreni işyerinden teyit ettiysen ilgili onayı işaretle. Emin değilsen boş bırak.',
              'Select each confirmation only if your employer confirmed uninterrupted qualifying service through today, including unpaid leave. Leave unchecked if unsure.',
            )}
          </Muted>
          <Heading>{l('Kıdem bilgileri', 'Severance details')}</Heading>
          {field(
            'benefits',
            l(
              'Kıdeme dahil aylık brüt yan hak (boş: bilinmiyor, yoksa 0)',
              'Eligible monthly gross benefits (unknown blank, none 0)',
            ),
            true,
          )}
          {field(
            'compensationDays',
            l('Sözleşmedeki kıdem günü/yıl', 'Contractual severance days/year'),
            true,
          )}
        </>
      ) : null}
      <Action
        label={
          showInitialRules
            ? l('İlk ödeme kurallarını gizle', 'Hide initial payment rules')
            : l(
                'İlk ödeme kuralları (geçmiş kayıtlar)',
                'Initial payment rules (historical records)',
              )
        }
        disabled={busy}
        onPress={() => setShowInitialRules((old) => !old)}
      />
      {showInitialRules ? (
        <>
          <Muted>
            {l(
              'Bunlar yalnızca tarihli kural değişikliğinden önceki hesapları etkiler.',
              'These affect estimates before the first dated policy revision only.',
            )}
          </Muted>
          {([null, 'double_additional', 'double_total_base_paid'] as const).map((value) => (
            <Option
              key={value ?? 'unknown'}
              label={
                value === null
                  ? l('Tatil mesaisi bilinmiyor', 'Holiday overtime unknown')
                  : value === 'double_additional'
                    ? l('İlave 2 kat', 'Additional 2×')
                    : l('Toplam 2 kat', 'Total 2×')
              }
              selected={draft.holidayPolicy === value}
              onPress={() => set('holidayPolicy', value)}
            />
          ))}
          <Option
            label={l('İlk kesinti kuralı bilinmiyor', 'Initial deduction rule unknown')}
            selected={draft.deductionPolicy === null}
            onPress={() => set('deductionPolicy', null)}
          />
          <Option
            label={l('İzin alınan süre kadar', 'For the time taken off')}
            selected={draft.deductionPolicy === 'confirmed_paid_minutes'}
            onPress={() => set('deductionPolicy', 'confirmed_paid_minutes')}
          />
        </>
      ) : null}
      <Action label={l('Kaydet', 'Save')} disabled={busy} onPress={save} />
      <Action label={l('Vazgeç', 'Cancel')} disabled={busy} onPress={onCancel} />
    </Panel>
  );
}

function ReadyEarnings({
  view,
  date,
  refresh,
  onPeriod,
  onLegacy,
  selectedDate,
  selectedTemplate,
}: {
  view: Extract<SimpleEarningsView, { status: 'ready' }>;
  date: string;
  refresh: () => void;
  onPeriod: (key: string | undefined) => void;
  onLegacy?: () => void;
  selectedDate?: string;
  selectedTemplate?: ShiftTemplate | null;
}) {
  const { l, locale } = useCopy();
  const c = usePalette();
  const [editor, setEditor] = useState<{ draft: SimpleEntryDraft; id?: string } | null>(null);
  const [settings, setSettings] = useState<PaySettingsMode | 'update' | null>(null);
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
      INVALID_CORRECTION_REASON: l(
        'Düzeltme nedenini en az 3 karakterle açıkla.',
        'Enter a correction reason of at least 3 characters.',
      ),
      CORRECTION_CONFLICTS_WITH_ENTRIES: l(
        'Yeni işe giriş tarihi mevcut kayıtlarla çelişiyor. Önce ilgili kayıtları kontrol et.',
        'The corrected employment start conflicts with existing entries. Review them first.',
      ),
      FUTURE_OPENING_BALANCE: l(
        'İzin bakiyesi bugünden ileri olamaz.',
        'The opening balance cannot be in the future.',
      ),
      NON_INCREASING_RATE_DATE: l(
        'Yeni ücret tarihi son kayıt tarihinden ileri olmalı.',
        'The new rate date must be later than the last recorded date.',
      ),
      FUTURE_PAY_CHANGE: l(
        'Gerçekleşmemiş ücret değişikliği kaydedilemez.',
        'Future pay changes cannot be recorded yet.',
      ),
      INVALID_SIMPLE_POLICY_HISTORY: l(
        'Kural tarihi işe girişten önce veya son kural tarihinden önce ya da aynı gün olamaz.',
        'The rule date must be on or after employment start and later than the last rule.',
      ),
      INVALID_PAY_DURATION: l(
        'Süreyi saat:dakika biçiminde gir (ör. 45:00).',
        'Enter duration as hours:minutes (e.g. 45:00).',
      ),
      INVALID_SIMPLE_PERIOD_BASE: l(
        'Teyitli tutarları ve ücret süresini kontrol et.',
        'Check the confirmed amounts and paid duration.',
      ),
      STALE_SIMPLE_PERIOD_BASE: l(
        'Ücret geçmişi değişti. Yeniden teyit et.',
        'Pay history changed. Confirm again.',
      ),
      INVALID_ENTRY_DURATION: l(
        'Saat 0–24, dakika 0–59 olmalı. Toplam süre 1 dakika ile 24 saat arasında olmalı.',
        'Use 0–24 hours and 0–59 minutes; total must be 1 minute to 24 hours.',
      ),
      ENTRY_DATE_OUTSIDE_PERIOD: l(
        'Tarih seçili dönemde, işe girişten sonra veya aynı gün ve bugünden ileri olmamalı.',
        'Choose a date in the selected period, on or after employment start, and not in the future.',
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
        l(
          'Tarih ve süreyi kontrol et veya yeniden dene.',
          'Check the date and duration or retry.',
        ),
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
        setSettings(null);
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
  const money = (minor: number) => formatMoneyMinor(minor, 'TRY', locale);
  if (settings === 'update') {
    return (
      <Panel>
        <Heading>{l('İş ve ödeme bilgilerini güncelle', 'Update employment and pay')}</Heading>
        <Action
          label={l('Ödeme kuralları', 'Payment rules')}
          disabled={busy}
          onPress={() => setSettings('policy')}
        />
        <Muted>
          {l('Mesai ve ücretsiz izin kesintisi.', 'Overtime and unpaid leave deductions.')}
        </Muted>
        <Action
          label={l('Mevcut ücret kaydını düzelt', 'Correct an existing pay record')}
          disabled={busy}
          onPress={() => setSettings('correct_rate')}
        />
        <Muted>
          {l('Yanlış girilmiş ücret bilgileri.', 'Incorrectly entered pay details.')}
        </Muted>
        <Action
          label={l('İş, izin ve kıdem bilgileri', 'Employment, leave and severance')}
          disabled={busy}
          onPress={() => setSettings('employment')}
        />
        <Muted>
          {l(
            'İşe giriş, izin bakiyesi, hizmet süresi ve yan haklar.',
            'Employment start, leave balance, service and benefits.',
          )}
        </Muted>
        {onLegacy ? (
          <Action
            label={l('Eski kazanç raporları', 'Legacy earnings reports')}
            disabled={busy}
            onPress={onLegacy}
          />
        ) : null}
        <Action label={l('Geri', 'Back')} disabled={busy} onPress={() => setSettings(null)} />
      </Panel>
    );
  }
  if (settings === 'employment') {
    return (
      <EmploymentCorrectionForm
        view={view}
        date={date}
        busy={busy}
        onSave={commit}
        onCancel={() => setSettings('update')}
        onError={showError}
      />
    );
  }
  if (settings) {
    return (
      <PaySettingsForm
        mode={settings}
        view={view}
        date={date}
        busy={busy}
        onSave={commit}
        onCancel={() =>
          setSettings(settings === 'policy' || settings === 'correct_rate' ? 'update' : null)
        }
        onError={showError}
      />
    );
  }
  const canConfirmBase =
    simplePeriodBaseSource(stored.inputs.profile, period.periodKey, period.startDay) !== null;
  return (
    <>
      {!selectedDate ? (
        <>
          <Panel>
            <Heading>{l('Maaş dönemi', 'Pay period')}</Heading>
            <Muted>
              {period.startDate} – {period.endDateInclusive}
            </Muted>
            <Action
              label={l('Önceki dönem', 'Previous period')}
              disabled={!previous || !!editor || busy}
              onPress={() => {
                if (previous) onPeriod(previous);
              }}
            />
            <Action
              label={l('Sonraki dönem', 'Next period')}
              disabled={!next || !!editor || busy}
              onPress={() => {
                if (next) onPeriod(next === current ? undefined : next);
              }}
            />
            {period.periodKey !== current ? (
              <Action
                label={l('Bu döneme dön', 'Current period')}
                disabled={!!editor || busy}
                onPress={() => onPeriod(undefined)}
              />
            ) : (
              <Muted>{l('Güncel maaş dönemi', 'Current pay period')}</Muted>
            )}
          </Panel>
          <Summary view={view} />
          <Panel>
            <Heading>{l('Ücret bilgileri', 'Pay details')}</Heading>
            <Action
              label={l('Yeni ücret / zam kaydı', 'New pay / raise')}
              disabled={!!editor || busy}
              onPress={() => setSettings('rate')}
            />
            <Action
              label={l('İş ve ödeme bilgilerini güncelle', 'Update employment and pay')}
              disabled={!!editor || busy}
              onPress={() => setSettings('update')}
            />
            {canConfirmBase ? (
              <Action
                label={l(
                  'Dönem tahminini düzelt (isteğe bağlı)',
                  'Adjust period estimate (optional)',
                )}
                disabled={!!editor || busy}
                onPress={() => setSettings('base')}
              />
            ) : null}
          </Panel>
        </>
      ) : (
        <Summary view={view} compact showLeave />
      )}
      <Panel>
        <Heading>{l('Mesai ve izin', 'Overtime and leave')}</Heading>
        {!editor ? (
          <>
            <Action
              label={l('Mesai ekle', 'Add overtime')}
              disabled={!canAdd || busy}
              onPress={() => add('overtime')}
            />
            <Action
              label={l('İzin ekle', 'Add leave')}
              disabled={!canAdd || busy}
              onPress={() => add('leave')}
            />
          </>
        ) : null}
        {editor && draft ? (
          <>
            <Heading>
              {editor.id
                ? l('Kaydı düzenle', 'Edit entry')
                : draft.type === 'overtime'
                  ? l('Mesai ekle', 'Add overtime')
                  : l('İzin ekle', 'Add leave')}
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
            {draft.type === 'overtime' ? (
              <>
                {(['extra', 'holiday'] as const).map((kind) => (
                  <Option
                    key={kind}
                    label={overtimeName(kind)}
                    selected={draft.kind === kind}
                    onPress={() => setEditor({ ...editor, draft: { ...draft, kind } })}
                  />
                ))}
              </>
            ) : (
              <>
                {(['annual', 'paid_other', 'unpaid'] as const).map((kind) => (
                  <Option
                    key={kind}
                    label={leaveName(kind)}
                    selected={draft.kind === kind}
                    onPress={() => setEditor({ ...editor, draft: { ...draft, kind } })}
                  />
                ))}
                <Muted>{l('Bir izin günü seç.', 'Choose one day of leave.')}</Muted>
              </>
            )}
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
                <Field
                  label={l('Saat', 'Hours')}
                  numeric
                  value={draft.hours}
                  onChange={(value) => changeField('hours', value)}
                />
                <Field
                  label={l('Dakika', 'Minutes')}
                  numeric
                  value={draft.minutes}
                  onChange={(value) => changeField('minutes', value)}
                />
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
            <Action
              label={l('Vazgeç', 'Cancel')}
              disabled={busy}
              onPress={() => setEditor(null)}
            />
          </>
        ) : null}
      </Panel>
      <Panel>
        <Heading>
          {selectedDate
            ? l('Günün kayıtları', 'Day entries')
            : l('Dönem kayıtları', 'Period entries')}
        </Heading>
        {rows.length === 0 ? (
          <Muted>
            {l('Henüz mesai veya izin kaydı yok.', 'No overtime or leave entries yet.')}
          </Muted>
        ) : null}
        {rows.map((row) => (
          <View
            key={row.type + ':' + row.entry.id}
            style={{ gap: 10, paddingBottom: 12, borderBottomWidth: 1, borderColor: c.border }}
          >
            <Muted>{row.entry.date}</Muted>
            <Text style={{ color: c.text, fontSize: 17, fontWeight: '600' }}>
              {rowLabel(row)}
            </Text>
            <Action
              label={l('Düzenle', 'Edit') + ' · ' + row.entry.date}
              disabled={!!editor || busy || row.entry.date > date}
              onPress={() => setEditor({ draft: simpleEntryDraft(row), id: row.entry.id })}
            />
            <Action
              label={l('Sil', 'Delete') + ' · ' + row.entry.date}
              disabled={!!editor || busy}
              onPress={() => remove(row)}
            />
          </View>
        ))}
      </Panel>
    </>
  );
}

export function SimpleEarningsContent({
  date,
  onLegacy,
}: {
  date: string;
  onLegacy: () => void;
}) {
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
          <Action label={l('Eski raporlar', 'Legacy reports')} onPress={onLegacy} />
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
          onLegacy={onLegacy}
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
