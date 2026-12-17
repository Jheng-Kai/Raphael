import { LOOPS, PROP_ROWS, celCount, eyeStyle, gazeRows, poseTransform, sample, type LoopState } from './slime-motion';

const FRAME = 138;
const cache = new Map<string, [string, string]>();
const blinkPoses = [0, .085, .09, .124].map(phase => sample('slime-blink',phase).scale);
const bodyPose = (state: LoopState, phase: number): ReturnType<typeof sample> => {
  const pose = sample(`slime-${state}-body`, phase, LOOPS[state].ease);
  if (state === 'error') pose.scale = [1.08,.62];
  return pose;
};
const aboutBase = (pose: ReturnType<typeof sample>): string => `translate(50 86) ${poseTransform(pose)} translate(-50 -86)`;
const fixed = (value: number): string => String(+value.toFixed(3));
function dropWithin(pose: ReturnType<typeof sample>, y: number): [number, number] {
  const angle = (pose.rotate[0] ?? 0) * Math.PI / 180;
  return [y * Math.sin(angle) / (pose.scale[0] ?? 1), y * Math.cos(angle) / (pose.scale[1] ?? pose.scale[0] ?? 1)];
}
function staticMarks(markup: string): string {
  const skipped: boolean[] = [];
  return markup.replace(/<\/?g\b[^>]*>/g, tag => {
    if(tag.startsWith('</'))return skipped.pop()?'':tag;
    const skip=/class="slime-(?:correction|counterturn)"/.test(tag);
    skipped.push(skip);return skip?'':tag;
  }).replace(/<g (class="slime-mark" style="[^"]*")><path (d="[^"]+" fill="[^"]+")\/><\/g>/g, '<path $1 $2/>');
}

export function motionStrips(state: LoopState, body: string, eyes: string, back = '', worn = ''): [string, string] {
  const key = `${state}|${back}|${worn}`;
  const cached = cache.get(key); if (cached) return cached;
  const drawing = staticMarks(`${back}<path class="slime-cel-body" d="${body}" fill="var(--slime-color)"/>${worn}`);
  const timing = LOOPS[state], blink = state === 'thinking' || state === 'searching';
  const cels = celCount(state), gazes = gazeRows(state);
  const independent = (state === 'thinking' || state === 'searching') && /class="slime-mark"/.test(worn);
  const propPeriod = state === 'thinking' ? 3.6 : timing.body;
  const propDelay = state === 'thinking' ? 140 : state === 'searching' ? 120 : 0;
  const poses = Array.from({length:cels}, (_, index) => bodyPose(state,index/cels));
  const drawingAt = (row: number): string => {
    if (!independent) return drawing;
    const angle = sample(`slime-${state}-mark`, row / PROP_ROWS, timing.ease).rotate[0]!;
    return drawing.replace(/class="slime-mark" style="[^"]*--mark-give:([\d.]+)"/g,
      (mark, give) => worn.includes(mark) ? `${mark} transform="rotate(${angle*Number(give)})"` : mark);
  };
  const strip = (kind: string, cells: string, height = FRAME): string => `<span class="slime-loop slime-loop-${kind}${blink ? ' has-blink' : ''}" data-state="${state}" style='--loop-body:${timing.body}s;--loop-eyes:${timing.eyes}s;--loop-props:${propPeriod}s;--loop-prop-delay:${propDelay}ms;--loop-cels:${cels};--loop-gaze:${gazes};--loop-prop-rows:${PROP_ROWS};--loop-rows:${gazes*(blink?4:1)};${eyeStyle(state)}'><span class="slime-cels">${kind === 'eyes' ? '<span class="slime-eye-cels"><span class="slime-blink-cels">' : independent ? '<span class="slime-prop-cels">' : ''}<svg width="${FRAME*cels}" height="${height}" viewBox="-19 -12 ${FRAME*cels} ${height}">${cells}</svg>${kind === 'eyes' ? '</span></span>' : independent ? '</span>' : ''}</span></span>`;
  const bodyCells = Array.from({length:independent ? PROP_ROWS : 1}, (_, row) => {
    const cel = drawingAt(row);
    return poses.map((pose, index) => `<g transform="translate(${index*FRAME} ${row*FRAME}) ${aboutBase(pose)}">${cel}</g>`).join('');
  }).join('');
  const looks = Array.from({length:gazes}, (_, gazeIndex) => {
    const gaze = sample(`slime-${state}-gaze`,gazeIndex/gazes,timing.gaze);
    if (state === 'blocked') gaze.translate = [0,-6];
    return poseTransform(gaze);
  });
  const origin = 50;
  const eyeCells = poses.map((pose, bodyIndex) => `<g class="slime-cel-pose" transform="translate(${bodyIndex*FRAME} 0) ${aboutBase(pose)}">` +
    looks.flatMap((look, gazeIndex) => (blink ? blinkPoses : [[1,1]]).map(([sx,sy], blinkIndex) => {
      const [x, y] = dropWithin(pose, (gazeIndex*(blink?4:1)+blinkIndex)*FRAME);
      const row = x || y ? ` style="--cel-row-x:${fixed(x)};--cel-row-y:${fixed(y)}"` : '';
      return `<path class="slime-cel-eye" d="${eyes}" fill="none" stroke="#fff" stroke-linecap="round" transform="${look} translate(50 ${origin}) scale(${sx} ${sy}) translate(-50 -${origin})"${row}/>`;
    })).join('') + '</g>').join('');
  const strips: [string,string] = [strip('body',bodyCells,FRAME*(independent?PROP_ROWS:1)),strip('eyes',eyeCells,FRAME*gazes*(blink?4:1))];
  cache.set(key,strips); return strips;
}
