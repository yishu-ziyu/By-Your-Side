// WHY: 侧栏按会话累积的草稿、指纹与结果缓存若不封顶，频繁切会话会把附件与元信息长期留在堆里；LRU 在超限时按最久未用淘汰并触发资源释放。
export class LruMap<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(
    private readonly maxSize: number,
    private readonly onEvict?: (key: K, value: V) => void,
    private readonly canEvict?: (key: K, value: V) => boolean,
  ) {
    if (!Number.isInteger(maxSize) || maxSize <= 0) throw new RangeError("LruMap maxSize must be a positive integer");
  }

  get size(): number { return this.entries.size; }

  has(key: K): boolean { return this.entries.has(key); }

  peek(key: K): V | undefined { return this.entries.get(key); }

  get(key: K): V | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key)!;
    this.entries.delete(key);
    this.entries.set(key, value);

    return value;
  }

  set(key: K, value: V): this {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    this.trim();

    return this;
  }

  delete(key: K): boolean { return this.entries.delete(key); }

  clear(): void { this.entries.clear(); }

  keys(): IterableIterator<K> { return this.entries.keys(); }

  values(): IterableIterator<V> { return this.entries.values(); }

  [Symbol.iterator](): IterableIterator<[K, V]> { return this.entries[Symbol.iterator](); }

  trim(): void {
    if (this.entries.size <= this.maxSize) return;
    for (const [key, value] of [...this.entries]) {
      if (this.entries.size <= this.maxSize) break;
      if (this.canEvict && !this.canEvict(key, value)) continue;
      this.entries.delete(key);
      this.onEvict?.(key, value);
    }
  }
}
