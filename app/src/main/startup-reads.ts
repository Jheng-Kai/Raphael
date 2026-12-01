export const QUIET_MS = 200;
export const GIVE_UP_MS = 60_000;

let gated = false;
let open = true;
let shown = false;
let answered = false;
let inFlight = 0;
let running = 0;
let quiet: ReturnType<typeof setTimeout> | undefined;
let giveUp: ReturnType<typeof setTimeout> | undefined;
let opening: (() => void) | null = null;
let gate: Promise<void> = Promise.resolve();
let tail: Promise<unknown> = Promise.resolve();

export function holdOptionalReads(): void {
  gated = true; open = false; shown = false; answered = false; inFlight = 0;
  clearTimeout(quiet); clearTimeout(giveUp);
  gate = new Promise<void>(resolve => { opening = resolve; });
}

export function firstViewShown(): void {
  if (!gated || open || shown) return;
  shown = true;
  giveUp = setTimeout(openGate, GIVE_UP_MS);
  arm();
}

export function trackCoreCall(call: Promise<unknown>): void {
  if (!gated || open) return;
  inFlight++;
  const done = (ok: boolean): void => { inFlight--; answered ||= ok; arm(); };
  call.then(() => done(true), () => done(false));
}

function arm(): void {
  clearTimeout(quiet);
  if (open || !shown || !answered || inFlight > 0) return;
  quiet = setTimeout(openGate, QUIET_MS);
}

function openGate(): void {
  if (open) return;
  open = true;
  clearTimeout(quiet); clearTimeout(giveUp);
  opening?.();
}

export const optionalReadsOpen = (): boolean => open;

export function optionalRead<T>(read: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    running++;
    try { return await read(); } finally { running--; }
  };
  if (open && running === 0) return run();
  const result = tail.then(() => gate).then(run);
  tail = result.then(() => undefined, () => undefined);
  return result;
}
