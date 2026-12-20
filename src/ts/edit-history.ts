export class EditHistory<T> {
  private readonly maxEntries: number;
  private entries: T[] = [];
  private redoEntries: T[] = [];

  constructor(maxEntries = 100) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError("EditHistory maxEntries must be a positive integer.");
    }
    this.maxEntries = maxEntries;
  }

  get size(): number {
    return this.entries.length;
  }

  get redoSize(): number {
    return this.redoEntries.length;
  }

  get canUndo(): boolean {
    return this.entries.length > 0;
  }

  get canRedo(): boolean {
    return this.redoEntries.length > 0;
  }

  push(snapshot: T): void {
    this.entries.push(snapshot);
    this.redoEntries = [];
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
  }

  undo(currentSnapshot?: T): T | null {
    const previous = this.entries.pop();
    if (previous === undefined) return null;
    if (currentSnapshot !== undefined) {
      this.redoEntries.push(currentSnapshot);
    }
    return previous;
  }

  redo(currentSnapshot?: T): T | null {
    const next = this.redoEntries.pop();
    if (next === undefined) return null;
    if (currentSnapshot !== undefined) {
      this.entries.push(currentSnapshot);
      if (this.entries.length > this.maxEntries) {
        this.entries.shift();
      }
    }
    return next;
  }

  clear(): void {
    this.entries = [];
    this.redoEntries = [];
  }
}
