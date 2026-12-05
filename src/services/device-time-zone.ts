import { getCalendars } from 'expo-localization';
import { supportedDeviceTimeZone } from '../domain/device-time-zone';

export function readDeviceTimeZone(): string | null {
  let nativeZone: string | null = null;
  try {
    nativeZone = getCalendars()[0]?.timeZone ?? null;
  } catch {
    // Native locale can be unavailable during startup.
  }
  return supportedDeviceTimeZone(nativeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
}
