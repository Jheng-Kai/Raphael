export function windowVisible(): boolean { return typeof document === "undefined" || !document.hidden; }

export function visibilityGate(refresh: () => void, active: () => boolean = () => true, resume: () => void = refresh): { run(): void; stop(): void } {
  if (typeof document === "undefined") return { run: () => { if (active()) refresh(); }, stop: () => {} };
  let visible = windowVisible();
  const run = (): void => { if (windowVisible() && active()) refresh(); };
  const changed = (): void => {
    const next = windowVisible(), resumed = next && !visible;
    visible = next;
    if (resumed && active()) resume();
  };
  document.addEventListener("visibilitychange", changed);
  return { run, stop: () => document.removeEventListener("visibilitychange", changed) };
}

export function watchWindowVisibility(): () => void {
  const sync = (): void => { document.documentElement.toggleAttribute("data-window-hidden", !windowVisible()); };
  sync();
  document.addEventListener("visibilitychange", sync);
  return () => document.removeEventListener("visibilitychange", sync);
}
