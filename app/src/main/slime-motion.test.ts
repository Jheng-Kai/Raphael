import { expect, test } from 'vitest';
import { CEL_COLUMNS, CEL_RATE, LOOPS, MAX_CELS, celCount, celPlace, eyeLaps, loopState, sample } from './slime-motion';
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
  expect(celCount('working')).toBe(24);
  expect(celCount('computer')).toBe(48);
  expect(celCount('blocked')).toBe(48);
  for (const state of Object.keys(LOOPS) as (keyof typeof LOOPS)[]) {
    const cels = celCount(state);
    expect(cels, state).toBeLessThanOrEqual(MAX_CELS);
    if (cels < MAX_CELS) expect(cels / LOOPS[state].body, state).toBeGreaterThanOrEqual(CEL_RATE);
    expect(eyeLaps(state), state).toBe(state === 'computer' ? 2 : 1);
  }
  expect(loopState('thinking')).toBe(false);
});

test('a sheet is walked there and back, so the next cel is always one step away and no step has to happen together with another', () => {
  for (const state of Object.keys(LOOPS) as (keyof typeof LOOPS)[]) {
    const cels = celCount(state), places = Array.from({ length: cels }, (_, index) => celPlace(index));
    expect(new Set(places.map(String)).size, state).toBe(cels);
    expect(cels % (2 * CEL_COLUMNS), state).toBe(0);
    places.forEach(([column, row], index) => {
      const [nextColumn, nextRow] = places[(index + 1) % cels]!;
      expect(Math.abs(nextColumn - column) + (nextRow === row ? 0 : 1), `${state} cel ${index}`).toBe(1);
    });
  }
});
