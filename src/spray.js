import * as THREE from 'three';
import { G } from './config.js';

const MAX = 9000;

export class Spray {
  constructor(scene) {
    this.pos = new Float32Array(MAX * 3);
    this.vel = new Float32Array(MAX * 3);
    this.col = new Float32Array(MAX * 4);
    this.life = new Float32Array(MAX);
    this.n = 0;
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.4, 'rgba(255,255,255,0.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({
      size: 0.2, map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, vertexColors: true, sizeAttenuation: true,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
    scene.add(this.points);
  }
  emit(x, y, z, vx, vy, vz, life) {
    if (this.n >= MAX) return;
    const i = this.n++;
    this.pos.set([x, y, z], i * 3); this.vel.set([vx, vy, vz], i * 3);
    this.life[i] = life;
  }
  // всплеск от упавшего тела: корона + столб
  splash(e) {
    const n = Math.min(1500, 80 + e.vol * 18 * e.speed);
    const sp = Math.min(e.speed, 22);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, rr = e.r * (0.6 + Math.random() * 0.7);
      const col = Math.random() < 0.25;
      const out = col ? Math.random() * 0.8 : (0.25 + Math.random() * 0.55) * sp;
      const up = col ? (0.5 + Math.random() * 0.7) * sp : (0.25 + Math.random() * 0.6) * sp;
      this.emit(e.x + Math.cos(a) * rr, 0.1 + Math.random() * 0.3, e.z + Math.sin(a) * rr, Math.cos(a) * out, up, Math.sin(a) * out, 0.9 + Math.random() * 1.2);
    }
  }
  update(dt, wind) {
    const { pos, vel, life, col } = this;
    let i = 0;
    while (i < this.n) {
      life[i] -= dt;
      const k = i * 3;
      vel[k + 1] -= G * dt;
      const d = 0.6 * dt;
      vel[k] += (wind.x - vel[k]) * d; vel[k + 2] += (wind.z - vel[k + 2]) * d; vel[k + 1] *= 1 - 0.3 * dt;
      pos[k] += vel[k] * dt; pos[k + 1] += vel[k + 1] * dt; pos[k + 2] += vel[k + 2] * dt;
      if (life[i] <= 0 || (pos[k + 1] < -0.2 && vel[k + 1] < 0)) {
        const l = --this.n;
        pos.copyWithin(k, l * 3, l * 3 + 3); vel.copyWithin(k, l * 3, l * 3 + 3); life[i] = life[l];
        continue;
      }
      const a = Math.min(1, life[i] * 1.5) * 0.75;
      col.set([1, 1, 1, a], i * 4);
      i++;
    }
    const g = this.points.geometry;
    g.setDrawRange(0, this.n);
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }
}
