import type { StageResult } from './types';

const MAX_CACHE_ENTRIES = 24;

class PipelineStageCache {
  private map = new Map<string, StageResult<unknown>>();

  public get<T>(key: string): StageResult<T> | null {
    const found = this.map.get(key);
    if (!found) return null;
    // Touch LRU order
    this.map.delete(key);
    this.map.set(key, found);
    return found as StageResult<T>;
  }

  public set<T>(key: string, value: StageResult<T>): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value as StageResult<unknown>);
  }

  public clear(): void {
    this.map.clear();
  }

  public size(): number {
    return this.map.size;
  }
}

export const pipelineCache = new PipelineStageCache();
