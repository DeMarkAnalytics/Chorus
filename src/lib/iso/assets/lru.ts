/** Insertion-ordered map capped at `cap` entries; a hit moves the entry to the newest slot, a full set drops the oldest. */
export class Lru<V> {
  private readonly map = new Map<string, V>();

  constructor(private readonly cap: number) {}

  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }

  set(key: string, value: V): V {
    if (this.map.size >= this.cap) this.map.delete(this.map.keys().next().value as string);
    this.map.set(key, value);
    return value;
  }

  get size(): number {
    return this.map.size;
  }
}
