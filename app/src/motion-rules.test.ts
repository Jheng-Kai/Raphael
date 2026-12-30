import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';

test('no card in a conversation glows or moves by itself, a question of a member included', () => {
  for (const file of ['card.css', 'agent.css', 'background-questions.css', 'members.css']) {
    const css = readFileSync(resolve(__dirname, 'main', file), 'utf8').replace(/\r\n/g, '\n');
    const cards = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => /(?:ask|bgq|conversation|connector)-card/.test(match[1]!));
    expect(cards.filter(match => /::(?:before|after)|glow/.test(match[0])).map(match => match[1]!.trim())).toEqual([]);
    expect(cards.filter(match => /animation[^;]*\binfinite\b/.test(match[2]!)).map(match => match[1]!.trim())).toEqual([]);
  }
  expect(readFileSync(resolve(__dirname, 'main/card.css'), 'utf8')).toMatch(/\.conversation-card\.connector-card \{[^}]*animation: none;/);
});

test('R-PERF-01: endless motion only changes compositable properties with the named large-avatar container exception', () => {
  const failures: string[] = [];
  const directory = resolve(__dirname, 'main');
  for (const file of readdirSync(directory).filter(file => file.endsWith('.css'))) {
    const css = readFileSync(resolve(directory, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const largeRanges = [...css.matchAll(/@container \(width > 72px\)\s*\{/g)].map(match => {
      let depth=1, end=match.index!+match[0].length;
      for (;end<css.length && depth;end++) { if(css[end]==='{')depth++;else if(css[end]==='}')depth--; }
      return [match.index!,end];
    });
    const frames = new Map([...css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map(match => [match[1], match[2]]));
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*\binfinite\b[^{}]*)\}/g)) {
      const [, selector, declaration] = match;
      if (/\[data-state="(?:idle|sleeping)"\]/.test(selector)) failures.push(`${file}: idle and sleeping must not loop`);
      if (/\.slime-(?:drop|thought|left|right|sweat|drip|bubble)\b/.test(selector)) failures.push(`${file}: droplets and bubbles must not exist`);
      const large = file === 'slime.css' && selector.includes('.slime[data-state=') && largeRanges.some(([start,end]) => match.index! >= start! && match.index! < end!);
      if (selector.includes('.slime') && !/^\s*\.slime-(?:turn|cels|sheet)\s*$|^\s*\.slime-dots > (?:i|:\S+)\s*$/.test(selector) && !large) failures.push(`${file}: SVG loop outside large-avatar-vector: ${selector.trim()}`);
      for (const [name, body] of frames) if (new RegExp(`\\b${name}\\b`).test(declaration)) {
        const names = [...body.matchAll(/([\w-]+)\s*:/g)].map(match => match[1]);
        if (!large && names.some(name => !['transform','opacity','translate','rotate','scale','animation-timing-function'].includes(name))) failures.push(`${file}: ${name}: ${names.join(', ')}`);
      }
    }
  }
  expect(failures).toEqual([]);
});
