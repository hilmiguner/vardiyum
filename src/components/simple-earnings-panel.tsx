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
import { formatMoneyMinor } from '../domain/money-text';
import { usePalette } from '../theme/colors';
import { Action, Heading, Muted, Panel } from './ui';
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
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  numeric?: boolean;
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
        maxLength={numeric ? 14 : 10}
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

function SetupForm({ date, onSaved }: { date: string; onSaved: () => void }) {
  const { l } = useCopy();
  const [draft, setDraft] = useState<SimpleSetupDraft>(() => ({
    birthDate: '',
    startedOn: '',
    leaveBalanceAsOf: date,
    remainingDays: '',
    annualOverride: '',
    effectiveFrom: date,
    unit: 'monthly',
    agreement: 'fixed_net',
    net: '',
    gross: '',
    weeklyHours: '',
    paidMonthlyHours: '',
    holidayPolicy: null,
    deductionPolicy: null,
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
    [K in keyof SimpleSetupDraft]: SimpleSetupDraft[K] extends string ? K : never;
  }[keyof SimpleSetupDraft];
  const field = (key: TextKey, label: string, numeric = false) => (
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
      const setup = buildSimpleSetup(draft, date);
      Alert.alert(
        l('Ücret bilgilerini kaydet', 'Save pay details'),
        l(
          'Bilgileri kontrol ettin mi? İlk kayıt geçmişe korunarak yazılır. Bu geliştirme sürümünde ilk kurulum düzeltme ekranı henüz hazır değil.',
          'Have you checked the details? The original setup is retained. Initial setup correction is not yet available in this development version.',
        ),
        [
          { text: l('Vazgeç', 'Cancel'), style: 'cancel' },
          {
            text: l('Kaydet', 'Save'),
            onPress: () => {
              if (lock.current) return;
              lock.current = true;
              setBusy(true);
              void saveSimpleEarningsChange(0, { kind: 'setup', setup })
                .then(onSaved)
                .catch(() =>
                  Alert.alert(
                    l(
                      'Kayıt başarısız. Bilgileri kontrol edip yeniden dene.',
                      'Could not save. Check your details and retry.',
                    ),
                  ),
                )
                .finally(() => {
                  lock.current = false;
                  setBusy(false);
                });
            },
          },
        ],
      );
    } catch {
      Alert.alert(
        l('Bilgileri kontrol et', 'Check your details'),
        l(
          'Tarihleri YYYY-AA-GG biçiminde, ücretleri nokta veya virgülle ve saatleri 45 ya da 37,5 gibi gir. Net ücret brüt ücreti aşmamalı. Ücretin başlangıç tarihi işe giriş ile izin bakiyesi tarihi arasında olmalı.',
          'Use YYYY-MM-DD dates, decimal money values and hours such as 45 or 37.5. Net must not exceed gross. The rate effective date must be between employment start and the opening leave date.',
        ),
      );
    }
  };
  return (
    <Panel>
      <Heading>{l('Ücret bilgilerini tanımla', 'Set up your pay')}</Heading>
      <Muted>
        {l(
          'Bir kez doldur. Mevcut eski kayıtların değişmez. Bildiğin net ve brüt tutarları gir; uygulama vergi hesaplamaz.',
          'Set this up once. Your existing records remain unchanged. Enter known net and gross amounts; the app does not calculate taxes.',
        )}
      </Muted>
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
        label={l('Sabit net anlaşma', 'Fixed net agreement')}
        selected={draft.agreement === 'fixed_net'}
        onPress={() => set('agreement', 'fixed_net')}
      />
      <Option
        label={l('Brüt ücret anlaşması', 'Gross-based agreement')}
        selected={draft.agreement === 'gross_based'}
        onPress={() => set('agreement', 'gross_based')}
      />
      {field('net', l('Net ücret (TL)', 'Net pay (TRY)'), true)}
      {field('gross', l('Brüt ücret (TL)', 'Gross pay (TRY)'), true)}
      {field(
        'effectiveFrom',
        l('Bu ücretin geçerli olduğu ilk gün', 'Rate effective date (YYYY-MM-DD)'),
      )}
      {field('weeklyHours', l('Haftalık sözleşme saati', 'Contracted weekly hours'), true)}
      {field(
        'paidMonthlyHours',
        l(
          'Teyitli aylık ücret saati (bilinmiyorsa boş)',
          'Confirmed monthly paid hours (optional)',
        ),
        true,
      )}
      <Muted>
        {l(
          'Saatlik aylık tahmin veya aylık ücrette mesai hesabı için teyitli saat gerekir. Varsayılan 225 saat uygulanmaz.',
          'A confirmed paid-hours figure is needed for hourly monthly estimates or monthly-pay overtime. No default 225 hours is assumed.',
        )}
      </Muted>
      <Heading>{l('İş ve izin bilgileri', 'Employment and leave')}</Heading>
      {field('startedOn', l('İşe giriş (YYYY-AA-GG)', 'Employment start (YYYY-MM-DD)'))}
      {field('birthDate', l('Doğum tarihi (YYYY-AA-GG)', 'Birth date (YYYY-MM-DD)'))}
      {field('leaveBalanceAsOf', l('İzin bakiyesinin tarihi', 'Opening leave balance date'))}
      {field(
        'remainingDays',
        l('O tarihte kalan yıllık izin (gün)', 'Remaining annual leave on that date (days)'),
        true,
      )}
      <Option
        label={l(
          'Kesintisiz, hak kazandıran hizmet süremi doğruladım',
          'I confirm continuous qualifying service',
        )}
        selected={draft.serviceConfirmed}
        onPress={() => set('serviceConfirmed', !draft.serviceConfirmed)}
      />
      <Action
        label={
          details
            ? l('Ek bilgileri kapat', 'Hide optional details')
            : l('Ek bilgileri aç', 'Optional details')
        }
        onPress={() => setDetails((old) => !old)}
      />
      {details ? (
        <>
          <Heading>{l('Tatil mesaisi', 'Holiday overtime')}</Heading>
          <Option
            label={l('Bilmiyorum', 'Not sure')}
            selected={draft.holidayPolicy === null}
            onPress={() => set('holidayPolicy', null)}
          />
          <Option
            label={l('Normal ücrete ilave 2 kat', 'Additional 2× pay')}
            selected={draft.holidayPolicy === 'double_additional'}
            onPress={() => set('holidayPolicy', 'double_additional')}
          />
          <Option
            label={l(
              'Toplam 2 kat, normal ücret zaten ödeniyor',
              'Total 2×, base already paid',
            )}
            selected={draft.holidayPolicy === 'double_total_base_paid'}
            onPress={() => set('holidayPolicy', 'double_total_base_paid')}
          />
          <Heading>{l('Ücretsiz izin kesintisi', 'Unpaid leave deduction')}</Heading>
          <Option
            label={l('Bilmiyorum', 'Not sure')}
            selected={draft.deductionPolicy === null}
            onPress={() => set('deductionPolicy', null)}
          />
          <Option
            label={l('Teyitli ücret dakikasına göre', 'Confirmed paid minutes')}
            selected={draft.deductionPolicy === 'confirmed_paid_minutes'}
            onPress={() => set('deductionPolicy', 'confirmed_paid_minutes')}
          />
          {field(
            'annualOverride',
            l(
              'Daha yüksek sözleşme izin hakkı (gün, isteğe bağlı)',
              'Higher contractual annual leave (optional days)',
            ),
            true,
          )}
          {field(
            'benefits',
            l(
              'Kıdeme dahil aylık brüt yan hak (TL, bilinmiyorsa boş; yoksa 0)',
              'Eligible monthly gross severance benefits (TRY; unknown blank, none 0)',
            ),
            true,
          )}
          {field(
            'compensationDays',
            l(
              'Sözleşmedeki kıdem günü/yıl (boş: 30 günlük tahmin)',
              'Contractual severance days/year (blank: 30-day estimate)',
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
}: {
  view: Extract<SimpleEarningsView, { status: 'ready' }>;
  compact?: boolean;
}) {
  const { l, locale } = useCopy();
  const c = usePalette();
  const { earnings, annualLeave, severance } = view.report;
  const money = (value: number) => formatMoneyMinor(value, 'TRY', locale);
  const reasons: Record<string, string> = {
    partial_employment_period: l(
      'Kısmi dönem için teyitli temel ücret gerekli.',
      'A confirmed partial-period base is required.',
    ),
    missing_rate: l(
      'Bu dönem için geçerli ücret bulunmuyor.',
      'No known rate for this period.',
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
      'Teyitli aylık ücret saati eksik.',
      'Confirmed monthly paid hours are missing.',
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
      'Hak kazandıran hizmet süresi teyit edilmeli.',
      'Qualifying service must be confirmed.',
    ),
    before_opening_balance: l(
      'Açılış izin bakiyesi henüz geçerli değil.',
      'Opening leave balance is not yet applicable.',
    ),
    insufficient_days: l(
      'İzin kayıtları mevcut bakiyeyi aşıyor.',
      'Leave entries exceed the available balance.',
    ),
    benefits: l(
      'Kıdeme dahil yan haklar teyit edilmeli.',
      'Eligible benefits must be confirmed.',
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
          {l(
            'Tam dönem için kayıtlı net ücretlere dayalı tahmin; resmi bordro değildir.',
            'Full-period estimate using entered net rates; not an official payslip.',
          )}
        </Muted>
      </Panel>
      {!compact ? (
        <>
          <Panel>
            <Heading>{l('Kalan yıllık izin', 'Remaining annual leave')}</Heading>
            <Text style={{ color: c.text, fontSize: 24, fontWeight: '700' }}>
              {annualLeave.status === 'estimated'
                ? annualLeave.remainingDays + l(' gün', ' days')
                : '—'}
            </Text>
            {annualLeave.status === 'blocked' ? (
              <Muted>{reason(annualLeave.reason)}</Muted>
            ) : null}
            <Muted>{view.report.asOf}</Muted>
          </Panel>
          <Panel>
            <Heading>{l('Tahmini brüt kıdem tazminatı', 'Estimated gross severance')}</Heading>
            <Text style={{ color: c.text, fontSize: 24, fontWeight: '700' }}>
              {severance.status === 'estimated' ? money(severance.grossMinorUnits) : '—'}
            </Text>
            {severance.status !== 'estimated' ? (
              <Muted>{reason(severance.reason)}</Muted>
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

export function SimpleEarningsContent({
  date,
  onLegacy,
}: {
  date: string;
  onLegacy: () => void;
}) {
  const { l } = useCopy();
  const { state, refresh } = useSimpleEarningsView(date);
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
        <SetupForm date={date} onSaved={refresh} />
      ) : (
        <Summary view={state.view} />
      )}
      <Panel>
        <Muted>
          {l(
            'Önceki kazanç ve çalışma kayıtların korunur. Eski raporlar ayrı hesaplanır; yeni tahmine eklenmez.',
            'Your previous earnings and work records are retained. Legacy reports are separate and are not added to the new estimate.',
          )}
        </Muted>
        <Action
          label={l('Eski kazanç raporları', 'Legacy earnings reports')}
          onPress={onLegacy}
        />
      </Panel>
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
