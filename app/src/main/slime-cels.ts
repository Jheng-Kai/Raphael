import { EYES } from './slime-eyes';
import { CEL_COLUMNS, LOOPS, celCount, celPlace, eyeLaps, markLag, poseTransform, sample, type LoopState } from './slime-motion';

const FRAME = 138;
const cache = new Map<string, [string, string]>();
const BLINK_LOOKS = { open: 0, half: .085, shut: .09, wide: .124 };
const LAP_LOOKS = ['first', 'second'];
const bodyPose = (state: LoopState, phase: number): ReturnType<typeof sample> => {
  const pose = sample(`slime-${state}-body`, phase, LOOPS[state].ease);
  if (state === 'error') pose.scale = [1.08,.62];
  return pose;
};
const aboutBase = (pose: ReturnType<typeof sample>): string => `translate(50 86) ${poseTransform(pose)} translate(-50 -86)`;
function staticMarks(markup: string): string {
  const skipped: boolean[] = [];
  return markup.replace(/<\/?g\b[^>]*>/g, tag => {
    if(tag.startsWith('</'))return skipped.pop()?'':tag;
    const skip=/class="slime-(?:correction|counterturn)"/.test(tag);
    skipped.push(skip);return skip?'':tag;
  }).replace(/<g (class="slime-mark" style="[^"]*")><path (d="[^"]+" fill="[^"]+")\/><\/g>/g, '<path $1 $2/>');
}

export function motionStrips(state: LoopState, body: string, back = '', worn = ''): [string, string] {
  const key = `${state}|${back}|${worn}`;
  const cached = cache.get(key); if (cached) return cached;
  const drawing = staticMarks(`${back}<path class="slime-cel-body" d="${body}" fill="var(--slime-color)"/>${worn}`);
  const timing = LOOPS[state], blink = state === 'searching';
  const cels = celCount(state), rows = cels / CEL_COLUMNS, laps = eyeLaps(state);
  const turning = blink && /class="slime-mark"/.test(worn);
  const poses = Array.from({length:cels}, (_, index) => bodyPose(state,index/cels));
  const drawingAt = (index: number): string => {
    if (!turning) return drawing;
    const angle = sample(`slime-${state}-mark`, index / cels - markLag(state) / timing.body, timing.ease).rotate[0]!;
    return drawing.replace(/class="slime-mark" style="[^"]*--mark-give:([\d.]+)"/g,
      (mark, give) => worn.includes(mark) ? `${mark} transform="rotate(${angle*Number(give)})"` : mark);
  };
  const sheet = (cel: (index: number) => string): string => `<svg class="slime-cel-sheet" width="${FRAME*CEL_COLUMNS}" height="${FRAME*rows}" viewBox="-19 -12 ${FRAME*CEL_COLUMNS} ${FRAME*rows}">` +
    poses.map((pose, index) => {
      const [column, row] = celPlace(index);
      return `<g class="slime-cel" transform="translate(${column*FRAME} ${row*FRAME}) ${aboutBase(pose)}">${cel(index)}</g>`;
    }).join('') + '</svg>';
  const strip = (kind: string, sheets: string): string => `<span class="slime-loop slime-loop-${kind}" data-state="${state}"${kind === 'eyes' ? ` data-eyes="${state}"` : ''} style='--loop-body:${timing.body}s;--loop-rows:${rows}'><span class="slime-turn"><span class="slime-cels" data-rows="${rows}">${sheets}</span></span></span>`;
  const eyesAt = (lap: number, [sx, sy] = [1, 1]) => (index: number): string => {
    const gaze = sample(`slime-${state}-gaze`, (lap + index/cels) / laps, timing.gaze);
    if (state === 'blocked') gaze.translate = [0,-6];
    return `<path class="slime-cel-eye" d="${EYES[state].path}" fill="none" stroke="#fff" stroke-linecap="round" transform="${poseTransform(gaze)} translate(50 50) scale(${sx} ${sy}) translate(-50 -50)"/>`;
  };
  const look = (kind: string, drawn: string): string => `<span class="slime-sheet" data-look="${kind}">${drawn}</span>`;
  const eyes = blink ? Object.entries(BLINK_LOOKS).map(([kind, phase]) => look(kind, sheet(eyesAt(0, sample('slime-blink',phase).scale as [number, number])))).join('')
    : laps > 1 ? LAP_LOOKS.map((kind, lap) => look(kind, sheet(eyesAt(lap)))).join('')
    : sheet(eyesAt(0));
  const strips: [string,string] = [strip('body',sheet(drawingAt)),strip('eyes',eyes)];
  cache.set(key,strips); return strips;
}
