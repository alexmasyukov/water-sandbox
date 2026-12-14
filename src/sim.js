import { DX, GX, GY, GZ, WATER_LEVEL, SPACING, RHO0, MAX_PARTICLES, MAX_BODIES, PADDLE_X, PADDLE_HALF, BREAKWATERS, TERRAIN_WGSL, terrainH, PARTICLE_MASS } from './config.js';

// Жидкость: MLS-MPM (частицы + сетка). Все величины в шейдере — в ячейках сетки и секундах.
const C_SOUND = 12.0 / DX; // скорость звука, ячеек/с
const GAMMA = 3.0;
const STIFF = (C_SOUND * C_SOUND * RHO0) / GAMMA;
const FS = 65536.0; // фикс. точка для атомарного накопления на сетке

const WGSL = /* wgsl */ `
const GX: i32 = ${GX}; const GY: i32 = ${GY}; const GZ: i32 = ${GZ};
const DX: f32 = ${DX};
const RHO0: f32 = ${RHO0};
const STIFF: f32 = ${STIFF};
const GAMMA: f32 = ${GAMMA};
const GRAV: f32 = ${9.81 / DX};
const VISC: f32 = 0.12;
const FS: f32 = ${FS};

struct U { dt: f32, time: f32, numP: u32, numB: u32, wind: vec2f, windK: f32, pad: f32 }
struct Particle { pos: vec3f, foam: f32, vel: vec3f, rho: f32, c0: vec3f, c1: vec3f, c2: vec3f }
struct CellA { m: atomic<i32>, px: atomic<i32>, py: atomic<i32>, pz: atomic<i32> }
struct Body { r0: vec4f, r1: vec4f, r2: vec4f, pos: vec4f, half: vec4f, lin: vec4f, ang: vec4f }
struct BodyF { fx: atomic<i32>, fy: atomic<i32>, fz: atomic<i32>, n: atomic<i32>, tx: atomic<i32>, ty: atomic<i32>, tz: atomic<i32>, pad: i32 }

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> P: array<Particle>;
@group(0) @binding(2) var<storage, read_write> GA: array<CellA>;
@group(0) @binding(3) var<storage, read_write> GF: array<vec4f>;
@group(0) @binding(4) var<storage, read> B: array<Body>;
@group(0) @binding(5) var<storage, read_write> BF: array<BodyF>;

${TERRAIN_WGSL}

fn gidx(c: vec3i) -> u32 { return u32((c.x * GY + c.y) * GZ + c.z); }

fn terrainCells(p: vec3f) -> f32 { return terrainH(p.x * DX, p.z * DX) / DX; }
fn terrainN(p: vec3f) -> vec3f {
  let e = 0.5;
  let hx = terrainCells(p + vec3f(e, 0.0, 0.0)) - terrainCells(p - vec3f(e, 0.0, 0.0));
  let hz = terrainCells(p + vec3f(0.0, 0.0, e)) - terrainCells(p - vec3f(0.0, 0.0, e));
  return normalize(vec3f(-hx, 2.0 * e, -hz));
}

fn sdLocal(p: vec3f, half: vec3f, kind: f32) -> f32 {
  if (kind < 0.5) {
    let q = abs(p) - half;
    return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
  } else if (kind < 1.5) {
    return length(p) - half.x;
  }
  let d = vec2f(length(p.xz) - half.x, abs(p.y) - half.y);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}
// расстояние до тела и внешняя нормаль (мировые)
fn bodySD(b: Body, wp: vec3f, n: ptr<function, vec3f>) -> f32 {
  let rel = wp - b.pos.xyz;
  let lp = vec3f(dot(b.r0.xyz, rel), dot(b.r1.xyz, rel), dot(b.r2.xyz, rel));
  let k = b.pos.w;
  let d = sdLocal(lp, b.half.xyz, k);
  let e = 0.35;
  let g = vec3f(
    sdLocal(lp + vec3f(e, 0.0, 0.0), b.half.xyz, k) - sdLocal(lp - vec3f(e, 0.0, 0.0), b.half.xyz, k),
    sdLocal(lp + vec3f(0.0, e, 0.0), b.half.xyz, k) - sdLocal(lp - vec3f(0.0, e, 0.0), b.half.xyz, k),
    sdLocal(lp + vec3f(0.0, 0.0, e), b.half.xyz, k) - sdLocal(lp - vec3f(0.0, 0.0, e), b.half.xyz, k));
  let gl = g / max(length(g), 1e-5);
  *n = b.r0.xyz * gl.x + b.r1.xyz * gl.y + b.r2.xyz * gl.z;
  return d;
}

@compute @workgroup_size(64)
fn p2g1(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.numP) { return; }
  let p = P[id.x];
  let cell = vec3i(floor(p.pos));
  let d = p.pos - (vec3f(cell) + 0.5);
  var w = array<vec3f, 3>(0.5 * (0.5 - d) * (0.5 - d), 0.75 - d * d, 0.5 * (0.5 + d) * (0.5 + d));
  let C = mat3x3f(p.c0, p.c1, p.c2);
  for (var gx = 0; gx < 3; gx++) { for (var gy = 0; gy < 3; gy++) { for (var gz = 0; gz < 3; gz++) {
    let wt = w[gx].x * w[gy].y * w[gz].z;
    let cp = cell + vec3i(gx - 1, gy - 1, gz - 1);
    let cd = vec3f(cp) + 0.5 - p.pos;
    let mv = wt * (p.vel + C * cd);
    let i = gidx(cp);
    atomicAdd(&GA[i].m, i32(wt * FS));
    atomicAdd(&GA[i].px, i32(mv.x * FS));
    atomicAdd(&GA[i].py, i32(mv.y * FS));
    atomicAdd(&GA[i].pz, i32(mv.z * FS));
  } } }
}

@compute @workgroup_size(64)
fn p2g2(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.numP) { return; }
  let p = P[id.x];
  let cell = vec3i(floor(p.pos));
  let d = p.pos - (vec3f(cell) + 0.5);
  var w = array<vec3f, 3>(0.5 * (0.5 - d) * (0.5 - d), 0.75 - d * d, 0.5 * (0.5 + d) * (0.5 + d));
  var rho = 0.0;
  for (var gx = 0; gx < 3; gx++) { for (var gy = 0; gy < 3; gy++) { for (var gz = 0; gz < 3; gz++) {
    let wt = w[gx].x * w[gy].y * w[gz].z;
    rho += wt * f32(atomicLoad(&GA[gidx(cell + vec3i(gx - 1, gy - 1, gz - 1))].m)) / FS;
  } } }
  P[id.x].rho = rho;
  let vol = 1.0 / max(rho, 0.2);
  let pr = max(-0.1, STIFF * (pow(rho / RHO0, GAMMA) - 1.0));
  let C = mat3x3f(p.c0, p.c1, p.c2);
  var stress = VISC * (C + transpose(C));
  stress[0][0] -= pr; stress[1][1] -= pr; stress[2][2] -= pr;
  let term = stress * (-vol * 4.0 * u.dt);
  for (var gx = 0; gx < 3; gx++) { for (var gy = 0; gy < 3; gy++) { for (var gz = 0; gz < 3; gz++) {
    let wt = w[gx].x * w[gy].y * w[gz].z;
    let cp = cell + vec3i(gx - 1, gy - 1, gz - 1);
    let cd = vec3f(cp) + 0.5 - p.pos;
    let mv = term * (wt * cd);
    let i = gidx(cp);
    atomicAdd(&GA[i].px, i32(mv.x * FS));
    atomicAdd(&GA[i].py, i32(mv.y * FS));
    atomicAdd(&GA[i].pz, i32(mv.z * FS));
  } } }
}

@compute @workgroup_size(64)
fn grid(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(GX * GY * GZ)) { return; }
  let m = f32(atomicLoad(&GA[i].m)) / FS;
  if (m < 1e-4) { GF[i] = vec4f(0.0); return; }
  var v = vec3f(f32(atomicLoad(&GA[i].px)), f32(atomicLoad(&GA[i].py)), f32(atomicLoad(&GA[i].pz))) / (FS * m);
  v.y -= GRAV * u.dt;
  let ci = vec3i(i32(i) / (GY * GZ), (i32(i) / GZ) % GY, i32(i) % GZ);
  let wp = vec3f(ci) + 0.5;

  // твёрдые тела
  for (var b = 0u; b < u.numB; b++) {
    let body = B[b];
    let rel = wp - body.pos.xyz;
    if (dot(rel, rel) > body.half.w * body.half.w) { continue; }
    var n: vec3f;
    let sd = bodySD(body, wp, &n);
    if (sd >= 0.0 && sd < 2.0) {
      // оболочка вокруг тела: уровень воды и скорость потока для расчёта плавучести на CPU
      atomicAdd(&BF[b].tx, i32(m * 16.0));
      atomicAdd(&BF[b].fx, i32(m * v.x * 16.0)); atomicAdd(&BF[b].fy, i32(m * v.y * 16.0)); atomicAdd(&BF[b].fz, i32(m * v.z * 16.0));
      if (m > 0.7 * RHO0 && n.y < 0.5) { atomicMax(&BF[b].ty, i32(wp.y * 256.0)); atomicAdd(&BF[b].n, 1); }
    }
    if (sd < 0.0) {
      // вода не втекает в тело
      let vb = body.lin.xyz + cross(body.ang.xyz, rel);
      var vr = v - vb;
      let vn = dot(vr, n);
      if (vn < 0.0) { vr -= n * vn; }
      if (sd < -1.5) { vr = vec3f(0.0); }
      v = vb + vr * 0.98;
    }
  }

  // дно и берег: непротекание + трение о песок
  let th = terrainCells(wp);
  if (wp.y < th + 0.5) {
    if (wp.y < th - 1.5) { v = vec3f(0.0); }
    else {
      let n = terrainN(wp);
      let vn = dot(v, n);
      if (vn < 0.0) {
        let vt = v - n * vn;
        let l = length(vt);
        v = vt * max(0.0, 1.0 - 0.35 * (-vn) / max(l, 1e-4));
      }
      v *= 0.997;
    }
  }
  // стенки бассейна
  if (ci.x < 2) { v.x = max(v.x, 0.0); } if (ci.x > GX - 3) { v.x = min(v.x, 0.0); }
  if (ci.y < 2) { v.y = max(v.y, 0.0); } if (ci.y > GY - 3) { v.y = min(v.y, 0.0); }
  if (ci.z < 2) { v.z = max(v.z, 0.0); } if (ci.z > GZ - 3) { v.z = min(v.z, 0.0); }
  GF[i] = vec4f(v, m);
}

@compute @workgroup_size(64)
fn g2p(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.numP) { return; }
  var p = P[id.x];
  let cell = vec3i(floor(p.pos));
  let d = p.pos - (vec3f(cell) + 0.5);
  var w = array<vec3f, 3>(0.5 * (0.5 - d) * (0.5 - d), 0.75 - d * d, 0.5 * (0.5 + d) * (0.5 + d));
  var v = vec3f(0.0);
  var Bm = mat3x3f(vec3f(0.0), vec3f(0.0), vec3f(0.0));
  for (var gx = 0; gx < 3; gx++) { for (var gy = 0; gy < 3; gy++) { for (var gz = 0; gz < 3; gz++) {
    let wt = w[gx].x * w[gy].y * w[gz].z;
    let cp = cell + vec3i(gx - 1, gy - 1, gz - 1);
    let cd = vec3f(cp) + 0.5 - p.pos;
    let wv = GF[gidx(cp)].xyz * wt;
    v += wv;
    Bm += mat3x3f(wv * cd.x, wv * cd.y, wv * cd.z);
  } } }
  Bm = Bm * 4.0;

  // ветер действует на открытую поверхность и брызги
  let expo = 1.0 - smoothstep(0.35, 0.9, p.rho / RHO0);
  let dv = (u.wind - v.xz) * min(u.dt * u.windK * expo, 1.0);
  v.x += dv.x; v.z += dv.y;

  let sp = length(v);
  let vmax = 0.7 / u.dt;
  if (sp > vmax) { v *= vmax / sp; }
  var x = p.pos + v * u.dt;

  // страховка от проникновения: дно
  let th = terrainCells(x);
  if (x.y < th + 0.3) {
    let n = terrainN(x);
    x += n * (th + 0.3 - x.y) * n.y;
    let vn = dot(v, n);
    if (vn < 0.0) { v -= n * vn; }
  }
  // тела: выталкиваем частицы наружу
  for (var b = 0u; b < u.numB; b++) {
    let body = B[b];
    let rel = x - body.pos.xyz;
    if (dot(rel, rel) > body.half.w * body.half.w) { continue; }
    var n: vec3f;
    let sd = bodySD(body, x, &n);
    if (sd < 0.3) {
      x += n * min(0.3 - sd, 0.6);
      let vb = body.lin.xyz + cross(body.ang.xyz, rel);
      let vn = dot(v - vb, n);
      if (vn < 0.0) { v -= n * vn; }
    }
  }
  x = clamp(x, vec3f(2.0), vec3f(f32(GX) - 2.0, f32(GY) - 2.0, f32(GZ) - 2.0));

  // пена: брызги, быстрые и сильно перемешиваемые частицы
  let shear = length(Bm[0]) + length(Bm[1]) + length(Bm[2]);
  let tgt = max(max(smoothstep(0.5, 0.2, p.rho / RHO0), smoothstep(28.0, 60.0, sp)), smoothstep(14.0, 40.0, shear));
  p.foam = max(p.foam - u.dt * 0.55, tgt);
  p.pos = x; p.vel = v;
  p.c0 = Bm[0]; p.c1 = Bm[1]; p.c2 = Bm[2];
  P[id.x] = p;
}
`;

export class FluidSim {
  constructor(device) {
    this.device = device;
    const S = GPUBufferUsage.STORAGE, C = GPUBufferUsage.COPY_DST, CS = GPUBufferUsage.COPY_SRC;
    const cells = GX * GY * GZ;
    this.particleBuf = device.createBuffer({ size: MAX_PARTICLES * 80, usage: S | C });
    this.gridA = device.createBuffer({ size: cells * 16, usage: S | C });
    this.gridF = device.createBuffer({ size: cells * 16, usage: S });
    this.bodyBuf = device.createBuffer({ size: MAX_BODIES * 112, usage: S | C });
    this.bodyF = device.createBuffer({ size: MAX_BODIES * 32, usage: S | C | CS });
    this.uBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | C });
    this.staging = device.createBuffer({ size: MAX_BODIES * 32, usage: GPUBufferUsage.MAP_READ | C });
    this.bodyData = new Float32Array(MAX_BODIES * 28);
    this.uData = new ArrayBuffer(32);
    this.numBodies = 0;
    this.pending = false; this.needClear = true; this.accTime = 0;
    this.onForces = null;

    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const module = device.createShaderModule({ code: WGSL });
    const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const mk = (entryPoint) => device.createComputePipeline({ layout: pl, compute: { module, entryPoint } });
    this.pipes = { p2g1: mk('p2g1'), p2g2: mk('p2g2'), grid: mk('grid'), g2p: mk('g2p') };
    this.bind = device.createBindGroup({
      layout,
      entries: [this.uBuf, this.particleBuf, this.gridA, this.gridF, this.bodyBuf, this.bodyF].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    this.reset();
  }

  reset() {
    const sp = SPACING, data = new Float32Array(MAX_PARTICLES * 20);
    let n = 0;
    const inBreakwater = (x, y, z) => BREAKWATERS.some((w) => {
      const dx = x - w.c[0], dz = z - w.c[2], c = Math.cos(w.yaw), s = Math.sin(w.yaw);
      return Math.abs(dx * c + dz * s) < w.h[0] + 0.06 && Math.abs(-dx * s + dz * c) < w.h[2] + 0.06 && Math.abs(y - w.c[1]) < w.h[1] + 0.06;
    });
    const xMax = (PADDLE_X - PADDLE_HALF - 0.12) / DX;
    for (let x = 2.5; x < xMax && n < MAX_PARTICLES; x += sp)
      for (let z = 2.4; z < GZ - 2.4; z += sp) {
        const th = terrainH(x * DX, z * DX) / DX;
        for (let y = th + 0.45; y < WATER_LEVEL / DX; y += sp) {
          if (inBreakwater(x * DX, y * DX, z * DX) || n >= MAX_PARTICLES) continue;
          const k = n * 20, j = () => (Math.random() - 0.5) * 0.25;
          data[k] = x + j(); data[k + 1] = y + j(); data[k + 2] = z + j();
          n++;
        }
      }
    this.numParticles = n;
    this.device.queue.writeBuffer(this.particleBuf, 0, data, 0, n * 20);
    this.needClear = true; this.accTime = 0;
  }

  setBodies(count) {
    this.numBodies = count;
    this.device.queue.writeBuffer(this.bodyBuf, 0, this.bodyData, 0, Math.max(count, 1) * 28);
  }

  // n подшагов; wind — м/с
  step(encoder, n, dt, time, wind) {
    const dv = new DataView(this.uData);
    dv.setFloat32(0, dt, true); dv.setFloat32(4, time, true);
    dv.setUint32(8, this.numParticles, true); dv.setUint32(12, this.numBodies, true);
    dv.setFloat32(16, wind.x / DX, true); dv.setFloat32(20, wind.z / DX, true);
    dv.setFloat32(24, 0.05 + 0.035 * Math.hypot(wind.x, wind.z), true);
    this.device.queue.writeBuffer(this.uBuf, 0, this.uData);
    if (this.needClear) { encoder.clearBuffer(this.bodyF); this.needClear = false; this.accTime = 0; }
    const pg = Math.ceil(this.numParticles / 64), gg = Math.ceil((GX * GY * GZ) / 64);
    for (let i = 0; i < n; i++) {
      encoder.clearBuffer(this.gridA);
      const pass = encoder.beginComputePass();
      pass.setBindGroup(0, this.bind);
      pass.setPipeline(this.pipes.p2g1); pass.dispatchWorkgroups(pg);
      pass.setPipeline(this.pipes.p2g2); pass.dispatchWorkgroups(pg);
      pass.setPipeline(this.pipes.grid); pass.dispatchWorkgroups(gg);
      pass.setPipeline(this.pipes.g2p); pass.dispatchWorkgroups(pg);
      pass.end();
    }
    this.accTime += n * dt;
    if (!this.pending) {
      encoder.copyBufferToBuffer(this.bodyF, 0, this.staging, 0, MAX_BODIES * 32);
      this.copied = true; this.copiedTime = this.accTime;
      this.needClear = true;
    }
  }

  // вызвать после submit: читает накопленные импульсы воды на тела
  afterSubmit() {
    if (!this.copied) return;
    this.copied = false; this.pending = true;
    const T = this.copiedTime;
    this.staging.mapAsync(GPUMapMode.READ).then(() => {
      const a = new Int32Array(this.staging.getMappedRange().slice(0));
      this.staging.unmap();
      this.pending = false;
      this.onForces?.(a);
    }).catch(() => { this.pending = false; });
  }
}
