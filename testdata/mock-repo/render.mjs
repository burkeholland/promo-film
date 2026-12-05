// Test stand-in for the kit's render.mjs: prints the same progress lines, draws nothing.
import { mkdir, writeFile } from 'node:fs/promises';
import { PARTS } from './film/edit.mjs';

const wait = ms => new Promise(done => setTimeout(done, ms));
await mkdir('build/films', { recursive: true });
for (const scene of new Set(PARTS.filter(part => part.film).map(part => part.film))) {
  for (let frame = 1; frame <= 6; frame += 1) {
    console.log(`${scene}: frame ${frame}/6  30.0 fps  about 1s left`);
    await wait(400);
  }
  await writeFile(`build/films/${scene}.txt`, 'stand-in');
  console.log(`${scene}: wrote build/films/${scene}.mp4 in 2s`);
}