const DOT = 2.25;
const HEIGHT = 16;
const PITCH = 5;
const PERIOD = 1000 * PITCH / 58;
const NOISE = 0.15;
const RISE = 450;
const FADE = 200;
const RADIUS = Math.floor(RISE / PERIOD) - 1;
const weights = Array.from({ length: 2 * RADIUS + 1 }, (_, i) => Math.exp(-0.5 * ((i - RADIUS) * PERIOD / 170) ** 2));
const total = weights.reduce((sum, w) => sum + w);

function unit(n: number): number {
  return Math.min(1, Math.max(0, n));
}

export function voiceLevel(value: number, previous: number, elapsed: number) {
  const measured = unit(value);
  const peak = Math.max(0.25, measured, previous * Math.exp(-elapsed / 3000));
  return { peak, level: unit((measured - NOISE) / ((1 - NOISE) * peak)) };
}

function smoothLevel(levels: ReadonlyMap<number, number>, index: number, latest: number, fraction: number): number {
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    const tick = index + i - RADIUS;
    if (tick > latest) break;
    sum += (levels.get(tick) ?? 0) * weights[i] * (tick === latest ? fraction : 1);
  }
  return unit(sum / total);
}

function swell(x: number, width: number, elapsed: number): number {
  const radius = Math.max(40, width * 0.26);
  const span = width + 2 * radius;
  const center = width + radius - (radius + elapsed / 1000 * 0.55 * span) % span;
  const distance = Math.abs(x - center) / radius;
  if (distance >= 1) return 0;
  return (HEIGHT * 0.42 - DOT) / (HEIGHT - DOT) * Math.cos(distance * Math.PI / 2) ** 2;
}

export function waveColumns(width: number, levels: ReadonlyMap<number, number>, elapsed: number, reduced = false, recognizing?: number) {
  const position = elapsed / PERIOD;
  const tick = Math.floor(position);
  const shift = reduced ? 0 : position - tick;
  const blend = recognizing === undefined ? 0 : reduced ? 1 : unit(recognizing / FADE);
  const columns = [];
  let previous = 0;
  for (let i = 0; ; i++) {
    const x = width - DOT / 2 - (i + shift) * PITCH;
    if (x <= 0) break;
    const age = (i + shift) * PERIOD;
    const rise = 1 - (1 - unit(age / RISE)) ** 2;
    const voice = blend === 1 ? 0 : smoothLevel(levels, tick - 1 - i, tick - 1, reduced ? 1 : shift);
    const listening = reduced ? voice : Math.min(previous + 0.22, voice * rise);
    previous = listening;
    const low = reduced || recognizing === undefined ? 0 : swell(x, width, recognizing);
    const strength = listening * (1 - blend) + low * blend;
    const right = (reduced ? 1 : unit(age / 120)) * (1 - blend) + unit((width - DOT / 2 - x) / 24) * blend;
    const opacity = (0.26 + 0.44 * strength) * unit(x / 24) * right;
    columns.push({ x, height: DOT + (HEIGHT - DOT) * strength, opacity });
  }
  return columns;
}

export function composerWave(canvas: HTMLCanvasElement) {
  const doc = canvas.ownerDocument, view = doc.defaultView!;
  const motion = view.matchMedia("(prefers-reduced-motion: reduce)");
  let running = false, since = 0, peak = 0, last = 0;
  let recognizing: number | undefined;
  let frame: number | undefined, timer: number | undefined;
  let resize: ResizeObserver | undefined;
  const levels = new Map<number, number>();

  function pause(): void {
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    if (timer !== undefined) view.clearTimeout(timer);
    frame = timer = undefined;
  }

  function paint(): void {
    pause();
    if (!running || doc.hidden) return;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const scale = view.devicePixelRatio || 1;
    const w = Math.round(width * scale), h = Math.round(height * scale);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const now = view.performance.now(), elapsed = now - since;
    const oldest = Math.floor(elapsed / PERIOD) - Math.ceil(width / PITCH) - RADIUS;
    for (const tick of levels.keys()) {
      if (tick >= oldest) break;
      levels.delete(tick);
    }
    context.setTransform(w / width, 0, 0, h / height, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = view.getComputedStyle(canvas).color;
    const processing = recognizing === undefined ? undefined : now - recognizing;
    for (const bar of waveColumns(width, levels, elapsed, motion.matches, processing)) {
      context.globalAlpha = bar.opacity;
      context.beginPath();
      context.roundRect(bar.x - DOT / 2, (height - bar.height) / 2, DOT, bar.height, DOT / 2);
      context.fill();
    }
    if (!motion.matches) frame = view.requestAnimationFrame(paint);
    else if (processing === undefined) timer = view.setTimeout(paint, Math.ceil(PERIOD - elapsed % PERIOD));
  }

  function reset(): void {
    levels.clear();
    peak = last = 0;
    since = view.performance.now();
    paint();
  }

  return {
    level(value: number) {
      if (!running || recognizing !== undefined || doc.hidden || !Number.isFinite(value)) return;
      const elapsed = view.performance.now() - since;
      const tick = Math.floor(elapsed / PERIOD);
      const scaled = voiceLevel(value, peak, elapsed - last);
      peak = scaled.peak;
      last = elapsed;
      levels.set(tick, Math.max(levels.get(tick) ?? 0, scaled.level));
    },
    show(visible: boolean, processing: boolean) {
      if (running === visible && (!running || (recognizing !== undefined) === processing)) return;
      recognizing = processing ? view.performance.now() : undefined;
      if (visible === running) {
        paint();
        return;
      }
      running = visible;
      if (running) {
        doc.addEventListener("visibilitychange", reset);
        view.addEventListener("resize", paint);
        motion.addEventListener("change", paint);
        if (typeof ResizeObserver === "function") {
          resize = new ResizeObserver(paint);
          resize.observe(canvas);
        }
      } else {
        doc.removeEventListener("visibilitychange", reset);
        view.removeEventListener("resize", paint);
        motion.removeEventListener("change", paint);
        resize?.disconnect();
        resize = undefined;
      }
      reset();
    },
  };
}
