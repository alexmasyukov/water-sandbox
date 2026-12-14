import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { NX, NZ, DX, LX, LZ, XMIN, XMAX, ZMIN, ZMAX, G, MAX_BODIES, GEN_WIDTH } from './config.js';
import { baseHeight, BREAKWATERS, concreteTexture } from './terrain.js';

const RHO = 1000;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// Чтение поля воды (последний readback с GPU) на CPU.
export class WaterField {
  constructor(sim) { this.sim = sim; this.B = sim.B; }
  // out: {wet, eta, vy, u, w, h, foam}
  sample(x, z, out) {
    const f = this.sim.field, cur = f.cur, prev = f.prev, B = this.B;
    const fx = clamp((x - XMIN) / DX - 0.5, 0, NX - 1.001);
    let fz = (z - ZMIN) / DX - 0.5;
    const i0 = Math.floor(fx), tx = fx - i0;
    const jf = Math.floor(fz), tz = fz - jf;
    let ws = 0, eta = 0, etaP = 0, u = 0, w = 0, h = 0, foam = 0;
    for (let c = 0; c < 4; c++) {
      const i = i0 + (c & 1), j = (((jf + (c >> 1)) % NZ) + NZ) % NZ;
      const wt = (c & 1 ? tx : 1 - tx) * (c >> 1 ? tz : 1 - tz);
      const id = j * NX + i, k = id * 4;
      const hh = cur[k];
      if (hh > 0.01) {
        ws += wt; eta += wt * (B[id] + hh); etaP += wt * (B[id] + prev[k]);
        u += wt * cur[k + 1]; w += wt * cur[k + 2]; h += wt * hh; foam += wt * cur[k + 3];
      }
    }
    if (ws < 0.3) { out.wet = false; return out; }
    out.wet = true;
    out.eta = eta / ws; out.u = u / ws; out.w = w / ws; out.h = h / ws; out.foam = foam / ws;
    out.vy = clamp((eta - etaP) / ws / f.dt, -8, 8);
    return out;
  }
}

function woodTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#a8793f'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4; i++) {
    g.fillStyle = `rgba(${90 + Math.random() * 40},${60 + Math.random() * 20},30,0.35)`;
    g.fillRect(0, i * 64 + 2, 256, 60);
  }
  for (let i = 0; i < 500; i++) {
    g.strokeStyle = `rgba(60,35,10,${Math.random() * 0.25})`;
    const y = Math.random() * 256, x = Math.random() * 256;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + 30 + Math.random() * 80, y + (Math.random() - 0.5) * 3); g.stroke();
  }
  g.strokeStyle = 'rgba(40,25,10,0.7)'; g.lineWidth = 3;
  for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(0, i * 64); g.lineTo(256, i * 64); g.stroke(); }
  g.lineWidth = 10; g.strokeStyle = 'rgba(70,45,20,0.8)'; g.strokeRect(5, 5, 246, 246);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function ballTexture(colors) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 128;
  const g = c.getContext('2d');
  const n = colors.length;
  for (let i = 0; i < n; i++) { g.fillStyle = colors[i]; g.fillRect((i * 256) / n, 0, 256 / n + 1, 128); }
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 10); g.fillRect(0, 118, 256, 10);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function stoneTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#6f6f72'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 5000; i++) {
    g.fillStyle = Math.random() < 0.5 ? `rgba(20,20,25,${Math.random() * 0.2})` : `rgba(200,200,205,${Math.random() * 0.15})`;
    const r = 1 + Math.random() * 4; g.fillRect(Math.random() * 256, Math.random() * 256, r, r);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

const BALL_PALETTES = [
  ['#e63946', '#ffffff', '#1d6fd8', '#ffd23f', '#2bb673', '#ffffff'],
  ['#ff7b00', '#ffffff', '#ff7b00', '#ffffff'],
  ['#00a6d6', '#ffe14d', '#00a6d6', '#ffe14d', '#ff5d8f', '#ffe14d'],
];

export const KINDS = {
  concrete: { shape: 'box', density: 2300 },
  crate: { shape: 'box', density: 430 },
  ball: { shape: 'sphere', density: 70 },
  stone: { shape: 'sphere', density: 2600 },
  log: { shape: 'cyl', density: 620 },
};

export class Physics {
  constructor(scene, field) {
    this.scene = scene; this.field = field;
    this.bodies = [];
    this.splashes = [];
    const world = (this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -G, 0) }));
    world.allowSleep = true;
    world.solver.iterations = 12;
    world.defaultContactMaterial.friction = 0.55;
    world.defaultContactMaterial.restitution = 0.05;
    world.broadphase = new CANNON.SAPBroadphase(world);

    // рельеф
    const es = 1, data = [];
    for (let i = 0; i <= LX / es; i++) {
      const row = [];
      for (let j = 0; j <= LZ / es; j++) row.push(baseHeight(XMIN + i * es, ZMAX - j * es));
      data.push(row);
    }
    const hf = new CANNON.Body({ mass: 0, shape: new CANNON.Heightfield(data, { elementSize: es }) });
    hf.position.set(XMIN, 0, ZMAX);
    hf.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    world.addBody(hf);
    const wall = (x, y, z, ry) => {
      const b = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
      b.position.set(x, y, z); b.quaternion.setFromEuler(0, ry, 0); world.addBody(b);
    };
    this.bounds = { x0: XMIN + 2, x1: XMAX - GEN_WIDTH - 4, z0: ZMIN + 0.5, z1: ZMAX - 0.5 };
    wall(this.bounds.x1, 0, 0, -Math.PI / 2);
    wall(this.bounds.x0, 0, 0, Math.PI / 2);
    wall(0, 0, this.bounds.z0, 0);
    wall(0, 0, this.bounds.z1, Math.PI);
    for (const w of BREAKWATERS) {
      const d = 9;
      const b = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(w.hx, d / 2, w.hz)) });
      b.position.set(w.cx, w.top - d / 2, w.cz);
      b.quaternion.setFromEuler(0, -w.angle, 0);
      world.addBody(b);
    }

    this.tex = { concrete: concreteTexture(), wood: woodTexture(), stone: stoneTexture(), balls: BALL_PALETTES.map(ballTexture) };
    this._s = {}; this._v = new CANNON.Vec3(); this._wp = new CANNON.Vec3(); this._f = new CANNON.Vec3(); this._rp = new CANNON.Vec3();
  }

  // size: box — [a,b,c] полные размеры; sphere — радиус; cyl — [радиус, длина]
  add(kind, size, pos, quat, dropped = false) {
    const K = KINDS[kind];
    let shape, geo, mat, vol, pts = [], half;
    const lattice = (hx, hy, hz, n, inside) => {
      const out = [];
      for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) for (let c = 0; c < n; c++) {
        const p = [-hx + ((a + 0.5) * 2 * hx) / n, -hy + ((b + 0.5) * 2 * hy) / n, -hz + ((c + 0.5) * 2 * hz) / n];
        if (inside(p)) out.push(p);
      }
      return out;
    };
    if (K.shape === 'box') {
      half = [size[0] / 2, size[1] / 2, size[2] / 2];
      shape = new CANNON.Box(new CANNON.Vec3(...half));
      geo = new THREE.BoxGeometry(size[0], size[1], size[2]);
      vol = size[0] * size[1] * size[2];
      pts = lattice(half[0], half[1], half[2], 3, () => true);
      mat = kind === 'concrete'
        ? new THREE.MeshStandardMaterial({ map: this.tex.concrete, roughness: 0.92, color: 0xd0cec8 })
        : new THREE.MeshStandardMaterial({ map: this.tex.wood, roughness: 0.8 });
    } else if (K.shape === 'sphere') {
      const r = size;
      half = [r, r, r];
      shape = new CANNON.Sphere(r);
      geo = new THREE.SphereGeometry(r, 40, 24);
      vol = (4 / 3) * Math.PI * r ** 3;
      pts = lattice(r, r, r, 4, (p) => p[0] ** 2 + p[1] ** 2 + p[2] ** 2 < r * r);
      mat = kind === 'ball'
        ? new THREE.MeshStandardMaterial({ map: this.tex.balls[(Math.random() * 3) | 0], roughness: 0.35 })
        : new THREE.MeshStandardMaterial({ map: this.tex.stone, roughness: 0.95 });
    } else {
      const [r, L] = size;
      half = [r, L / 2, r];
      shape = new CANNON.Cylinder(r, r, L, 14);
      geo = new THREE.CylinderGeometry(r, r, L, 24);
      vol = Math.PI * r * r * L;
      pts = lattice(r, L / 2, r, 4, (p) => p[0] ** 2 + p[2] ** 2 < r * r);
      mat = new THREE.MeshStandardMaterial({ map: this.tex.wood, roughness: 0.85, color: 0xb89268 });
    }
    const body = new CANNON.Body({ mass: vol * K.density, shape });
    body.position.set(pos.x, pos.y, pos.z);
    if (quat) body.quaternion.set(quat.x, quat.y, quat.z, quat.w);
    body.linearDamping = 0.01; body.angularDamping = 0.02;
    body.allowSleep = true; body.sleepSpeedLimit = 0.12; body.sleepTimeLimit = 0.8;
    this.world.addBody(body);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = mesh.receiveShadow = true;
    this.scene.add(mesh);
    const volPt = vol / pts.length;
    const o = {
      kind, shape: K.shape, body, mesh, vol, half, dropped,
      pts: pts.map((p) => new CANNON.Vec3(...p)), volPt, rv: 0.5 * Math.cbrt(volPt),
      vsub: 0, lastV: 0, lastX: pos.x, lastZ: pos.z, prevVsub: 0, splashCd: 0,
    };
    this.bodies.push(o);
    // лимит: удаляем самые старые сброшенные
    if (this.bodies.length > MAX_BODIES) {
      const i = this.bodies.findIndex((b) => b.dropped);
      this.remove(this.bodies[i >= 0 ? i : 0]);
    }
    return o;
  }

  remove(o) {
    this.world.removeBody(o.body);
    this.scene.remove(o.mesh);
    o.mesh.geometry.dispose();
    this.bodies.splice(this.bodies.indexOf(o), 1);
  }
  clear(onlyDropped) {
    for (const o of [...this.bodies]) if (!onlyDropped || o.dropped) this.remove(o);
  }

  applyWater(dt, wind) {
    const field = this.field, s = this._s, v = this._v, wp = this._wp, F = this._f, rp = this._rp;
    const W = Math.hypot(wind.x, wind.z);
    for (const o of this.bodies) {
      const body = o.body;
      const sleeping = body.sleepState === CANNON.Body.SLEEPING;
      const mp = body.mass / o.pts.length;
      const A = (2 * o.rv) ** 2;
      const light = body.mass < 300 && W > 4;
      let vsub = 0;
      for (const lp of o.pts) {
        body.pointToWorldFrame(lp, wp);
        field.sample(wp.x, wp.z, s);
        let frac = 0;
        if (s.wet) frac = clamp((s.eta - wp.y) / (2 * o.rv) + 0.5, 0, 1);
        if (frac <= 0 && !(light && !sleeping)) continue;
        body.getVelocityAtWorldPoint(wp, v);
        F.set(0, 0, 0);
        if (frac > 0) {
          vsub += o.volPt * frac;
          const rx = s.u - v.x, ry = s.vy - v.y, rz = s.w - v.z;
          const sp = Math.hypot(rx, ry, rz);
          const alpha = ((0.6 * frac * RHO * o.volPt + 0.5 * 1.1 * RHO * A * frac * sp) * dt) / mp;
          const k = (mp / dt) * (alpha / (1 + alpha));
          F.set(rx * k, ry * k + RHO * G * o.volPt * frac, rz * k);
        }
        if (light && frac < 1) {
          const rx = wind.x - v.x, rz = wind.z - v.z;
          const k = 0.5 * 1.2 * 0.9 * A * (1 - frac) * Math.hypot(rx, rz);
          F.x += rx * k; F.z += rz * k;
        }
        rp.set(wp.x - body.position.x, wp.y - body.position.y, wp.z - body.position.z);
        body.applyForce(F, rp);
      }
      o.vsub = vsub;
      if (vsub > 0 && sleeping) body.wakeUp();
      // всплеск при входе в воду
      o.splashCd -= dt;
      const dV = vsub - o.prevVsub;
      if (dV > 0.02 * o.vol && body.velocity.y < -2 && o.splashCd <= 0) {
        this.splashes.push({ x: body.position.x, z: body.position.z, r: Math.max(o.half[0], o.half[2]), speed: -body.velocity.y, vol: o.vol });
        o.splashCd = 0.12;
      }
      o.prevVsub = vsub;
    }
  }

  step(dt, wind) {
    if (this.field.sim.field.ready) this.applyWater(dt, wind);
    this.world.step(dt);
    const b = this.bounds;
    for (const o of this.bodies) {
      const p = o.body.position;
      if (p.y < -30 || !isFinite(p.y)) { p.set(clamp(p.x, b.x0, b.x1), 5, clamp(p.z, b.z0, b.z1)); o.body.velocity.set(0, 0, 0); }
      o.mesh.position.copy(p);
      o.mesh.quaternion.copy(o.body.quaternion);
    }
  }

  // упаковка тел в текстуру для шейдера симуляции
  pack(data) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion();
    let k = 0;
    for (const o of this.bodies) {
      const p = o.body.position, e = m.makeRotationFromQuaternion(q.copy(o.body.quaternion)).elements;
      let hx, hz, c = 1, s = 0, yext, area, type = 0;
      if (o.shape === 'sphere') {
        hx = hz = yext = o.half[0]; area = Math.PI * hx * hx; type = 1;
      } else {
        // горизонтальный след повернутого бокса
        let best = -1, bd = 0, ax = [];
        yext = 0;
        for (let i = 0; i < 3; i++) {
          const a = [e[i * 4] * o.half[i], e[i * 4 + 1] * o.half[i], e[i * 4 + 2] * o.half[i]];
          ax.push(a); yext += Math.abs(a[1]);
          const l = Math.hypot(a[0], a[2]);
          if (l > bd) { bd = l; best = i; }
        }
        c = ax[best][0] / bd; s = ax[best][2] / bd;
        hx = 0; hz = 0;
        for (const a of ax) { hx += Math.abs(a[0] * c + a[2] * s); hz += Math.abs(-a[0] * s + a[2] * c); }
        if (o.shape === 'cyl') { hx *= 0.9; hz *= 0.9; }
        area = 4 * hx * hz;
      }
      const r = Math.sqrt((2 * area) / Math.PI);
      data.set([p.x, p.z, p.y - yext, p.y + yext, hx, hz, c, s, o.lastX, o.lastZ, o.lastV, o.vsub, o.body.velocity.x, o.body.velocity.z, r, type], k * 16);
      k++;
    }
    return k;
  }
  commit() {
    for (const o of this.bodies) { o.lastV = o.vsub; o.lastX = o.body.position.x; o.lastZ = o.body.position.z; }
  }
}
