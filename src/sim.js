import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { NX, NZ, DX, LX, LZ, XMIN, XMAX, ZMIN, G, MAX_BODIES, NWAVES, GEN_WIDTH } from './config.js';
import { NOISE_GLSL, SWELL_GLSL } from './glsl.js';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const COMMON = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tS, tB, tBody;
uniform vec2 texel;
uniform vec4 dom;
uniform float dt, dx, g, time, genX0, genX1;
uniform int nBodies;
const float EPS = 0.001;
${NOISE_GLSL}
${SWELL_GLSL}
float genWeight(float x) {
  float r = smoothstep(genX0, genX1 - 2.0, x);
  return (1.0 - exp(-dt * 3.5)) * r;
}
// доля перекрытия водяного столба телом в точке p
float bodyBlock(int k, vec2 p, float bot, float eta, out vec2 bv) {
  vec4 b0 = texelFetch(tBody, ivec2(0, k), 0);
  vec4 b1 = texelFetch(tBody, ivec2(1, k), 0);
  vec4 b3 = texelFetch(tBody, ivec2(3, k), 0);
  bv = b3.xy;
  vec2 d = p - b0.xy;
  float inside;
  if (b3.w < 0.5) {
    vec2 l = vec2(d.x * b1.z + d.y * b1.w, -d.x * b1.w + d.y * b1.z);
    inside = step(abs(l.x), b1.x) * step(abs(l.y), b1.y);
  } else {
    inside = step(dot(d, d), b1.x * b1.x);
  }
  if (inside < 0.5) return 0.0;
  return (1.0 - exp(-dt * 25.0)) * clamp((min(eta, b0.w) - max(bot, b0.z)) / max(eta - bot, 0.05), 0.0, 1.0);
}
`;

// Шаг 1: скорости (полу-лагранжева адвекция + градиент уровня + трение + тела + ветер).
const VEL_FRAG = /* glsl */ `
${COMMON}
uniform vec2 windVec;
void main() {
  vec4 s = texture2D(tS, vUv);
  float b = texture2D(tB, vUv).r;
  vec4 sR = texture2D(tS, vUv + vec2(texel.x, 0.0));
  vec4 sL = texture2D(tS, vUv - vec2(texel.x, 0.0));
  vec4 sT = texture2D(tS, vUv + vec2(0.0, texel.y));
  vec4 sD = texture2D(tS, vUv - vec2(0.0, texel.y));
  vec4 sRD = texture2D(tS, vUv + vec2(texel.x, -texel.y));
  vec4 sLT = texture2D(tS, vUv + vec2(-texel.x, texel.y));
  float bR = texture2D(tB, vUv + vec2(texel.x, 0.0)).r;
  float bT = texture2D(tB, vUv + vec2(0.0, texel.y)).r;

  float k = dt / dx;
  // адвекция
  float wAtU = 0.25 * (s.z + sR.z + sD.z + sRD.z);
  float uAtW = 0.25 * (s.y + sL.y + sT.y + sLT.y);
  float u = texture2D(tS, vUv - k * vec2(s.y, wAtU) * texel).y;
  float w = texture2D(tS, vUv - k * vec2(uAtW, s.z) * texel).z;

  float e = b + s.x, eR = bR + sR.x, eT = bT + sT.x;
  u -= g * k * (eR - e);
  w -= g * k * (eT - e);

  // сухие ячейки и стенки
  if (s.x <= EPS && sR.x <= EPS) u = 0.0;
  else if (s.x <= EPS) u = (b >= eR) ? 0.0 : min(u, 0.0);
  else if (sR.x <= EPS) u = (bR >= e) ? 0.0 : max(u, 0.0);
  if (s.x <= EPS && sT.x <= EPS) w = 0.0;
  else if (s.x <= EPS) w = (b >= eT) ? 0.0 : min(w, 0.0);
  else if (sT.x <= EPS) w = (bT >= e) ? 0.0 : max(w, 0.0);

  // донное трение
  float hu = max(0.5 * (s.x + sR.x), 0.02), hw = max(0.5 * (s.x + sT.x), 0.02);
  u /= 1.0 + dt * 0.012 * length(vec2(u, wAtU)) / hu;
  w /= 1.0 + dt * 0.012 * length(vec2(uAtW, w)) / hw;

  vec2 p = dom.xy + vUv * dom.zw;
  vec2 pU = p + vec2(0.5 * dx, 0.0), pW = p + vec2(0.0, 0.5 * dx);

  // порывы ветра: шум, бегущий по ветру, раскачивает мелкую волну
  float W = length(windVec);
  if (W > 0.01) {
    vec2 wd = windVec / W;
    vec2 q = p - wd * time * (2.0 + 0.25 * W);
    float n = vnoise(q * 0.45) + 0.6 * vnoise(q * 1.1 + 9.0) - 0.8;
    float gust = 0.6 + 0.8 * vnoise(p * 0.04 - wd * time * 0.25);
    vec2 a = wd * n * gust * 0.02 * W * smoothstep(0.1, 1.0, s.x);
    u += dt * a.x; w += dt * a.y;
  }

  // тела тормозят и увлекают воду
  float bU = 0.5 * (b + bR), bW = 0.5 * (b + bT);
  float etaU = 0.5 * (e + eR), etaW = 0.5 * (e + eT);
  for (int i = 0; i < ${MAX_BODIES}; i++) {
    if (i >= nBodies) break;
    vec2 bv;
    float f = bodyBlock(i, pU, bU, etaU, bv);
    u = mix(u, bv.x, f);
    f = bodyBlock(i, pW, bW, etaW, bv);
    w = mix(w, bv.y, f);
  }

  // волнопродуктор у открытой границы
  vec2 tv, tg;
  swell(p, time, tv, tg);
  float gw = genWeight(p.x);
  u = mix(u, tv.x, gw); w = mix(w, tv.y, gw);

  float vmax = 0.24 * dx / dt;
  u = clamp(u, -vmax, vmax); w = clamp(w, -vmax, vmax);
  if (vUv.x > 1.0 - texel.x) u = 0.0;
  gl_FragColor = vec4(s.x, u, w, s.w);
}
`;

// Шаг 2: глубина (upwind-потоки), пена, вытеснение воды телами.
const HEIGHT_FRAG = /* glsl */ `
${COMMON}
uniform float applyBodies, windSpeed;
float kern(vec2 d, float r) {
  float q = dot(d, d) / (r * r);
  return q < 1.0 ? (1.0 - q) * 0.63662 / (r * r) : 0.0;
}
void main() {
  vec4 s = texture2D(tS, vUv);
  vec4 sR = texture2D(tS, vUv + vec2(texel.x, 0.0));
  vec4 sL = texture2D(tS, vUv - vec2(texel.x, 0.0));
  vec4 sT = texture2D(tS, vUv + vec2(0.0, texel.y));
  vec4 sD = texture2D(tS, vUv - vec2(0.0, texel.y));
  float b = texture2D(tB, vUv).r;
  float k = dt / dx;
  float uL = vUv.x < texel.x ? 0.0 : sL.y;
  float fR = s.y * (s.y > 0.0 ? s.x : sR.x);
  float fL = uL * (uL > 0.0 ? sL.x : s.x);
  float fT = s.z * (s.z > 0.0 ? s.x : sT.x);
  float fD = sD.z * (sD.z > 0.0 ? sD.x : s.x);
  float h = max(s.x - k * (fR - fL + fT - fD), 0.0);

  // пена: переносится течением, рождается на обрушении (сильная конвергенция)
  vec2 vc = 0.5 * vec2(s.y + uL, s.z + sD.z);
  float foam = texture2D(tS, vUv - k * vc * texel).w;
  float div = (s.y - uL + s.z - sD.z) / dx;
  float speed = length(vc);
  foam *= exp(-dt * mix(0.2, 0.7, smoothstep(0.3, 0.0, h)));
  foam += dt * 3.0 * smoothstep(0.3, 1.8, -div) * smoothstep(0.02, 0.15, h);
  foam += dt * 0.7 * smoothstep(1.2, 3.5, speed) * smoothstep(0.6, 0.05, h) * step(0.01, h);

  vec2 p = dom.xy + vUv * dom.zw;
  vec2 tv, tg;
  float te = swell(p, time, tv, tg);
  // барашки при сильном ветре
  float e = b + h;
  float cap = smoothstep(9.0, 20.0, windSpeed) * smoothstep(0.25, 0.8, e) * smoothstep(0.55, 0.8, vnoise(p * 0.5 + time * 0.3));
  foam += dt * 1.2 * cap;

  if (applyBodies > 0.5) {
    float dh = 0.0;
    for (int i = 0; i < ${MAX_BODIES}; i++) {
      if (i >= nBodies) break;
      vec4 b0 = texelFetch(tBody, ivec2(0, i), 0);
      vec4 b2 = texelFetch(tBody, ivec2(2, i), 0);
      float r = texelFetch(tBody, ivec2(3, i), 0).z;
      dh += b2.z * kern(p - b2.xy, r) - b2.w * kern(p - b0.xy, r) + (b2.w - b2.z) * kern(p - b0.xy, r * 2.2);
    }
    if (h > EPS || dh < 0.0) {
      h = max(h + dh, 0.0);
      foam += smoothstep(0.006, 0.05, abs(dh));
    }
  }

  float gw = genWeight(p.x);
  h = mix(h, max(te - b, 0.0), gw);
  gl_FragColor = vec4(h, s.y, s.z, clamp(foam, 0.0, 1.0));
}
`;

const WET_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tS, tWet;
uniform float dt;
void main() {
  float h = texture2D(tS, vUv).x;
  float wprev = texture2D(tWet, vUv).r;
  gl_FragColor = vec4(max(wprev - dt * 0.035, smoothstep(0.002, 0.02, h)));
}
`;

const COPY_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tS;
void main() { gl_FragColor = texture2D(tS, vUv); }
`;

export class WaterSim {
  constructor(renderer, B) {
    this.renderer = renderer;
    this.B = B;
    const rt = (type) => {
      const t = new THREE.WebGLRenderTarget(NX, NZ, {
        type, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.RepeatWrapping, depthBuffer: false,
      });
      return t;
    };
    this.a = rt(THREE.FloatType);
    this.b = rt(THREE.FloatType);
    this.wetA = rt(THREE.UnsignedByteType);
    this.wetB = rt(THREE.UnsignedByteType);

    this.tB = new THREE.DataTexture(B, NX, NZ, THREE.RedFormat, THREE.FloatType);
    this.tB.minFilter = this.tB.magFilter = THREE.LinearFilter;
    this.tB.wrapS = THREE.ClampToEdgeWrapping; this.tB.wrapT = THREE.RepeatWrapping;
    this.tB.needsUpdate = true;

    this.bodyData = new Float32Array(4 * MAX_BODIES * 4);
    this.tBody = new THREE.DataTexture(this.bodyData, 4, MAX_BODIES, THREE.RGBAFormat, THREE.FloatType);
    this.tBody.minFilter = this.tBody.magFilter = THREE.NearestFilter;
    this.tBody.needsUpdate = true;

    this.waves = Array.from({ length: NWAVES }, () => new THREE.Vector4(1, 0, 1, 0));
    this.wphase = Array.from({ length: NWAVES }, () => Math.random() * 6.283);
    // глубина у открытой границы
    let H = 0;
    for (let j = 0; j < NZ; j++) H -= B[j * NX + NX - 4];
    this.H = H / NZ;
    this.c = Math.sqrt(G * this.H);

    const u = (this.uniforms = {
      tS: { value: null }, tB: { value: this.tB }, tBody: { value: this.tBody },
      texel: { value: new THREE.Vector2(1 / NX, 1 / NZ) },
      dom: { value: new THREE.Vector4(XMIN, ZMIN, LX, LZ) },
      dt: { value: 0 }, dx: { value: DX }, g: { value: G }, time: { value: 0 },
      genX0: { value: XMAX - GEN_WIDTH }, genX1: { value: XMAX },
      nBodies: { value: 0 }, applyBodies: { value: 0 },
      waves: { value: this.waves }, wphase: { value: this.wphase }, cOverH: { value: this.c / this.H },
      windVec: { value: new THREE.Vector2() }, windSpeed: { value: 0 },
      tWet: { value: null },
    });
    const mk = (frag) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms: u, depthTest: false, depthWrite: false });
    this.mVel = mk(VEL_FRAG); this.mHeight = mk(HEIGHT_FRAG); this.mWet = mk(WET_FRAG); this.mCopy = mk(COPY_FRAG);
    this.quad = new FullScreenQuad(this.mCopy);

    this.readBuf = new Float32Array(NX * NZ * 4);
    this.field = { cur: new Float32Array(NX * NZ * 4), prev: new Float32Array(NX * NZ * 4), dt: 1 / 60, ready: false };
    this.pending = false;
    this.lastReadTime = 0;
    this.reset();
  }

  reset() {
    const init = new Float32Array(NX * NZ * 4);
    for (let i = 0; i < NX * NZ; i++) init[i * 4] = Math.max(0, -this.B[i]);
    const t = new THREE.DataTexture(init, NX, NZ, THREE.RGBAFormat, THREE.FloatType);
    t.needsUpdate = true;
    this.uniforms.tS.value = t;
    this._pass(this.mCopy, this.a);
    this._pass(this.mCopy, this.b);
    t.dispose();
    this.field.cur.set(init); this.field.prev.set(init);
  }

  _pass(mat, target) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  step(n, dt, time, nBodies, wind) {
    const u = this.uniforms, r = this.renderer;
    u.dt.value = dt; u.nBodies.value = nBodies;
    u.windVec.value.set(wind.x, wind.z); u.windSpeed.value = Math.hypot(wind.x, wind.z);
    this.tBody.needsUpdate = true;
    for (let i = 0; i < n; i++) {
      u.time.value = time + i * dt;
      u.tS.value = this.a.texture;
      this._pass(this.mVel, this.b);
      u.tS.value = this.b.texture;
      u.applyBodies.value = i === 0 ? 1 : 0;
      this._pass(this.mHeight, this.a);
    }
    if (n > 0) {
      u.dt.value = dt * n;
      u.tS.value = this.a.texture; u.tWet.value = this.wetA.texture;
      this._pass(this.mWet, this.wetB);
      [this.wetA, this.wetB] = [this.wetB, this.wetA];
    }
    r.setRenderTarget(null);
  }

  get texture() { return this.a.texture; }
  get wetTexture() { return this.wetA.texture; }

  // асинхронное чтение состояния воды на CPU (для плавучести)
  readback(now) {
    if (this.pending) return;
    this.pending = true;
    this.renderer.readRenderTargetPixelsAsync(this.a, 0, 0, NX, NZ, this.readBuf).then(() => {
      const f = this.field;
      const tmp = f.prev; f.prev = f.cur; f.cur = tmp;
      f.cur.set(this.readBuf);
      f.dt = Math.max(now - this.lastReadTime, 1 / 240);
      this.lastReadTime = now;
      f.ready = true;
      this.pending = false;
    }).catch(() => { this.pending = false; });
  }
}
