// Every caption on screen, in the order of the cut: when it comes on, how long it
// is up, and how many characters it has, against a reading pace of about 15
// characters a second. Reads build/info/<film>.json, which any render or sheet
// writes: node render.mjs --all --sheet, then node tools/pace.mjs.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEAD, PARTS } from '../film/edit.mjs';

const CPS = 15;
const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const stamp = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

let at = 0, short = 0;
for (const [i, part] of PARTS.entries()) {
  const length = (i === 0 ? LEAD : 0) + part.to - part.from;
  const file = join(here, 'build', 'info', `${part.film}.json`);
  if (part.film && !existsSync(file)) console.log(`${stamp(at)}  ${part.film}: not read yet (node render.mjs --all --sheet)`);
  else if (part.film) {
    for (const { from, to, text } of JSON.parse(readFileSync(file, 'utf8')).captions || []) {
      const up = Math.min(length, to ?? Infinity) - Math.max(0, from);
      const need = text.length / CPS;
      const flag = up + .02 < need ? `  SHORT by ${(need - up).toFixed(2)} s` : '';
      if (flag) short++;
      console.log(`${stamp(at + Math.max(0, from))}  ${up.toFixed(2).padStart(5)} s  ${String(text.length).padStart(3)} ch  ${(text.length / up).toFixed(1).padStart(4)} ch/s  ${part.film}: ${text}${flag}`);
    }
  }
  at += length;
}
console.log(`${stamp(at)} in all. ${short ? `${short} under ${CPS} characters a second.` : `Every caption has its time at ${CPS} characters a second.`}`);
