/**
 * Deterministic Mulberry32 PRNG for reproducible P6 pipeline tests.
 */
export interface SeededRng {
  (): number;
  next: () => number;
  range: (min: number, max: number) => number;
}

export function createSeededRng(seed = 20261209): SeededRng {
  let a = seed >>> 0;
  const next = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Object.assign(next, {
    next,
    range: (min: number, max: number) => min + (max - min) * next(),
  });
}

export function seededRange(rng: () => number, min: number, max: number): number {
  return min + (max - min) * rng();
}
