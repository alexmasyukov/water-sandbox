import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { NX, NZ, DX, LZ, XMIN, ZMIN, SIM_DT, SUN_DIR, SUN_COLOR, FOG_COLOR, NWAVES } from './config.js';
import { buildTerrainData, buildTerrainMeshes, buildBreakwaterMeshes, makeTerrainMaterial, baseHeight, shoreX } from './terrain.js';
import { WaterSim } from './sim.js';
import { buildWater } from './water.js';
import { Physics, WaterField } from './physics.js';
import { Spray } from './spray.js';

const $ = (id) => document.getElementById(id);
const fail = (msg) => { const e = $('err'); e.style.display = 'flex'; e.textContent = msg; throw new Error(msg); };

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
if (!renderer.capabilities.isWebGL2 || !renderer.extensions.has('EXT_color_buffer_float')) fail('Нужен WebGL2 с поддержкой float-текстур (EXT_color_buffer_float).');
renderer.extensions.get('OES_texture_float_linear');
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(FOG_COLOR, 0.0012);
const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 7000);
camera.position.set(2, 9.5, 37);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(-9, 0.5, 0);
controls.enableDamping = true;
controls.maxPolarAngle = 1.53;
controls.minDistance = 3;
controls.maxDistance = 160;

const sun = new THREE.DirectionalLight(SUN_COLOR, 3.2);
sun.position.copy(SUN_DIR).multiplyScalar(140).add(new THREE.Vector3(-10, 0, 0));
sun.target.position.set(-10, 0, 0);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 10, far: 300 });
sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.05;
scene.add(sun, sun.target, new THREE.HemisphereLight(0xcfe2ff, 0xb09a78, 1.6));

// --- мир ---
const B = buildTerrainData();
const sim = new WaterSim(renderer, B);
const wind = { x: 0, z: 0 };
const shared = {
  sunDir: { value: SUN_DIR }, sunColor: { value: SUN_COLOR }, fogColor: { value: FOG_COLOR },
  time: { value: 0 }, windVec: { value: new THREE.Vector2() },
};
const terrainUniforms = { tS: { value: null }, tWet: { value: null }, dom: sim.uniforms.dom, time: shared.time, sunDir: shared.sunDir };
scene.add(buildTerrainMeshes(makeTerrainMaterial(terrainUniforms)), buildBreakwaterMeshes());
const W = buildWater(sim, shared);
scene.add(W.sky, W.far, W.water);

const field = new WaterField(sim);
const physics = new Physics(scene, field);
const spray = new Spray(scene);

const rnd = (a, b) => a + Math.random() * (b - a);
const randQuat = (tilt = 1) => new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd(-3, 3) * tilt, rnd(0, 6.28), rnd(-3, 3) * tilt));
const ground = (x, z) => Math.max(baseHeight(x, z), 0);

function populate() {
  // большие бетонные кубы на кромке берега
  for (const z of [-28, -23, -9, -4.5, 1, 6.5, 11, 23, 27.5]) {
    const s = rnd(1.6, 2.6), x = shoreX(z) + rnd(-1.5, 3);
    physics.add('concrete', [s, s, s], { x, y: baseHeight(x, z) + s * 0.75, z }, randQuat(0.06));
  }
  for (const [dx, z, r] of [[-4, -19.5, 0.8], [1, 13, 1.0], [-2.5, 20.5, 0.55], [2, -11, 0.65]]) {
    const x = shoreX(z) + dx;
    physics.add('stone', r, { x, y: baseHeight(x, z) + r + 0.2, z });
  }
  for (const [dx, z, r] of [[-6, -6, 0.5], [-8, 3, 0.75], [-5, 9, 0.35], [-9, 25, 0.6], [-7, -25, 0.9], [8, -4, 0.6], [14, 8, 0.45], [10, -22, 1.1], [18, 24, 0.7]]) {
    const x = shoreX(z) + dx;
    physics.add('ball', r, { x, y: ground(x, z) + r + 0.2, z }, randQuat());
  }
  for (const [dx, z, s] of [[9, 4, 1.1], [16, -7, 1.5], [12, 26, 0.9]]) {
    const x = shoreX(z) + dx;
    physics.add('crate', [s, s, s], { x, y: 0.5, z }, randQuat(0.1));
  }
  for (const [dx, z] of [[13, -25], [20, 12]]) {
    const x = shoreX(z) + dx;
    physics.add('log', [0.28, 3.4], { x, y: 0.4, z }, new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, rnd(0, 3))));
  }
}
populate();

// --- волны от ветра ---
const COMPS = [
  { l: 52, n: 0, w: 1.0 }, { l: 40, n: 1, w: 0.75 }, { l: 37, n: -1, w: 0.75 }, { l: 28, n: 0, w: 0.55 },
  { l: 19, n: 2, w: 0.36 }, { l: 17, n: -2, w: 0.36 }, { l: 11.5, n: 1, w: 0.2 }, { l: 9, n: -3, w: 0.16 },
].slice(0, NWAVES);
const ampTarget = new Float32Array(NWAVES);
const ui = { wind: 8, dir: 15, swell: 1, kind: 'concrete', size: 2, drop: 14, paused: false };
function updateWaveTargets() {
  const th = (ui.dir * Math.PI) / 180;
  wind.x = -Math.cos(th) * ui.wind; wind.z = Math.sin(th) * ui.wind;
  const atot = Math.min((0.08 + 0.05 * ui.wind + 0.0006 * ui.wind ** 2) * ui.swell, 1.15);
  let sum = 0;
  const wd = COMPS.map((c, i) => {
    const k = (2 * Math.PI) / c.l, kz = (2 * Math.PI * c.n) / LZ, kx = Math.sqrt(k * k - kz * kz);
    sim.waves[i].set(kx, kz, sim.c * k, sim.waves[i].w);
    const phi = Math.atan2(kz, kx);
    const v = c.w * Math.exp(-((phi + th) ** 2) / (2 * 0.45 ** 2));
    sum += v;
    return v;
  });
  wd.forEach((v, i) => (ampTarget[i] = (1.6 * atot * v) / sum));
}

// --- UI ---
const bind = (id, key, fmt) => {
  const el = $(id), out = $(id + 'V');
  const f = () => { ui[key] = el.type === 'range' ? +el.value : el.value; if (out) out.textContent = fmt(ui[key]); updateWaveTargets(); };
  el.addEventListener('input', f); f();
};
bind('wind', 'wind', (v) => v.toFixed(1) + ' м/с');
bind('dir', 'dir', (v) => (v > 0 ? '+' : '') + v + '°');
bind('swell', 'swell', (v) => '×' + v.toFixed(2));
bind('kind', 'kind', () => '');
bind('size', 'size', (v) => v.toFixed(1) + ' м');
bind('drop', 'drop', (v) => v + ' м');
for (let i = 0; i < NWAVES; i++) sim.waves[i].w = ampTarget[i];
$('pause').onclick = () => { ui.paused = !ui.paused; $('pause').textContent = ui.paused ? 'Продолжить' : 'Пауза'; };
$('clear').onclick = () => physics.clear(true);
$('reset').onclick = () => { physics.clear(false); sim.reset(); populate(); };

function dropAt(x, z) {
  const b = physics.bounds;
  x = Math.min(b.x1 - 3, Math.max(b.x0 + 2, x)); z = Math.min(b.z1 - 2, Math.max(b.z0 + 2, z));
  let kind = ui.kind, S = ui.size;
  if (kind === 'random') { kind = ['concrete', 'crate', 'ball', 'stone', 'log'][(Math.random() * 5) | 0]; S = rnd(0.8, 3); }
  const pos = { x, y: ground(x, z) + ui.drop, z };
  const size = { concrete: [S, S, S], crate: [S * 0.8, S * 0.8, S * 0.8], ball: S * 0.4, stone: S * 0.35, log: [S * 0.2, S * 1.8] }[kind];
  const o = physics.add(kind, size, pos, randQuat(kind === 'concrete' || kind === 'crate' ? 0.15 : 1), true);
  o.body.angularVelocity.set(rnd(-0.6, 0.6), rnd(-0.6, 0.6), rnd(-0.6, 0.6));
}
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3(), plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => { down = e.button === 0 ? [e.clientX, e.clientY] : null; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
  ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  if (ray.ray.intersectPlane(plane, hit)) dropAt(hit.x, hit.z);
});

// --- рендер-таргет для преломления ---
let sceneRT;
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  const pw = Math.floor(w * renderer.getPixelRatio()), ph = Math.floor(h * renderer.getPixelRatio());
  sceneRT?.dispose();
  sceneRT = new THREE.WebGLRenderTarget(pw, ph, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(pw, ph) });
  W.uniforms.res.value.set(pw, ph);
  W.uniforms.tScene.value = sceneRT.texture; W.uniforms.tDepth.value = sceneRT.depthTexture;
  W.uniforms.camNear.value = camera.near; W.uniforms.camFar.value = camera.far;
}
addEventListener('resize', resize);
resize();

// --- цикл ---
const clock = new THREE.Clock();
let simTime = 0, acc = 0, fpsS = 60, fpsT = 0;
const smp = {};
function frame() {
  requestAnimationFrame(frame);
  const rdt = clock.getDelta();
  const dt = Math.min(Math.max(rdt, 1 / 240), 1 / 30);
  fpsS += (1 / Math.max(rdt, 1e-3) - fpsS) * 0.05;
  if ((fpsT += rdt) > 0.5) { fpsT = 0; $('fps').textContent = `${fpsS.toFixed(0)} fps · тел: ${physics.bodies.length}`; }

  if (!ui.paused) {
    simTime += dt;
    const a = 1 - Math.exp(-dt * 0.6);
    for (let i = 0; i < NWAVES; i++) {
      const env = 0.8 + 0.2 * Math.sin(simTime * (0.05 + 0.013 * i) + i * 1.7);
      sim.waves[i].w += (ampTarget[i] * env - sim.waves[i].w) * a;
    }
    physics.step(dt, wind);
    const nb = physics.pack(sim.bodyData);
    acc += dt;
    const n = Math.min(Math.floor(acc / SIM_DT), 6);
    acc = Math.min(acc - n * SIM_DT, SIM_DT);
    sim.step(n, SIM_DT, simTime, nb, wind);
    if (n > 0) physics.commit();
    sim.readback(simTime);

    for (const e of physics.splashes) spray.splash(e);
    physics.splashes.length = 0;
    // брызги на обрушении волн и ударах о стенки
    if (sim.field.ready) {
      const cur = sim.field.cur;
      for (let t = 0; t < 320; t++) {
        const i = (Math.random() * (NX - 60)) | 0, j = (Math.random() * NZ) | 0, k = (j * NX + i) * 4;
        const sp = Math.hypot(cur[k + 1], cur[k + 2]);
        if (cur[k + 3] > 0.55 && sp > 2.2 && cur[k] > 0.12) {
          const x = XMIN + (i + 0.5) * DX, z = ZMIN + (j + 0.5) * DX;
          spray.emit(x, B[j * NX + i] + cur[k] + 0.05, z, cur[k + 1] * 0.7 + rnd(-0.6, 0.6), rnd(1, 2.2 + sp * 0.5), cur[k + 2] * 0.7 + rnd(-0.6, 0.6), rnd(0.6, 1.3));
        }
      }
    }
    spray.update(dt, wind);
  }

  shared.time.value = simTime;
  shared.windVec.value.set(wind.x, wind.z);
  W.uniforms.rippleAmp.value = 0.006 + 0.0026 * ui.wind;
  W.uniforms.tS.value = sim.texture;
  terrainUniforms.tS.value = sim.texture; terrainUniforms.tWet.value = sim.wetTexture;

  controls.update();
  if (camera.position.y < 0.9) camera.position.y = 0.9;

  renderer.shadowMap.needsUpdate = true;
  W.water.visible = false; spray.points.visible = false;
  renderer.setRenderTarget(sceneRT);
  renderer.render(scene, camera);
  W.water.visible = true; spray.points.visible = true;
  renderer.setRenderTarget(null);
  renderer.render(scene, camera);
}
frame();

window.__sea = { sim, physics, field, spray, ui, camera, controls, dropAt, renderer };
