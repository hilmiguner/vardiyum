import { useState } from 'react';
import { Modal, Platform, Pressable, Text, View } from 'react-native';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useTranslation } from 'react-i18next';

import {
  civilPickerDate,
  pickerInitialDate,
  pickerValue,
  type DateFieldMode,
} from '../domain/native-date-field';
import { localDateString } from '../domain/shift-engine';
import { usePalette } from '../theme/colors';
import { Action } from './ui';

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  mode?: DateFieldMode;
  minimum?: string;
  maximum?: string;
  initialDate?: string;
}

export function NativeDateField({
  label,
  value,
  onChange,
  mode = 'date',
  minimum,
  maximum,
  initialDate,
}: Props) {
  const { t, i18n } = useTranslation();
  const c = usePalette();
  const [pending, setPending] = useState<Date | null>(null);
  const locale = i18n.language.startsWith('tr') ? 'tr-TR' : 'en-US';
  const min = minimum ? civilPickerDate(minimum) : undefined;
  const max = maximum ? civilPickerDate(maximum) : undefined;
  const commit = (date: Date) => onChange(pickerValue(date, mode));
  const open = () => {
    const initial = pickerInitialDate(
      value,
      mode,
      initialDate ?? localDateString(),
      minimum,
      maximum,
    );
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        value: initial,
        mode: 'date',
        display: 'calendar',
        minimumDate: min,
        maximumDate: max,
        onValueChange: (_event, date) => commit(date),
      });
    } else {
      setPending(initial);
    }
  };
  const display = value
    ? new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'long',
        ...(mode === 'date' ? { day: 'numeric' } : {}),
      }).format(civilPickerDate(mode === 'month' ? value + '-01' : value))
    : t(mode === 'date' ? 'nativeChooseDate' : 'nativeChooseMonth');
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: c.text, fontSize: 16 }}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label + ': ' + display}
        onPress={open}
        style={{
          borderColor: c.border,
          borderWidth: 1,
          borderRadius: 12,
          padding: 14,
          minHeight: 48,
        }}
      >
        <Text style={{ color: c.text, fontSize: 16 }}>{display}</Text>
      </Pressable>
      {Platform.OS === 'ios' && pending ? (
        <Modal transparent animationType="fade" onRequestClose={() => setPending(null)}>
          <View
            style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 20 }}
          >
            <View style={{ backgroundColor: c.card, borderRadius: 20, padding: 16, gap: 12 }}>
              <Text style={{ color: c.text, fontWeight: '700', fontSize: 18 }}>{label}</Text>
              <DateTimePicker
                mode="date"
                display="spinner"
                value={pending}
                minimumDate={min}
                maximumDate={max}
                onValueChange={(_event, date) => setPending(date)}
              />
              <Action
                label={t('confirm')}
                onPress={() => {
                  commit(pending);
                  setPending(null);
                }}
              />
              <Action label={t('cancel')} onPress={() => setPending(null)} />
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}
