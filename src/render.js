import { DX, GX, GZ, LX, LZ, WATER_LEVEL, SPACING, SUN_DIR, terrainH } from './config.js';
import { ortho, lookAt, mul } from './math.js';

const MAX_INST = 96;
const R_DEPTH = 0.07, R_THICK = 0.085; // радиусы частиц при отрисовке, м
const THICK_K = ((SPACING * DX) ** 3 * 1.5) / (Math.PI * R_THICK * R_THICK); // вклад частицы в толщину, м

const CAM = /* wgsl */ `
struct Cam { viewProj: mat4x4f, view: mat4x4f, proj: mat4x4f, invVP: mat4x4f, lightVP: mat4x4f, camPos: vec4f, sunDir: vec4f, res: vec4f, misc: vec4f }
`;
const COMMON = /* wgsl */ `
fn hash21(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2f(1.0, 0.0)), u.x), mix(hash21(i + vec2f(0.0, 1.0)), hash21(i + vec2f(1.0, 1.0)), u.x), u.y);
}
fn fbm(p0: vec2f) -> f32 {
  var p = p0; var s = 0.0; var a = 0.5;
  for (var i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
const SUN_COL = vec3f(1.0, 0.93, 0.82);
fn sky(d: vec3f, sun: vec3f, disk: f32) -> vec3f {
  let h = max(d.y, 0.0);
  var c = mix(vec3f(0.66, 0.78, 0.9), vec3f(0.1, 0.27, 0.66), pow(h, 0.55));
  let s = max(dot(d, sun), 0.0);
  c += SUN_COL * (pow(s, 6.0) * 0.18 + pow(s, 60.0) * 0.5 + disk * smoothstep(0.9994, 0.9997, s) * 40.0);
  if (d.y > 0.02) {
    let cl = fbm(d.xz / (d.y + 0.08) * 0.7 + 3.0);
    c = mix(c, vec3f(0.97, 0.97, 1.0), smoothstep(0.55, 0.85, cl) * smoothstep(0.02, 0.2, d.y) * 0.7);
  }
  if (d.y < 0.0) { c = mix(c, vec3f(0.35, 0.4, 0.45), smoothstep(0.0, -0.15, d.y)); }
  return c;
}
`;

const MESH_WGSL = /* wgsl */ `
${CAM}
@group(0) @binding(0) var<uniform> cam: Cam;
@group(1) @binding(0) var shadowTex: texture_depth_2d;
@group(1) @binding(1) var shadowSamp: sampler_comparison;
${COMMON}
struct VO { @builtin(position) pos: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) lp: vec3f, @location(3) ln: vec3f, @location(4) color: vec4f }
@vertex fn vs(@location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) m0: vec4f, @location(3) m1: vec4f, @location(4) m2: vec4f, @location(5) m3: vec4f, @location(6) color: vec4f) -> VO {
  let m = mat4x4f(m0, m1, m2, m3);
  let sc = vec3f(length(m0.xyz), length(m1.xyz), length(m2.xyz));
  var o: VO;
  let wp = m * vec4f(pos, 1.0);
  o.pos = cam.viewProj * wp;
  o.wp = wp.xyz;
  o.n = normalize((m * vec4f(nrm / (sc * sc), 0.0)).xyz);
  o.lp = pos * sc; o.ln = nrm; o.color = color;
  return o;
}
fn shadow(wp: vec3f, n: vec3f) -> f32 {
  let lp = cam.lightVP * vec4f(wp + n * 0.03, 1.0);
  let uv = lp.xy * vec2f(0.5, -0.5) + 0.5;
  var s = 0.0;
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    s += textureSampleCompareLevel(shadowTex, shadowSamp, uv + vec2f(f32(x), f32(y)) / 2048.0, lp.z - 0.002);
  } }
  return s / 9.0;
}
@fragment fn fs(i: VO) -> @location(0) vec4f {
  let n = normalize(i.n);
  let mat = i32(i.color.w + 0.5);
  var alb = i.color.rgb;
  var spec = 0.0;
  if (mat == 0) { // песок
    let g = vnoise(i.wp.xz * 60.0) * 0.5 + vnoise(i.wp.xz * 9.0) * 0.5;
    alb = vec3f(0.83, 0.73, 0.54) * (0.82 + 0.3 * g);
    if (n.y < 0.5) { alb = vec3f(0.5, 0.4, 0.28) * (0.75 + 0.35 * vnoise(vec2f(i.wp.x + i.wp.z, i.wp.y * 14.0))); }
    let wet = smoothstep(${WATER_LEVEL + 0.1}, ${WATER_LEVEL - 0.02}, i.wp.y);
    alb *= mix(1.0, 0.55, wet); spec = wet * 0.25;
  } else if (mat == 1) { // бетон
    alb = vec3f(0.62, 0.62, 0.6) * (0.8 + 0.3 * vnoise(i.lp.xy * 22.0 + i.lp.z * 13.0) * vnoise(i.lp.zx * 5.0 + 3.0) + 0.1 * vnoise(i.lp.yz * 40.0));
  } else if (mat == 2) { // дерево
    let u = i.lp.x * 5.0 + i.lp.z * 5.0;
    let plank = fract(i.lp.y * 3.0 + 0.5);
    alb = vec3f(0.6, 0.4, 0.2) * (0.75 + 0.35 * vnoise(vec2f(u * 9.0, i.lp.y * 1.5))) * mix(0.55, 1.0, smoothstep(0.0, 0.06, plank) * smoothstep(1.0, 0.94, plank));
  } else if (mat == 3) { // надувной мяч
    let a = atan2(i.ln.z, i.ln.x) / 6.2832 + 0.5;
    let seg = i32(floor(a * 6.0));
    if (seg % 2 == 1) { alb = vec3f(0.96); }
    if (abs(i.ln.y) > 0.9) { alb = vec3f(0.96); }
    spec = 0.5;
  } else if (mat == 4) { // камень
    alb = vec3f(0.4, 0.4, 0.42) * (0.7 + 0.6 * vnoise(i.ln.xy * 9.0 + i.ln.z * 7.0));
  } else if (mat == 5) { alb = vec3f(0.2, 0.26, 0.32); spec = 0.3; }
  else { alb = vec3f(0.23, 0.26, 0.3) * (0.9 + 0.1 * vnoise(i.wp.xz * 2.0)); }
  let sun = cam.sunDir.xyz;
  let sh = shadow(i.wp, n);
  let ndl = max(dot(n, sun), 0.0);
  let amb = mix(vec3f(0.34, 0.3, 0.26), vec3f(0.5, 0.6, 0.78), n.y * 0.5 + 0.5);
  var col = alb * (SUN_COL * ndl * sh * 2.2 + amb * 0.6);
  let v = normalize(cam.camPos.xyz - i.wp);
  col += SUN_COL * spec * sh * pow(max(dot(n, normalize(v + sun)), 0.0), 60.0) * 2.0;
  return vec4f(col, 1.0);
}
`;

const SHADOW_WGSL = /* wgsl */ `
${CAM}
@group(0) @binding(0) var<uniform> cam: Cam;
@vertex fn vs(@location(0) pos: vec3f, @location(2) m0: vec4f, @location(3) m1: vec4f, @location(4) m2: vec4f, @location(5) m3: vec4f) -> @builtin(position) vec4f {
  return cam.lightVP * mat4x4f(m0, m1, m2, m3) * vec4f(pos, 1.0);
}
`;

const SKY_WGSL = /* wgsl */ `
${CAM}
@group(0) @binding(0) var<uniform> cam: Cam;
${COMMON}
struct VO { @builtin(position) pos: vec4f, @location(0) ndc: vec2f }
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var o: VO;
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u)) * 2.0 - 1.0;
  o.pos = vec4f(p, 1.0, 1.0); o.ndc = p;
  return o;
}
@fragment fn fs(i: VO) -> @location(0) vec4f {
  let w = cam.invVP * vec4f(i.ndc, 1.0, 1.0);
  let d = normalize(w.xyz / w.w - cam.camPos.xyz);
  return vec4f(sky(d, cam.sunDir.xyz, 1.0), 1.0);
}
`;

const PARTICLE_VS = /* wgsl */ `
${CAM}
struct Particle { pos: vec3f, foam: f32, vel: vec3f, rho: f32, c0: vec3f, c1: vec3f, c2: vec3f }
@group(0) @binding(0) var<uniform> cam: Cam;
@group(1) @binding(0) var<storage, read> P: array<Particle>;
@group(1) @binding(1) var sceneDepth: texture_depth_2d;
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) vc: vec3f, @location(2) foam: f32 }
fn particleVS(vi: u32, ii: u32, radius: f32) -> VO {
  var corners = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let c = corners[vi];
  let p = P[ii];
  let vc = (cam.view * vec4f(p.pos * ${DX}, 1.0)).xyz;
  var o: VO;
  o.pos = cam.proj * vec4f(vc + vec3f(c * radius, 0.0), 1.0);
  o.uv = c; o.vc = vc; o.foam = p.foam;
  return o;
}
`;

const FDEPTH_WGSL = /* wgsl */ `
${PARTICLE_VS}
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO { return particleVS(vi, ii, ${R_DEPTH}); }
struct FO { @location(0) d: f32, @builtin(frag_depth) depth: f32 }
@fragment fn fs(i: VO) -> FO {
  let r2 = dot(i.uv, i.uv);
  if (r2 > 1.0) { discard; }
  let vp = i.vc + vec3f(i.uv, sqrt(1.0 - r2)) * ${R_DEPTH};
  let clip = cam.proj * vec4f(vp, 1.0);
  let depth = clip.z / clip.w;
  if (depth > textureLoad(sceneDepth, vec2i(i.pos.xy), 0)) { discard; }
  var o: FO; o.d = -vp.z; o.depth = depth;
  return o;
}
`;

const FTHICK_WGSL = /* wgsl */ `
${PARTICLE_VS}
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO { return particleVS(vi, ii, ${R_THICK}); }
@fragment fn fs(i: VO) -> @location(0) vec4f {
  let r2 = dot(i.uv, i.uv);
  if (r2 > 1.0) { discard; }
  if (i.pos.z > textureLoad(sceneDepth, vec2i(i.pos.xy * 2.0), 0)) { discard; }
  let t = sqrt(1.0 - r2) * ${THICK_K};
  return vec4f(t, t * i.foam, 0.0, 0.0);
}
`;

const FS_TRI = /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((vi << 1u) & 2u), f32(vi & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
`;

const BLUR_WGSL = /* wgsl */ `
${CAM}
@group(0) @binding(0) var<uniform> cam: Cam;
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var<uniform> dir: vec4f;
${FS_TRI}
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) f32 {
  let pix = vec2i(fc.xy);
  let c = textureLoad(src, pix, 0).r;
  if (c > 1e5) { return c; }
  let R = clamp(0.1 * cam.proj[1][1] * cam.res.y * 0.5 / c, 1.0, 18.0);
  let n = i32(R);
  let sig = R * 0.5;
  var sum = 0.0; var ws = 0.0;
  for (var k = -n; k <= n; k++) {
    let s = textureLoad(src, pix + vec2i(dir.xy) * k, 0).r;
    if (s > 1e5) { continue; }
    let dd = (s - c) / 0.1;
    let w = exp(-f32(k * k) / (2.0 * sig * sig) - dd * dd);
    sum += s * w; ws += w;
  }
  return sum / ws;
}
`;

const COMPOSITE_WGSL = /* wgsl */ `
${CAM}
@group(0) @binding(0) var<uniform> cam: Cam;
@group(1) @binding(0) var sceneCol: texture_2d<f32>;
@group(1) @binding(1) var sceneDepth: texture_depth_2d;
@group(1) @binding(2) var fluidD: texture_2d<f32>;
@group(1) @binding(3) var thickTex: texture_2d<f32>;
@group(1) @binding(4) var lin: sampler;
${COMMON}
${FS_TRI}
fn vpos(pix: vec2i) -> vec3f {
  let d = textureLoad(fluidD, pix, 0).r;
  let ndc = vec2f((f32(pix.x) + 0.5) * cam.res.z * 2.0 - 1.0, 1.0 - (f32(pix.y) + 0.5) * cam.res.w * 2.0);
  return vec3f(ndc.x / cam.proj[0][0], ndc.y / cam.proj[1][1], -1.0) * d;
}
fn tonemap(x: vec3f) -> vec3f {
  let c = x * 0.5;
  return pow(clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
}
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let pix = vec2i(fc.xy);
  let uv = fc.xy * cam.res.zw;
  let scene = textureLoad(sceneCol, pix, 0).rgb;
  let d = textureLoad(fluidD, pix, 0).r;
  if (d > 1e5) { return vec4f(tonemap(scene), 1.0); }
  let p = vpos(pix);
  var dx = vpos(pix + vec2i(1, 0)) - p; let dx2 = p - vpos(pix - vec2i(1, 0));
  if (abs(dx2.z) < abs(dx.z)) { dx = dx2; }
  var dy = vpos(pix + vec2i(0, 1)) - p; let dy2 = p - vpos(pix - vec2i(0, 1));
  if (abs(dy2.z) < abs(dy.z)) { dy = dy2; }
  var nv = normalize(cross(dx, dy));
  if (nv.z < 0.0) { nv = -nv; }
  let vm = mat3x3f(cam.view[0].xyz, cam.view[1].xyz, cam.view[2].xyz);
  let N = normalize(transpose(vm) * nv);
  let wp = transpose(vm) * p + cam.camPos.xyz;
  let V = normalize(cam.camPos.xyz - wp);
  let sun = cam.sunDir.xyz;

  let th = textureSampleLevel(thickTex, lin, uv, 0.0);
  let t = th.r;
  // преломление
  let near = cam.misc.z; let far = cam.misc.w;
  var ruv = clamp(uv + nv.xy * vec2f(1.0, -1.0) * 0.07 * min(t * 2.0, 1.0) / (1.0 + 0.15 * d), vec2f(0.002), vec2f(0.998));
  let sd = textureLoad(sceneDepth, vec2i(ruv * cam.res.xy), 0);
  if (near * far / (far - sd * (far - near)) < d) { ruv = uv; }
  let back = textureLoad(sceneCol, vec2i(ruv * cam.res.xy), 0).rgb;
  let T = exp(-t * vec3f(1.5, 0.42, 0.3));
  let scatter = vec3f(0.02, 0.2, 0.27) * (0.5 + 0.6 * max(sun.y, 0.0));
  var col = back * T + scatter * (1.0 - exp(-t * 1.1));

  let ndv = max(dot(N, V), 0.0);
  let F = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  var R = reflect(-V, N);
  R.y = abs(R.y);
  col = mix(col, sky(R, sun, 0.0), F);
  let sdot = max(dot(R, sun), 0.0);
  col += SUN_COL * (pow(sdot, 500.0) * 30.0 + pow(sdot, 60.0) * 0.8);

  // пена
  let fr = clamp(th.g / (th.r + 1e-4), 0.0, 1.0);
  let fa = smoothstep(0.18, 0.7, fr);
  let foamCol = vec3f(0.92, 0.95, 0.97) * (0.4 + 0.75 * max(dot(N, sun), 0.0)) + vec3f(0.1, 0.13, 0.17);
  col = mix(col, foamCol, fa * 0.92);

  let a = clamp(t * 45.0, 0.0, 1.0);
  return vec4f(tonemap(mix(scene, col, a)), 1.0);
}
`;

// ---------- геометрия ----------
function cubeMesh() {
  const v = [], idx = [];
  const faces = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  for (const n of faces) {
    const a = [n[1], n[2], n[0]], b = [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]];
    const base = v.length / 6;
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) v.push(n[0] + a[0] * s + b[0] * t, n[1] + a[1] * s + b[1] * t, n[2] + a[2] * s + b[2] * t, ...n);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { v, idx };
}
function sphereMesh(nu = 32, nv = 20) {
  const v = [], idx = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const th = (j / nv) * Math.PI, ph = (i / nu) * 2 * Math.PI;
    const p = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
    v.push(...p, ...p);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  return { v, idx };
}
function cylMesh(n = 28) {
  const v = [], idx = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a);
    v.push(c, 1, s, c, 0, s, c, -1, s, c, 0, s);
  }
  for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  for (const y of [1, -1]) {
    const base = v.length / 6;
    v.push(0, y, 0, 0, y, 0);
    for (let i = 0; i <= n; i++) { const a = (i / n) * 2 * Math.PI; v.push(Math.cos(a), y, Math.sin(a), 0, y, 0); }
    for (let i = 0; i < n; i++) idx.push(base, base + 1 + i, base + 2 + i);
  }
  return { v, idx };
}
function terrainMesh() {
  const v = [], idx = [], nx = GX, nz = GZ, e = 0.04, bottom = -0.5;
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = i * DX, z = j * DX;
    const hx = terrainH(x + e, z) - terrainH(x - e, z), hz = terrainH(x, z + e) - terrainH(x, z - e);
    const l = Math.hypot(hx, 2 * e, hz);
    v.push(x, terrainH(x, z), z, -hx / l, (2 * e) / l, -hz / l);
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const skirt = (pts, n) => {
    for (let k = 0; k < pts.length - 1; k++) {
      const [x0, z0] = pts[k], [x1, z1] = pts[k + 1], base = v.length / 6;
      v.push(x0, terrainH(x0, z0), z0, ...n, x1, terrainH(x1, z1), z1, ...n, x1, bottom, z1, ...n, x0, bottom, z0, ...n);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  };
  const xs = Array.from({ length: nx + 1 }, (_, i) => i * DX), zs = Array.from({ length: nz + 1 }, (_, j) => j * DX);
  skirt(xs.map((x) => [x, LZ]), [0, 0, 1]); skirt(xs.map((x) => [x, 0]), [0, 0, -1]);
  skirt(zs.map((z) => [0, z]), [-1, 0, 0]); skirt(zs.map((z) => [LX, z]), [1, 0, 0]);
  return { v, idx };
}

export class Renderer {
  constructor(device, canvas, sim) {
    this.device = device; this.canvas = canvas; this.sim = sim;
    this.ctx = canvas.getContext('webgpu');
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device, format: this.format, alphaMode: 'opaque' });

    const mesh = (m) => {
      const vb = device.createBuffer({ size: m.v.length * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(vb, 0, new Float32Array(m.v));
      const ib = device.createBuffer({ size: m.idx.length * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(ib, 0, new Uint32Array(m.idx));
      return { vb, ib, count: m.idx.length };
    };
    this.meshes = { terrain: mesh(terrainMesh()), cube: mesh(cubeMesh()), sphere: mesh(sphereMesh()), cyl: mesh(cylMesh()) };
    this.instData = new Float32Array(MAX_INST * 20);
    this.instBuf = device.createBuffer({ size: this.instData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.camData = new Float32Array(96);
    this.camBuf = device.createBuffer({ size: 384, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.dirH = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.dirV = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.dirH, 0, new Float32Array([1, 0, 0, 0]));
    device.queue.writeBuffer(this.dirV, 0, new Float32Array([0, 1, 0, 0]));

    const vbuf = [
      { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] },
      { arrayStride: 80, stepMode: 'instance', attributes: [0, 1, 2, 3, 4].map((i) => ({ shaderLocation: 2 + i, offset: i * 16, format: 'float32x4' })) },
    ];
    const mod = (code) => device.createShaderModule({ code });
    const HDR = 'rgba16float';
    const meshMod = mod(MESH_WGSL), shMod = mod(SHADOW_WGSL), skyMod = mod(SKY_WGSL), fdMod = mod(FDEPTH_WGSL), ftMod = mod(FTHICK_WGSL), blMod = mod(BLUR_WGSL), coMod = mod(COMPOSITE_WGSL);
    this.pMesh = device.createRenderPipeline({
      layout: 'auto', vertex: { module: meshMod, entryPoint: 'vs', buffers: vbuf }, fragment: { module: meshMod, entryPoint: 'fs', targets: [{ format: HDR }] },
      primitive: { cullMode: 'none' }, depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.pShadow = device.createRenderPipeline({
      layout: 'auto', vertex: { module: shMod, entryPoint: 'vs', buffers: vbuf },
      primitive: { cullMode: 'none' }, depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2 },
    });
    this.pSky = device.createRenderPipeline({
      layout: 'auto', vertex: { module: skyMod, entryPoint: 'vs' }, fragment: { module: skyMod, entryPoint: 'fs', targets: [{ format: HDR }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less-equal' },
    });
    this.pFDepth = device.createRenderPipeline({
      layout: 'auto', vertex: { module: fdMod, entryPoint: 'vs' }, fragment: { module: fdMod, entryPoint: 'fs', targets: [{ format: 'r32float' }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.pFThick = device.createRenderPipeline({
      layout: 'auto', vertex: { module: ftMod, entryPoint: 'vs' },
      fragment: { module: ftMod, entryPoint: 'fs', targets: [{ format: HDR, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } }] },
    });
    this.pBlur = device.createRenderPipeline({ layout: 'auto', vertex: { module: blMod, entryPoint: 'vs' }, fragment: { module: blMod, entryPoint: 'fs', targets: [{ format: 'r32float' }] } });
    this.pComp = device.createRenderPipeline({ layout: 'auto', vertex: { module: coMod, entryPoint: 'vs' }, fragment: { module: coMod, entryPoint: 'fs', targets: [{ format: this.format }] } });

    this.shadowTex = device.createTexture({ size: [2048, 2048], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    this.shadowView = this.shadowTex.createView();
    this.linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    const cmpSamp = device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
    const cam = { buffer: this.camBuf };
    this.bg = (pipe, group, res) => device.createBindGroup({ layout: pipe.getBindGroupLayout(group), entries: res.map((r, binding) => ({ binding, resource: r })) });
    this.gMeshCam = this.bg(this.pMesh, 0, [cam]);
    this.gMeshSh = this.bg(this.pMesh, 1, [this.shadowView, cmpSamp]);
    this.gShadowCam = this.bg(this.pShadow, 0, [cam]);
    this.gSkyCam = this.bg(this.pSky, 0, [cam]);
    this.gFDCam = this.bg(this.pFDepth, 0, [cam]);
    this.gFTCam = this.bg(this.pFThick, 0, [cam]);
    this.gBlurCam = this.bg(this.pBlur, 0, [cam]);
    this.gCompCam = this.bg(this.pComp, 0, [cam]);

    const c = [LX / 2, 0.6, LZ / 2];
    const eye = [c[0] + SUN_DIR[0] * 20, c[1] + SUN_DIR[1] * 20, c[2] + SUN_DIR[2] * 20];
    this.lightVP = mul(ortho(-9.5, 9.5, -6, 6, 1, 45), lookAt(eye, c, [0, 1, 0]));
    this.w = 0; this.h = 0;
  }

  resize(w, h) {
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    this.canvas.width = w; this.canvas.height = h;
    const d = this.device, RA = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    for (const t of this.targets || []) t.destroy();
    const tex = (format, tw = w, th = h) => d.createTexture({ size: [tw, th], format, usage: RA });
    const sceneCol = tex('rgba16float'), sceneDepth = tex('depth32float'), fd0 = tex('r32float'), fd1 = tex('r32float'), fz = tex('depth32float');
    const thick = tex('rgba16float', Math.ceil(w / 2), Math.ceil(h / 2));
    this.targets = [sceneCol, sceneDepth, fd0, fd1, fz, thick];
    this.v = { sceneCol: sceneCol.createView(), sceneDepth: sceneDepth.createView(), fd0: fd0.createView(), fd1: fd1.createView(), fz: fz.createView(), thick: thick.createView() };
    const pb = { buffer: this.sim.particleBuf };
    this.gFD = this.bg(this.pFDepth, 1, [pb, this.v.sceneDepth]);
    this.gFT = this.bg(this.pFThick, 1, [pb, this.v.sceneDepth]);
    this.gBlurH = this.bg(this.pBlur, 1, [this.v.fd0, { buffer: this.dirH }]);
    this.gBlurV = this.bg(this.pBlur, 1, [this.v.fd1, { buffer: this.dirV }]);
    this.gComp = this.bg(this.pComp, 1, [this.v.sceneCol, this.v.sceneDepth, this.v.fd0, this.v.thick, this.linSamp]);
  }

  // camera: {view, proj, viewProj, invVP, pos, near, far}; inst: {data заполнена, terrain/cube/sphere/cyl: [first, count]}
  render(encoder, camera, inst, time) {
    const d = this.device, cd = this.camData;
    cd.set(camera.viewProj, 0); cd.set(camera.view, 16); cd.set(camera.proj, 32); cd.set(camera.invVP, 48); cd.set(this.lightVP, 64);
    cd.set([...camera.pos, 1, ...SUN_DIR, 0, this.w, this.h, 1 / this.w, 1 / this.h, time, 0, camera.near, camera.far], 80);
    d.queue.writeBuffer(this.camBuf, 0, cd);
    d.queue.writeBuffer(this.instBuf, 0, this.instData);
    const drawMeshes = (pass) => {
      pass.setVertexBuffer(1, this.instBuf);
      for (const k of ['terrain', 'cube', 'sphere', 'cyl']) {
        const [first, count] = inst[k];
        if (!count) continue;
        const m = this.meshes[k];
        pass.setVertexBuffer(0, m.vb); pass.setIndexBuffer(m.ib, 'uint32');
        pass.drawIndexed(m.count, count, 0, 0, first);
      }
    };
    let p = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: this.shadowView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
    p.setPipeline(this.pShadow); p.setBindGroup(0, this.gShadowCam); drawMeshes(p); p.end();

    p = encoder.beginRenderPass({
      colorAttachments: [{ view: this.v.sceneCol, clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.v.sceneDepth, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    p.setPipeline(this.pMesh); p.setBindGroup(0, this.gMeshCam); p.setBindGroup(1, this.gMeshSh); drawMeshes(p);
    p.setPipeline(this.pSky); p.setBindGroup(0, this.gSkyCam); p.draw(3);
    p.end();

    const np = this.sim.numParticles;
    p = encoder.beginRenderPass({
      colorAttachments: [{ view: this.v.fd0, clearValue: [1e6, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.v.fz, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    p.setPipeline(this.pFDepth); p.setBindGroup(0, this.gFDCam); p.setBindGroup(1, this.gFD); p.draw(6, np); p.end();

    p = encoder.beginRenderPass({ colorAttachments: [{ view: this.v.thick, clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }] });
    p.setPipeline(this.pFThick); p.setBindGroup(0, this.gFTCam); p.setBindGroup(1, this.gFT); p.draw(6, np); p.end();

    for (let i = 0; i < 2; i++)
      for (const [dst, g] of [[this.v.fd1, this.gBlurH], [this.v.fd0, this.gBlurV]]) {
        p = encoder.beginRenderPass({ colorAttachments: [{ view: dst, loadOp: 'clear', clearValue: [1e6, 0, 0, 0], storeOp: 'store' }] });
        p.setPipeline(this.pBlur); p.setBindGroup(0, this.gBlurCam); p.setBindGroup(1, g); p.draw(3); p.end();
      }

    p = encoder.beginRenderPass({ colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }] });
    p.setPipeline(this.pComp); p.setBindGroup(0, this.gCompCam); p.setBindGroup(1, this.gComp); p.draw(3); p.end();
  }
}
