export function sameWire(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>, keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.prototype.hasOwnProperty.call(right, key) && sameWire(left[key], right[key]));
}

export class ThreadRenderCache<Value = string, Key = string> {
  private readonly lines = new Map<Key, { source: unknown; dependencies: readonly unknown[]; value: Value }>();

  line(key: Key, source: unknown, dependencies: readonly unknown[], draw: () => Value): Value {
    const before = this.lines.get(key);
    if (before && dependencies.length === before.dependencies.length && dependencies.every((value, index) => value === before.dependencies[index]) &&
        (source === before.source || sameWire(source, before.source))) return before.value;
    const value = draw();
    this.lines.set(key, { source, dependencies, value });
    return value;
  }

  retain(keys: ReadonlySet<Key>): void { for (const key of this.lines.keys()) if (!keys.has(key)) this.lines.delete(key); }
  clear(): void { this.lines.clear(); }
}
