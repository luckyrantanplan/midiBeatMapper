export class EditHistory<T> {
  private readonly snapshots: T[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 100) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError("History capacity must be a positive integer.");
    }
    this.maxEntries = maxEntries;
  }

  get size(): number {
    return this.snapshots.length;
  }

  push(snapshot: T): void {
    this.snapshots.push(snapshot);
    if (this.snapshots.length > this.maxEntries) {
      this.snapshots.shift();
    }
  }

  undo(): T | null {
    return this.snapshots.pop() ?? null;
  }

  clear(): void {
    this.snapshots.length = 0;
  }
}
