import type { LandmarkOverrides } from './s4Landmarks';
import type {
  CapsuleOverrides,
  CharacterProfile,
  NormalizeOptions,
  QualityGrade,
  SkinOptions,
} from './types';

const STORAGE_PREFIX = 'bf_pipeline_profile_';
const MAX_CACHE_ITEMS = 12;
const MAX_ENTRY_BYTES = 64 * 1024;

export interface CachedPipelineConfig {
  version: 1;
  inputHash: string;
  updatedAt: string;
  modelName: string;
  normalizeOptions: NormalizeOptions;
  capsuleOverrides: CapsuleOverrides;
  landmarkOverrides: LandmarkOverrides;
  armsConfirmed: boolean;
  skinOptions: SkinOptions;
  grade?: QualityGrade;
  profileSummary?: Pick<
    CharacterProfile,
    'characterName' | 'heightMeters' | 'capsule' | 'skin' | 'grade'
  >;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function pruneOldCacheEntries(storage: Storage): void {
  const entries: { key: string; updatedAt: string }[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (!k || !k.startsWith(STORAGE_PREFIX)) continue;
    try {
      const raw = storage.getItem(k);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<CachedPipelineConfig>;
      entries.push({ key: k, updatedAt: parsed.updatedAt ?? '' });
    } catch {
      storage.removeItem(k);
    }
  }
  if (entries.length <= MAX_CACHE_ITEMS) return;
  entries.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  const toDelete = entries.length - MAX_CACHE_ITEMS;
  for (let i = 0; i < toDelete; i++) {
    storage.removeItem(entries[i].key);
  }
}

export function loadPipelineProfileCache(inputHash: string): CachedPipelineConfig | null {
  if (!inputHash) return null;
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${inputHash}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedPipelineConfig;
    if (parsed?.version !== 1 || parsed.inputHash !== inputHash) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function savePipelineProfileCache(entry: Omit<CachedPipelineConfig, 'version' | 'updatedAt'>): boolean {
  if (!entry.inputHash) return false;
  const storage = getStorage();
  if (!storage) return false;
  const payload: CachedPipelineConfig = {
    version: 1,
    updatedAt: new Date().toISOString(),
    ...entry,
  };
  try {
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_ENTRY_BYTES) {
      return false;
    }
    pruneOldCacheEntries(storage);
    storage.setItem(`${STORAGE_PREFIX}${entry.inputHash}`, serialized);
    return true;
  } catch {
    return false;
  }
}

export function clearPipelineProfileCache(inputHash: string): void {
  const storage = getStorage();
  if (!storage || !inputHash) return;
  try {
    storage.removeItem(`${STORAGE_PREFIX}${inputHash}`);
  } catch {
    // Ignore storage errors
  }
}
