import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const screen = readFileSync(new URL('../src/app/(tabs)/earnings.tsx', import.meta.url), 'utf8');

test('MVP earnings no longer exposes the old profile revision dialog or payroll editor', () => {
  assert.ok(screen.includes('<SimpleEarningsContent'));
  assert.ok(!screen.includes('LegacyEarningsScreen'));
  assert.ok(!screen.includes('ProfileEditor'));
});
