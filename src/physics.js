import * as CANNON from 'cannon-es';
import { DX, LX, LZ, G, MAX_BODIES, PADDLE_X, PADDLE_HALF, BREAKWATERS, terrainH, LY } from './config.js';

export const KINDS = {
  concrete: { shape: 'box', density: 2300, mat: 1 },
  crate: { shape: 'box', density: 480, mat: 2 },
  ball: { shape: 'sphere', density: 260, mat: 3 },
  stone: { shape: 'sphere', density: 2600, mat: 4 },
  log: { shape: 'cyl', density: 620, mat: 2 },
};
const SHAPE_ID = { box: 0, sphere: 1, cyl: 2 };
const RHO_W = 1000;

export class Physics {
  constructor() {
    const world = (this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -G, 0) }));
    world.allowSleep = true;
    world.solver.iterations = 14;
    world.defaultContactMaterial.friction = 0.6;
    world.defaultContactMaterial.restitution = 0.03;
    this.bodies = [];
    this.paddle = { x: PADDLE_X, v: 0 };
    this._wp = new CANNON.Vec3(); this._v = new CANNON.Vec3(); this._f = new CANNON.Vec3(); this._rp = new CANNON.Vec3();

    const es = 0.16, data = [];
    for (let i = 0; i <= Math.round(LX / es); i++) {
      const row = [];
      for (let j = 0; j <= Math.round(LZ / es); j++) row.push(terrainH(i * es, LZ - j * es));
      data.push(row);
    }
    const hf = new CANNON.Body({ mass: 0, shape: new CANNON.Heightfield(data, { elementSize: es }) });
    hf.position.set(0, 0, LZ);
    hf.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    world.addBody(hf);
    const wall = (x, z, ry) => {
      const b = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
      b.position.set(x, 0, z); b.quaternion.setFromEuler(0, ry, 0); world.addBody(b);
    };
    this.bounds = { x0: 0.15, x1: PADDLE_X - PADDLE_HALF - 0.45, z0: 0.15, z1: LZ - 0.15 };
    wall(this.bounds.x1, 0, -Math.PI / 2); wall(this.bounds.x0, 0, Math.PI / 2);
    wall(0, this.bounds.z0, 0); wall(0, this.bounds.z1, Math.PI);
    for (const w of BREAKWATERS) {
      const b = new CANNON.Body({ mass: 0, shape: new CANNON.Box(new CANNON.Vec3(...w.h)) });
      b.position.set(...w.c); b.quaternion.setFromEuler(0, -w.yaw, 0);
      world.addBody(b);
    }
  }

  // size: box — [a,b,c]; sphere — r; cyl — [r, L]
  add(kind, size, pos, quat, dropped = false) {
    const K = KINDS[kind];
    let shape, half, vol;
    if (K.shape === 'box') { half = size.map((s) => s / 2); shape = new CANNON.Box(new CANNON.Vec3(...half)); vol = size[0] * size[1] * size[2]; }
    else if (K.shape === 'sphere') { half = [size, size, size]; shape = new CANNON.Sphere(size); vol = (4 / 3) * Math.PI * size ** 3; }
    else { half = [size[0], size[1] / 2, size[0]]; shape = new CANNON.Cylinder(size[0], size[0], size[1], 14); vol = Math.PI * size[0] ** 2 * size[1]; }
    const body = new CANNON.Body({ mass: vol * K.density, shape });
    body.position.set(pos.x, pos.y, pos.z);
    if (quat) body.quaternion.set(quat.x, quat.y, quat.z, quat.w);
    body.linearDamping = 0.01; body.angularDamping = 0.03;
    body.allowSleep = true; body.sleepSpeedLimit = 0.08; body.sleepTimeLimit = 1.0;
    this.world.addBody(body);
    // точки объёма для плавучести
    const pts = [], N = 3;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      const p = [-half[0] + ((i + 0.5) * 2 * half[0]) / N, -half[1] + ((j + 0.5) * 2 * half[1]) / N, -half[2] + ((k + 0.5) * 2 * half[2]) / N];
      const inside = K.shape === 'box' || (K.shape === 'sphere' ? Math.hypot(...p) < half[0] : Math.hypot(p[0], p[2]) < half[0]);
      if (inside) pts.push(new CANNON.Vec3(...p));
    }
    const volPt = vol / pts.length;
    const o = { kind, shape: K.shape, mat: K.mat, body, half, vol, dropped, pts, volPt, rv: 0.5 * Math.cbrt(volPt), wet: 0, hasWater: false, surfY: 0, fv: [0, 0, 0] };
    this.bodies.push(o);
    const limit = MAX_BODIES - 1 - BREAKWATERS.length;
    if (this.bodies.length > limit) this.remove(this.bodies.find((b) => b.dropped) || this.bodies[0]);
    return o;
  }
  remove(o) { this.world.removeBody(o.body); this.bodies.splice(this.bodies.indexOf(o), 1); }
  clear(onlyDropped) { for (const o of [...this.bodies]) if (!onlyDropped || o.dropped) this.remove(o); }

  // данные с GPU по каждому телу: уровень воды рядом и скорость потока
  // (слоты: 0 — поршень, далее волнорезы, далее тела в порядке packed)
  setFluidInfo(a) {
    const list = this.packed || [];
    for (let i = 0; i < list.length; i++) {
      const o = list[i], k = (i + 1 + BREAKWATERS.length) * 8;
      const mass = a[k + 4];
      o.wet = a[k + 3];
      if (o.wet > 0 && mass > 0) {
        const y = (a[k + 5] / 256 + 0.3) * DX;
        o.surfY = o.hasWater ? o.surfY + (y - o.surfY) * 0.3 : y;
        o.fv[0] = (a[k] / mass) * DX; o.fv[1] = (a[k + 1] / mass) * DX; o.fv[2] = (a[k + 2] / mass) * DX;
        o.hasWater = true;
      } else o.hasWater = false;
    }
  }

  applyWater(o, dt) {
    const b = o.body, wp = this._wp, v = this._v, F = this._f, rp = this._rp;
    const mp = b.mass / o.pts.length, A = (2 * o.rv) ** 2;
    let any = false;
    for (const lp of o.pts) {
      b.pointToWorldFrame(lp, wp);
      const frac = Math.min(1, Math.max(0, (o.surfY - wp.y) / (2 * o.rv) + 0.5));
      if (frac <= 0) continue;
      any = true;
      b.getVelocityAtWorldPoint(wp, v);
      const rx = o.fv[0] - v.x, ry = o.fv[1] - v.y, rz = o.fv[2] - v.z, sp = Math.hypot(rx, ry, rz);
      // сопротивление с неявным ограничением (устойчиво для лёгких тел)
      const alpha = ((0.8 * frac * RHO_W * o.volPt + 0.5 * 1.1 * RHO_W * A * frac * sp) * dt) / mp;
      const k = (mp / dt) * (alpha / (1 + alpha));
      F.set(rx * k, ry * k + RHO_W * G * o.volPt * frac, rz * k);
      rp.set(wp.x - b.position.x, wp.y - b.position.y, wp.z - b.position.z);
      b.applyForce(F, rp);
    }
    return any;
  }

  step(dt, wind) {
    const W = Math.hypot(wind.x, wind.z);
    for (const o of this.bodies) {
      const b = o.body;
      if (o.hasWater) {
        if (b.sleepState === CANNON.Body.SLEEPING) b.wakeUp();
        this.applyWater(o, dt);
      }
      // ветер на лёгкие предметы
      if (b.mass < 60 && W > 3 && b.sleepState !== CANNON.Body.SLEEPING) {
        const A = 4 * o.half[0] * o.half[1] * (o.hasWater ? 0.4 : 1);
        const rx = wind.x - b.velocity.x, rz = wind.z - b.velocity.z, k = 0.5 * 1.2 * 0.6 * A * Math.hypot(rx, rz);
        b.force.x += rx * k; b.force.z += rz * k;
      }
    }
    this.world.step(dt);
    const bd = this.bounds;
    for (const o of this.bodies) {
      const p = o.body.position;
      if (p.y < -5 || !isFinite(p.y)) { p.set(Math.min(bd.x1, Math.max(bd.x0, p.x || 5)), 3, Math.min(bd.z1, Math.max(bd.z0, p.z || 2))); o.body.velocity.set(0, 0, 0); o.body.angularVelocity.set(0, 0, 0); }
    }
  }

  // тела для шейдера симуляции (единицы — ячейки)
  pack(out) {
    const put = (i, R, pos, type, half, lin, ang) => {
      const k = i * 28, s = 1 / DX;
      // строки = оси тела в мире (столбцы матрицы поворота)
      out.set([R[0], R[3], R[6], 0, R[1], R[4], R[7], 0, R[2], R[5], R[8], 0], k);
      out.set([pos[0] * s, pos[1] * s, pos[2] * s, type, half[0] * s, half[1] * s, half[2] * s, Math.hypot(...half) * s + 2.5], k + 12);
      out.set([lin[0] * s, lin[1] * s, lin[2] * s, 0, ang[0], ang[1], ang[2], 0], k + 20);
    };
    const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    let n = 0;
    put(n++, I, [this.paddle.x, LY / 2, LZ / 2], 0, [PADDLE_HALF, LY, LZ], [this.paddle.v, 0, 0], [0, 0, 0]);
    for (const w of BREAKWATERS) {
      const c = Math.cos(w.yaw), s = Math.sin(w.yaw);
      put(n++, [c, 0, -s, 0, 1, 0, s, 0, c], w.c, 0, w.h, [0, 0, 0], [0, 0, 0]);
    }
    const m = new CANNON.Mat3();
    this.packed = [...this.bodies];
    for (const o of this.packed) {
      const b = o.body;
      m.setRotationFromQuaternion(b.quaternion);
      const e = m.elements; // построчно
      put(n++, e, [b.position.x, b.position.y, b.position.z], SHAPE_ID[o.shape], o.shape === 'sphere' ? [o.half[0], 0, 0] : o.half, [b.velocity.x, b.velocity.y, b.velocity.z], [b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z]);
    }
    return n;
  }
}
