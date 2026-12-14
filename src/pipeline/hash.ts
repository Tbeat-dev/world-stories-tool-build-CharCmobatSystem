/**
 * Deterministic fast FNV-1a 32-bit/64-bit hex hashes for artifact caching.
 */
export function hashBytes(data: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const step = bytes.length > 524_288 ? Math.floor(bytes.length / 131_072) : 1;
  for (let i = 0; i < bytes.length; i += step) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (b + (i & 0xff)) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const lenHex = bytes.length.toString(16);
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}_${lenHex}`;
}

export function hashString(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function hashStageInput(inputHash: string, params?: unknown): string {
  const paramStr = params ? JSON.stringify(params) : '';
  return `${inputHash}:${hashString(paramStr)}`;
}
