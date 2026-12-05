// Test stand-in for the kit's compose.mjs: the recording becomes the finished MP4.
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('build', { recursive: true });
await copyFile('assets/video/recording.mp4', 'build/Review fixture.mp4');
console.log('Wrote build/Review fixture.mp4: 6.00s, 180 frames, -14.0 LUFS, in 1s');