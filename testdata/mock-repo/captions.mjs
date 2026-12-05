// Test stand-in for the kit's captions.mjs.
import { mkdir, writeFile } from 'node:fs/promises';
import { NAME } from './film/edit.mjs';

await mkdir('build', { recursive: true });
await writeFile(`build/${NAME}.srt`, '1\r\n00:00:00,000 --> 00:00:02,000\r\nReview fixture\r\n');
console.log(`1 captions in build/${NAME}.srt`);