/** Choose a supported IANA device zone without overwriting a stored zone on failure. */
export function supportedDeviceTimeZone(
  ...candidates: readonly (string | null | undefined)[]
): string | null {
  for (const candidate of candidates) {
    if (!candidate || !/^[A-Za-z][A-Za-z0-9_.+-]*(?:\/[A-Za-z0-9_.+-]+)*$/.test(candidate))
      continue;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date(0));
      return candidate;
    } catch {
      // Unsupported or non-IANA value; try the next device source.
    }
  }
  return null;
}
