/** UTF-8 byte count without allocating an encoded copy or relying on TextEncoder. */
export function utf8ByteLength(value: string): number {
  let size = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) size++;
    else if (code < 0x800) size += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('INVALID_UTF8_SURROGATE');
      size += 4;
    } else if (code >= 0xdc00 && code <= 0xdfff) throw new Error('INVALID_UTF8_SURROGATE');
    else size += 3;
  }
  return size;
}
