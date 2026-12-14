import { DX, LX, LZ, WATER_LEVEL, SUB_DT, PADDLE_X, PADDLE_HALF, BREAKWATERS, terrainH, LY } from './config.js';
import { perspective, lookAt, mul, invert, compose, quatFromEuler, v3 } from './math.js';
import { FluidSim } from './sim.js';
import { Renderer } from './render.js';
import { Physics } from './physics.js';

const $ = (id) => document.getElementById(id);
const fail = (msg) => { const e = $('err'); e.style.display = 'flex'; e.textContent = msg; throw new Error(msg); };

if (!navigator.gpu) fail('Нужен браузер с WebGPU (свежий Chrome, Edge или Safari).');
const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
if (!adapter) fail('WebGPU-адаптер не найден.');
const device = await adapter.requestDevice();
device.addEventListener('uncapturederror', (e) => console.error('WebGPU:', e.error.message));

const canvas = $('c');
const sim = new FluidSim(device);
const renderer = new Renderer(device, canvas, sim);
const physics = new Physics();
sim.onForces = (a) => physics.setFluidInfo(a);

const rnd = (a, b) => a + Math.random() * (b - a);
const randQuat = (tilt = 1) => quatFromEuler(rnd(-3, 3) * tilt, rnd(0, 6.28), rnd(-3, 3) * tilt);
const BALL_COLORS = [[0.9, 0.15, 0.2], [0.1, 0.45, 0.9], [1.0, 0.55, 0.05], [0.15, 0.7, 0.35], [0.95, 0.8, 0.1]];

function populate() {
  // большие бетонные кубы на кромке берега
  for (const [x, z, s] of [[5.0, 0.45, 0.8], [5.3, 2.3, 0.95], [4.9, 3.3, 0.75], [5.5, 4.4, 0.9], [4.3, 2.9, 0.7]]) {
    physics.add('concrete', [s, s, s], { x, y: terrainH(x, z) + s * 0.6, z }, randQuat(0.05));
  }
  for (const [x, z, r] of [[4.2, 1.9, 0.3], [5.9, 3.5, 0.38], [3.6, 4.3, 0.24]]) physics.add('stone', r, { x, y: terrainH(x, z) + r + 0.05, z });
  for (const [x, z, r] of [[3.2, 1.0, 0.28], [2.6, 3.2, 0.36], [3.8, 4.6, 0.2], [7.5, 2.6, 0.3], [10.5, 1.2, 0.4], [11.5, 4.0, 0.25]]) {
    const o = physics.add('ball', r, { x, y: Math.max(terrainH(x, z), WATER_LEVEL) + r + 0.1, z }, randQuat());
    o.color = BALL_COLORS[(Math.random() * BALL_COLORS.length) | 0];
  }
  for (const [x, z, s] of [[8.2, 4.2, 0.5], [11.0, 2.6, 0.6]]) physics.add('crate', [s, s, s], { x, y: WATER_LEVEL + 0.3, z }, randQuat(0.1));
  physics.add('log', [0.14, 1.5], { x: 10.2, y: WATER_LEVEL + 0.2, z: 3.8 }, quatFromEuler(Math.PI / 2, 0, 0.6));
}
populate();

// ---------- UI ----------
const ui = { amp: 0.22, period: 1.9, wind: 6, dir: 0, kind: 'concrete', size: 0.9, drop: 5, paused: false };
const bind = (id, fmt) => {
  const el = $(id), out = $(id + 'V');
  const f = () => { ui[id] = el.type === 'range' ? +el.value : el.value; if (out) out.textContent = fmt(ui[id]); };
  el.addEventListener('input', f); f();
};
bind('amp', (v) => (v * 100).toFixed(0) + ' см');
bind('period', (v) => v.toFixed(2) + ' с');
bind('wind', (v) => v.toFixed(1) + ' м/с');
bind('dir', (v) => v + '°');
bind('kind', () => '');
bind('size', (v) => v.toFixed(2) + ' м');
bind('drop', (v) => v + ' м');
$('panelToggle').onclick = () => { const b = $('panelBody'); b.hidden = !b.hidden; $('panel').classList.toggle('open', !b.hidden); $('chev').textContent = b.hidden ? '▸' : '▾'; };
$('pause').onclick = () => { ui.paused = !ui.paused; $('pause').textContent = ui.paused ? 'Продолжить' : 'Пауза'; };
$('clear').onclick = () => physics.clear(true);
$('reset').onclick = () => { physics.clear(false); sim.reset(); populate(); paddle.phase = 0; paddle.amp = 0; };

// ---------- камера ----------
const cam = { target: [7.0, 0.7, LZ / 2], yaw: 0.08, pitch: 0.42, dist: 13.5, fov: (45 * Math.PI) / 180, near: 0.2, far: 300 };
function camera() {
  const cp = Math.cos(cam.pitch), eye = [cam.target[0] + Math.sin(cam.yaw) * cp * cam.dist, cam.target[1] + Math.sin(cam.pitch) * cam.dist, cam.target[2] + Math.cos(cam.yaw) * cp * cam.dist];
  const view = lookAt(eye, cam.target, [0, 1, 0]);
  const proj = perspective(cam.fov, canvas.width / canvas.height, cam.near, cam.far);
  const viewProj = mul(proj, view);
  return { view, proj, viewProj, invVP: invert(viewProj), pos: eye, near: cam.near, far: cam.far };
}
let drag = null, moved = 0;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, b: e.button }; moved = 0; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
  if (drag.b === 0 && !e.shiftKey) {
    cam.yaw -= dx * 0.005; cam.pitch = Math.min(1.5, Math.max(0.03, cam.pitch + dy * 0.005));
  } else {
    const c = camera(), v = c.view, k = cam.dist * 0.0012;
    const right = [v[0], v[4], v[8]], up = [v[1], v[5], v[9]];
    cam.target = v3.add(cam.target, v3.add(v3.scale(right, -dx * k), v3.scale(up, dy * k)));
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (drag && drag.b === 0 && moved < 5) click(e);
  drag = null;
});
canvas.addEventListener('wheel', (e) => { e.preventDefault(); cam.dist = Math.min(40, Math.max(2, cam.dist * Math.exp(e.deltaY * 0.001))); }, { passive: false });

function dropAt(x, z) {
  const b = physics.bounds;
  x = Math.min(b.x1 - 0.8, Math.max(b.x0 + 0.8, x)); z = Math.min(b.z1 - 0.8, Math.max(b.z0 + 0.8, z));
  let kind = ui.kind, S = ui.size;
  if (kind === 'random') { kind = ['concrete', 'crate', 'ball', 'stone', 'log'][(Math.random() * 5) | 0]; S = rnd(0.5, 1.2); }
  const size = { concrete: [S, S, S], crate: [S * 0.8, S * 0.8, S * 0.8], ball: S * 0.4, stone: S * 0.38, log: [Math.max(S * 0.17, 0.12), S * 1.6] }[kind];
  const o = physics.add(kind, size, { x, y: Math.max(terrainH(x, z), WATER_LEVEL) + ui.drop, z }, randQuat(kind === 'concrete' || kind === 'crate' ? 0.12 : 1), true);
  if (kind === 'ball') o.color = BALL_COLORS[(Math.random() * BALL_COLORS.length) | 0];
  o.body.angularVelocity.set(rnd(-0.5, 0.5), rnd(-0.5, 0.5), rnd(-0.5, 0.5));
}
function click(e) {
  const c = camera(), r = canvas.getBoundingClientRect();
  const nx = ((e.clientX - r.left) / r.width) * 2 - 1, ny = 1 - ((e.clientY - r.top) / r.height) * 2;
  const m = c.invVP, unp = (z) => { const w = m[3] * nx + m[7] * ny + m[11] * z + m[15]; return [(m[0] * nx + m[4] * ny + m[8] * z + m[12]) / w, (m[1] * nx + m[5] * ny + m[9] * z + m[13]) / w, (m[2] * nx + m[6] * ny + m[10] * z + m[14]) / w]; };
  const a = unp(0), d = v3.norm(v3.sub(unp(1), a));
  if (d[1] > -1e-3) return;
  const t = (WATER_LEVEL - a[1]) / d[1];
  dropAt(a[0] + d[0] * t, a[2] + d[2] * t);
}

// ---------- экземпляры мешей ----------
const I = { x: 0, y: 0, z: 0, w: 1 };
function buildInstances() {
  const d = renderer.instData;
  let n = 0;
  const put = (pos, q, scale, color, mat) => { compose(d, n * 20, pos, q, scale); d.set([color[0], color[1], color[2], mat], n * 20 + 16); n++; };
  const inst = {};
  inst.terrain = [n, 1]; put([0, 0, 0], I, [1, 1, 1], [1, 1, 1], 0);
  let first = n;
  put([LX / 2, -0.55, LZ / 2], I, [60, 0.05, 60], [1, 1, 1], 6);
  put([paddle.x, LY * 0.35, LZ / 2], I, [PADDLE_HALF, LY * 0.35 + 0.5, LZ / 2], [1, 1, 1], 5);
  for (const w of BREAKWATERS) put(w.c, quatFromEuler(0, -w.yaw, 0), w.h, [1, 1, 1], 1);
  const bodies = physics.bodies;
  for (const o of bodies) if (o.shape === 'box') put([o.body.position.x, o.body.position.y, o.body.position.z], o.body.quaternion, o.half, [1, 1, 1], o.mat);
  inst.cube = [first, n - first]; first = n;
  for (const o of bodies) if (o.shape === 'sphere') put([o.body.position.x, o.body.position.y, o.body.position.z], o.body.quaternion, o.half, o.color || [1, 1, 1], o.mat);
  inst.sphere = [first, n - first]; first = n;
  for (const o of bodies) if (o.shape === 'cyl') put([o.body.position.x, o.body.position.y, o.body.position.z], o.body.quaternion, o.half, [1, 1, 1], o.mat);
  inst.cyl = [first, n - first];
  return inst;
}

// ---------- цикл ----------
const paddle = { x: PADDLE_X, v: 0, phase: 0, amp: 0 };
let last = performance.now(), simTime = 0, fpsS = 60, fpsT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const rdt = Math.min((now - last) / 1000, 0.1); last = now;
  fpsS += (1 / Math.max(rdt, 1e-3) - fpsS) * 0.05;
  if ((fpsT += rdt) > 0.5) { fpsT = 0; $('fps').textContent = `${fpsS.toFixed(0)} fps · частиц: ${(sim.numParticles / 1000).toFixed(0)}k · тел: ${physics.bodies.length}`; }

  const dpr = Math.min(devicePixelRatio, 1.5);
  renderer.resize(Math.max(2, Math.floor(canvas.clientWidth * dpr)), Math.max(2, Math.floor(canvas.clientHeight * dpr)));

  const encoder = device.createCommandEncoder();
  const th = (ui.dir * Math.PI) / 180;
  const wind = { x: -Math.cos(th) * ui.wind, z: Math.sin(th) * ui.wind };
  if (!ui.paused) {
    const n = Math.max(1, Math.min(5, Math.round(rdt / SUB_DT)));
    const dt = n * SUB_DT;
    simTime += dt;
    // поршень-волнопродуктор
    paddle.amp += (ui.amp - paddle.amp) * Math.min(1, dt * 1.5);
    const w = (2 * Math.PI) / ui.period;
    paddle.phase += w * dt;
    paddle.x = PADDLE_X - paddle.amp * (1 - Math.cos(paddle.phase)) * 0.5;
    paddle.v = -paddle.amp * 0.5 * w * Math.sin(paddle.phase);
    physics.paddle.x = paddle.x; physics.paddle.v = paddle.v;

    physics.step(dt, wind);
    sim.setBodies(physics.pack(sim.bodyData));
    sim.step(encoder, n, SUB_DT, simTime, wind);
  }
  renderer.render(encoder, camera(), buildInstances(), simTime);
  device.queue.submit([encoder.finish()]);
  if (!ui.paused) sim.afterSubmit();
}
requestAnimationFrame(frame);

window.__pool = { sim, physics, renderer, ui, cam, dropAt, device };
