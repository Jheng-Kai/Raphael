const values = new Map<string, string>();
const users = new Map<string, Set<HTMLElement>>();

function write(el: HTMLElement, name: string, value: string | null | undefined): void {
  if (el.style.getPropertyValue(name) === (value ?? "")) return;
  if (value == null) el.style.removeProperty(name); else el.style.setProperty(name, value);
}

export function setLive(name: string, value: string | null): void {
  if (value === null) values.delete(name); else values.set(name, value);
  for (const el of users.get(name) ?? []) {
    if (!el.isConnected) { users.get(name)!.delete(el); continue; }
    write(el, name, value);
  }
}

export function useLive(name: string, el: HTMLElement | null | undefined): () => void {
  if (!el) return () => {};
  let set = users.get(name);
  if (!set) users.set(name, set = new Set());
  set.add(el);
  write(el, name, values.get(name));
  return () => { set.delete(el); };
}
