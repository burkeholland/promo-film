// "Organic Bloom", the placeholder every live image generation shows in the
// app: a dim dot grid hiding the GitHub mark, with waves on wandering,
// distorted fronts that light only the mark's dots as they pass. A port of
// imageGenerationMeshDotsModel.ts and imageGenerationMeshDotsRenderer.ts in the
// app's source, with the same numbers. The app steps the field forward as time
// passes; a film can be asked for any frame in any order, so here the whole run
// is stepped once at build time (from a seed, in place of Math.random) and
// pose(t) only reads it back. The pixels at t depend on nothing but t.
import { random } from './motion.mjs';
import { h, place, px } from './kit.mjs';

const DOT_DENSITY = 32;
const MIN_DOT_PITCH = 7;
const MARK_SCALE = 0.62;
const SIM_STEP_S = 1 / 60;
// The loading clock runs slower than real time; travel, pauses, light and
// drift slow together.
export const LOADING_PACE = 0.65;
const WAVE_LIFETIME_S = 14;
const SURFACE_LIFT = 0.42 * 0.85;
const GITHUB_MARK_SIZE = 24;
const GITHUB_MARK_PATH = 'M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943';
const TAU = Math.PI * 2;

const smoothstep = value => {
  const x = Math.max(0, Math.min(1, value));
  return x * x * (3 - 2 * x);
};
const clamp = (x, low, high) => Math.max(low, Math.min(high, x));

// Columns and rows that span the box at uniform spacing: 32 along the shorter
// side, or fewer once the pitch would drop below MIN_DOT_PITCH.
function dotGrid(width, height) {
  const spacing = Math.max(Math.max(1, Math.min(width, height)) / DOT_DENSITY, MIN_DOT_PITCH);
  return { columns: Math.max(2, Math.round(width / spacing)), rows: Math.max(2, Math.round(height / spacing)) };
}

function organicNoise(x, y, t) {
  return (Math.sin(x * 3.1 + t * 0.31 + Math.sin(y * 2.3 - t * 0.17) * 1.7)
    + Math.sin(y * 3.7 - t * 0.23 + Math.sin(x * 1.9 + t * 0.13) * 1.5)
    + Math.sin((x + y) * 2.2 + t * 0.19)) / 3;
}

function createBloomWave(time, rnd, { width, height }, previous, origin) {
  let x, y;
  if (origin) ({ x, y } = origin);
  else if (previous && rnd() < 0.35) {
    x = clamp(previous.x + (rnd() - 0.5) * 0.42, 0.16 * width, 0.84 * width);
    y = clamp(previous.y + (rnd() - 0.5) * 0.42, 0.16 * height, 0.84 * height);
  } else {
    x = (0.16 + rnd() * 0.68) * width;
    y = (0.16 + rnd() * 0.68) * height;
  }
  const wave = {
    t: time, x, y,
    speed: 0.22 * (0.94 + rnd() * 0.12),
    tail: 6 * (0.88 + rnd() * 0.24),
    phase: rnd() * TAU,
    rate: 0.7 + rnd() * 0.5,
    swell: 0.08,
    stretch: 1.02 + rnd() * 0.13,
    angle: rnd() * TAU,
    grain: 0.015,
  };
  const kind = rnd();
  const gap = kind < 0.15 ? 1.2 + rnd() * 0.4 : kind > 0.85 ? 3.2 + rnd() * 1.4 : 1.8 + rnd() * 1.4;
  return { wave, next: time + gap };
}

function bloomDistance(wave, x, y, jitter) {
  const ca = Math.cos(wave.angle), sa = Math.sin(wave.angle);
  const dx = x - wave.x, dy = y - wave.y;
  const distance = Math.hypot((dx * ca + dy * sa) / wave.stretch, (-dx * sa + dy * ca) * wave.stretch);
  const warp = 0.32 * organicNoise(x * 1.5, y * 1.5, wave.t + wave.phase * 4);
  return distance * (1 + warp) + jitter * wave.grain;
}
const bloomRadius = (wave, age) => wave.speed * (age + (wave.swell * (Math.sin(wave.phase + age * wave.rate) - Math.sin(wave.phase))) / wave.rate);
function bloomSurface(wave, age, distance) {
  const q = (bloomRadius(wave, age) - distance - 0.055) / 0.18;
  if (Math.abs(q) >= 4) return 0;
  return Math.cos(q * Math.PI) * Math.exp(-1.5 * q * q) * smoothstep(age / 0.8) * Math.exp(-age * 0.08);
}
const surfaceHeight = sum => Math.tanh(sum * 1.35);
const edgeTaper = (x, y, width, height) => smoothstep(Math.min(x, y, width - x, height - y) / 0.08);
function bloomLight(wave, age, distance) {
  const d = bloomRadius(wave, age) - distance;
  if (d <= 0) return 0;
  return Math.exp(-d * wave.tail) * smoothstep(d * 30) * Math.exp(-age * 0.15);
}
const driftX = (x, y, t, wobble) => wobble * (0.65 * Math.sin(x * 7 + t * 0.8 + Math.sin(y * 5 + t * 0.2)) + 0.35 * Math.sin(y * 8 - t * 0.4));
const driftY = (x, y, t, wobble) => wobble * (0.65 * Math.cos(y * 6 + t * 0.7 + Math.sin(x * 5 - t * 0.23)) + 0.35 * Math.cos(x * 7 + t * 0.35));

function layoutDots(width, height, rnd) {
  const side = Math.max(1, Math.min(width, height));
  const boxW = width / side, boxH = height / side;
  const probe = document.createElement('canvas').getContext('2d');
  const mark = new Path2D(GITHUB_MARK_PATH);
  const markX = (boxW - MARK_SCALE) / 2, markY = (boxH - MARK_SCALE) / 2;
  const unit = MARK_SCALE / GITHUB_MARK_SIZE;
  const inside = (x, y) => (probe.isPointInPath(mark, (x - markX) / unit, (y - markY) / unit) ? 1 : 0);
  const offset = 2.5 / side;
  const { columns, rows } = dotGrid(width, height);
  const spacing = Math.min(width / columns, height / rows);
  const dots = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const x = ((i + 0.5) / columns) * boxW, y = ((j + 0.5) / rows) * boxH;
      dots.push({
        x, y,
        jitter: rnd(),
        coverage: (inside(x, y) + inside(x + offset, y) + inside(x - offset, y) + inside(x, y + offset) + inside(x, y - offset)) / 5,
        liftScale: edgeTaper(x, y, boxW, boxH) * spacing * SURFACE_LIFT,
      });
    }
  }
  return { side, dots, grid: `${columns}x${rows}`, bounds: { width: boxW, height: boxH } };
}

// Steps the field from nothing through `seconds` of real time. Returns each
// dot's light and surface height after every step.
function simulate({ dots, bounds }, seconds, rnd) {
  const n = dots.length;
  const steps = Math.ceil(seconds * LOADING_PACE / SIM_STEP_S) + 2;
  const light = new Float32Array((steps + 1) * n), height = new Float32Array((steps + 1) * n);
  const waves = [];
  let nextWaveAt = 0;
  const add = time => {
    const previous = waves.at(-1);
    const origin = waves.length ? undefined : { x: (0.25 + rnd() * 0.5) * bounds.width, y: (0.25 + rnd() * 0.5) * bounds.height };
    const { wave, next } = createBloomWave(time, rnd, bounds, previous, origin);
    const surface = Float64Array.from(dots, dot => bloomDistance(wave, dot.x, dot.y, 0));
    wave.surface = surface;
    wave.light = Float64Array.from(dots, (dot, i) => surface[i] + dot.jitter * wave.grain);
    waves.push(wave);
    nextWaveAt = next;
  };
  add(0);
  for (let step = 1; step <= steps; step++) {
    const time = step * SIM_STEP_S;
    if (time >= nextWaveAt) add(time);
    while (waves.length && time - waves[0].t >= WAVE_LIFETIME_S) waves.shift();
    const before = (step - 1) * n, here = step * n;
    for (let i = 0; i < n; i++) {
      let raw = 0, surface = 0;
      for (const wave of waves) {
        const age = time - wave.t;
        raw = Math.max(raw, bloomLight(wave, age, wave.light[i]));
        surface += bloomSurface(wave, age, wave.surface[i]);
      }
      light[here + i] = light[before + i] + (raw - light[before + i]) * 0.18;
      height[here + i] = height[before + i] + (surfaceHeight(surface) - height[before + i]) * 0.18;
    }
  }
  return { steps, light, height };
}

// A field in a box w x h (parent px), drawn on its own canvas. `ink` is the
// theme's foreground (text-default). `seconds` is how much real time it has to
// cover and `lead` how many seconds it has already been running at t = 0, so
// the mark can be lit on a film's first frame. A box larger than the app ever
// draws one keeps the app's proportions with `size`: the field is laid out at
// size x size and drawn enlarged, so the dots grow with it.
export function buildMeshDots(parent, { x = 0, y = 0, w, h: height, seed = 1, ink = '#1f2328', seconds = 20, lead = 0, size, resolution = 3 }) {
  const rnd = random(seed * 7919 + 11);
  const zoom = size ? Math.min(w, height) / size : 1;
  const width = w / zoom, tall = height / zoom;
  const layout = layoutDots(width, tall, rnd);
  const run = simulate(layout, seconds + lead, rnd);
  const { dots, side } = layout;
  const n = dots.length;

  const canvas = place(h('canvas', 'meshdots', parent), x, y, w, height);
  canvas.width = Math.ceil(w * resolution);
  canvas.height = Math.ceil(height * resolution);
  canvas.style.width = px(w);
  canvas.style.height = px(height);
  const context = canvas.getContext('2d');
  context.setTransform(resolution * zoom, 0, 0, resolution * zoom, 0, 0);
  context.fillStyle = ink;

  let drawn = null;
  const pose = (t, opacity = 1) => {
    canvas.style.visibility = opacity > 0 ? 'inherit' : 'hidden';
    canvas.style.opacity = opacity;
    if (!(opacity > 0)) return;
    const clock = (Math.max(0, t) + lead) * LOADING_PACE;
    const position = clock / SIM_STEP_S;
    const step = Math.min(Math.floor(position), run.steps);
    const blend = Math.min(1, position - step);
    const key = position;
    if (drawn === key) return;
    drawn = key;
    const time = step * SIM_STEP_S;
    const here = step * n, before = Math.max(0, step - 1) * n;
    context.clearRect(0, 0, width, tall);
    for (let i = 0; i < n; i++) {
      const dot = dots[i];
      const light = run.light[here + i];
      const lit = light * dot.coverage, ambient = light * (1 - dot.coverage);
      const wobble = lit * 1.2 + ambient * 0.6;
      const lift = (run.height[before + i] + (run.height[here + i] - run.height[before + i]) * blend) * dot.liftScale;
      context.globalAlpha = Math.min(1, 0.18 + 0.82 * lit + 0.22 * ambient);
      context.beginPath();
      context.arc(
        dot.x * side + driftX(dot.x, dot.y, time, wobble) + lift * 0.26,
        dot.y * side + driftY(dot.x, dot.y, time, wobble) - lift * 0.966,
        1 + lit * 1.3 + ambient * 0.35,
        0,
        TAU,
      );
      context.fill();
    }
    context.globalAlpha = 1;
  };
  pose(0);
  // How much of the mark is lit at t (a sum over its dots): for picking a seed
  // whose waves are on screen when the film needs them.
  const litAt = t => {
    const step = Math.min(Math.floor((Math.max(0, t) + lead) * LOADING_PACE / SIM_STEP_S), run.steps);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += run.light[step * n + i] * dots[i].coverage;
    return sum;
  };
  return { canvas, pose, litAt, grid: layout.grid, marked: dots.filter(dot => dot.coverage > 0).length };
}
