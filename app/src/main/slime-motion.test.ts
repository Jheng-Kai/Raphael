import { expect, test } from 'vitest';
import { CEL_RATE, GAZE_ROWS, LOOPS, MAX_CELS, MIN_CELS, PROP_ROWS, celCount, celsOf, gazeRows, loopState, sample } from './slime-motion';
import { EYES } from './slime-eyes';
import raw from './slime-motion-data';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionSource } from '../../scripts/slime-cels.mjs';

test('the loop reserve retains the body and accessory envelope at every sampled pose', () => {
  for (const state of Object.keys(LOOPS) as (keyof typeof LOOPS)[]) {
    for (let cel = 0; cel < celCount(state); cel++) {
      const pose = sample(`slime-${state}-body`, cel/celCount(state), LOOPS[state].ease);
      if (state === 'error') pose.scale = [1.08,.62];
      const angle = pose.rotate[0]! * Math.PI/180;
      for (const x of [-4,104]) for (const y of [0,96]) {
        const dx = (x-50)*pose.scale[0]!, dy = (y-86)*pose.scale[1]!;
        const drawnX = 50 + pose.translate[0]! + dx*Math.cos(angle) - dy*Math.sin(angle);
        const drawnY = 86 + pose.translate[1]! + dx*Math.sin(angle) + dy*Math.cos(angle);
        expect(drawnX, `${state}/${cel} x`).toBeGreaterThan(-19);
        expect(drawnX, `${state}/${cel} x`).toBeLessThan(119);
        expect(drawnY, `${state}/${cel} y`).toBeGreaterThan(-12);
        expect(drawnY, `${state}/${cel} y`).toBeLessThan(126);
      }
    }
  }
});

test('generated pose data matches the vector source of truth', () => {
  expect(raw).toBe(motionSource(readFileSync(resolve(__dirname,'slime.css'),'utf8')));
});

test('samples the original kneading boundaries without droplets or bubbles', () => {
  expect(raw).toContain('@keyframes slime-working-body');
  expect(sample('slime-working-body',0).scale).toEqual([1.14,.82]);
  expect(sample('slime-working-body',.18).scale[1]).toBeCloseTo(1.1,4);
  expect(raw).not.toMatch(/droplet|slime-sweat|slime-drip|slime-bubble|slime-sleeping-body/);
});

test('sleeping retains closed eyes without a sampled loop', () => {
  expect(loopState('sleeping')).toBe(false);
  expect(LOOPS).not.toHaveProperty('sleeping');
  expect(EYES.sleeping.path).toBe('M 38.51 50.31 Q 43 50 47.49 49.69 M 52.51 49.69 Q 57 50 61.49 50.31');
});

test('samples the segment easing instead of linearly flattening the approved poses', () => {
  const pose=sample('slime-working-body',.09);
  expect(pose.scale[1]).toBeGreaterThan(1.03);
  expect(pose.scale[1]).toBeLessThan(1.1);
  expect(sample('slime-searching-body',.54).rotate[0]).toBe(4);
});

test('the working poses retain the original 900ms knead without droplet tracks', () => {
  expect(LOOPS.working.body).toBe(.9);
  const cels = celCount('working');
  expect(new Set(Array.from({length:cels},(_,i)=>JSON.stringify(sample('slime-working-body',i/cels)))).size).toBeGreaterThan(12);
});

test('every loop carries cels for about 24 frames a second, within the strip limits', () => {
  expect(celCount('searching')).toBe(48);
  expect(celCount('waiting')).toBe(48);
  expect(celCount('error')).toBe(48);
  expect(celCount('working')).toBe(22);
  expect(celCount('computer')).toBe(41);
  expect(celCount('blocked')).toBe(43);
  for (const state of Object.keys(LOOPS) as (keyof typeof LOOPS)[]) {
    const cels = celCount(state);
    expect(cels, state).toBeGreaterThanOrEqual(MIN_CELS);
    expect(cels, state).toBeLessThanOrEqual(MAX_CELS);
    if (cels < MAX_CELS) expect(Math.abs(cels / LOOPS[state].body - CEL_RATE) * LOOPS[state].body, state).toBeLessThanOrEqual(.5);
    expect(celsOf(state, 'body'), state).toBe(cels);
    expect(celsOf(state, 'eyes'), state).toBe(gazeRows(state));
  }
  expect(celsOf('searching', 'mark')).toBe(PROP_ROWS);
  expect(celsOf('working', 'mark')).toBe(celCount('working'));
  expect(gazeRows('searching')).toBe(GAZE_ROWS);
  expect(loopState('thinking')).toBe(false);
  expect(gazeRows('working')).toBe(1);
});
