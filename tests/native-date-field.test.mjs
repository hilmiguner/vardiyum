import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  civilPickerDate,
  pickerInitialDate,
  pickerValue,
} from '../src/domain/native-date-field.ts';

test('native picker preserves civil dates including leap day and pre-1970 birthdays', () => {
  for (const value of ['1960-01-01', '2024-02-29', '2026-12-31']) {
    const date = civilPickerDate(value);
    assert.equal(pickerValue(date), value);
    assert.equal(date.getHours(), 12);
  }
  assert.throws(() => civilPickerDate('2026-02-29'));
});

test('legacy month selection normalizes the chosen date to the month or its first day', () => {
  const date = civilPickerDate('2026-12-27');
  assert.equal(pickerValue(date, 'month'), '2026-12');
  assert.equal(pickerValue(date, 'month_start'), '2026-12-01');
  assert.equal(pickerValue(pickerInitialDate('2026-12', 'month', '2026-11-01')), '2026-12-01');
});

test('empty or invalid date opens at a bounded fallback without saving a value', () => {
  for (const value of ['', '2026-02-30']) {
    assert.equal(
      pickerValue(pickerInitialDate(value, 'date', '2026-12-02', '2026-01-01', '2026-11-30')),
      '2026-11-30',
    );
  }
});

test('date entry points use the common native component', () => {
  for (const path of [
    'app/settings.tsx',
    'app/(tabs)/routines.tsx',
    'app/(tabs)/earnings.tsx',
    'components/actual-work-editor.tsx',
    'components/simple-earnings-panel.tsx',
  ]) {
    const source = readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
    assert.ok(source.includes('<NativeDateField'), path);
  }
});
