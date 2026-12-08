import assert from 'node:assert/strict';
import test from 'node:test';
import { supportedDeviceTimeZone } from '../src/domain/device-time-zone.ts';

test('native device zone wins over stale JavaScript zone', () => {
  assert.equal(supportedDeviceTimeZone('Europe/Istanbul', 'UTC'), 'Europe/Istanbul');
});

test('invalid native zone falls back only to a supported device zone', () => {
  assert.equal(supportedDeviceTimeZone('invalid/zone', 'Asia/Tokyo'), 'Asia/Tokyo');
  assert.equal(supportedDeviceTimeZone('GMT+1', null, undefined), null);
});
