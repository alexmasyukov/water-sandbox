import * as THREE from 'three';
import { NX, NZ, DX, LZ, XMIN, XMAX, ZMIN, ZEND, TILES, GEN_WIDTH } from './config.js';
import { NOISE_GLSL, SKY_GLSL, SWELL_GLSL } from './glsl.js';

const WATER_VERT = /* glsl */ `
uniform sampler2D tS, tB;
uniform vec2 texel;
uniform vec4 dom;
uniform float edgeX, edgeZ;
varying vec3 vWorld;
varying vec2 vSimUv;
varying float vH;
varying float vViewZ;
varying float vEdge;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
#ifdef FAR_OCEAN
  vH = 10.0; vEdge = 1.0; vSimUv = vec2(0.0);
#else
  vec2 uv = (wp.xz - dom.xy) / dom.zw;
  vSimUv = uv;
  vec4 s = texture2D(tS, uv);
  float b = texture2D(tB, uv).r;
  float y;
  if (s.x > 0.002) {
    y = b + s.x;
  } else {
    // сухая ячейка: продолжаем уровень соседней воды, чтобы поверхность уходила под рельеф/в стенку
    float sum = 0.0, n = 0.0;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 o = vec2(float(i), float(j)) * texel;
      float hh = texture2D(tS, uv + o).x;
      if (hh > 0.002) { sum += texture2D(tB, uv + o).r + hh; n += 1.0; }
    }
    y = n > 0.0 ? min(sum / n, b - 0.01) : b - 0.06;
  }
  vH = s.x;
  // плавный стык с дальним океаном
  vEdge = max(smoothstep(edgeX - 7.0, edgeX - 0.5, wp.x), smoothstep(edgeZ - 12.0, edgeZ - 0.5, abs(wp.z)));
  wp.y = mix(y, 0.0, vEdge);
  vH = mix(vH, 10.0, vEdge);
#endif
  vWorld = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vViewZ = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const WATER_FRAG = /* glsl */ `
uniform sampler2D tS, tB, tScene, tDepth;
uniform vec2 texel, res;
uniform vec4 dom;
uniform float camNear, camFar, dx, rippleAmp;
varying vec3 vWorld;
varying vec2 vSimUv;
varying float vH;
varying float vViewZ;
varying float vEdge;
${NOISE_GLSL}
${SKY_GLSL}
${SWELL_GLSL}
#include <packing>

float sceneViewZ(vec2 uv) {
  return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, camNear, camFar);
}
mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

// мелкая ветровая рябь: сумма заострённых синусоид с дисперсией глубокой воды, аналитический градиент
vec2 rippleGrad(vec2 p, float t, float dist) {
  vec2 wd = length(windVec) > 0.01 ? normalize(windVec) : vec2(-1.0, 0.0);
  p += 0.4 * vec2(fbm(p * 0.15 + t * 0.02), fbm(p * 0.15 + 7.3 - t * 0.02));
  vec2 grad = vec2(0.0);
  float a = 1.0, f = 1.1;
  for (int i = 0; i < 10; i++) {
    float lod = clamp(1.7 - f * dist * 0.004, 0.0, 1.0);
    if (lod <= 0.0) break;
    vec2 d = rot2(1.15 * sin(float(i) * 2.4 + 0.5)) * wd;
    float ph = dot(p, d) * f - t * sqrt(9.81 * f) + float(i) * 1.37;
    float w = exp(sin(ph) - 1.0);
    float dw = w * cos(ph);
    grad += a * lod * dw * f * d;
    p -= d * dw * a * 0.22;
    f *= 1.3; a *= 0.8;
  }
  return grad;
}

void main() {
  vec3 V = normalize(cameraPosition - vWorld);
  float dist = length(cameraPosition - vWorld);
  vec2 tv, tg;
  swell(vWorld.xz, time, tv, tg);
  vec3 Ng = normalize(vec3(-tg.x, 1.0, -tg.y));
  float h = vH, foamV = 0.0, speed = 0.0;
#ifndef FAR_OCEAN
  // почти вертикальные полотна сетки у стенок не рисуем
  vec3 faceN = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  if (abs(faceN.y) < 0.22) discard;
  vec4 s = texture2D(tS, vSimUv);
  h = mix(s.x, 10.0, vEdge);
  foamV = s.w;
  speed = length(s.yz);
  float b = texture2D(tB, vSimUv).r;
  float e = b + s.x;
  vec4 sR = texture2D(tS, vSimUv + vec2(texel.x, 0.0)), sL = texture2D(tS, vSimUv - vec2(texel.x, 0.0));
  vec4 sT = texture2D(tS, vSimUv + vec2(0.0, texel.y)), sD = texture2D(tS, vSimUv - vec2(0.0, texel.y));
  float eR = sR.x > 0.002 ? texture2D(tB, vSimUv + vec2(texel.x, 0.0)).r + sR.x : e;
  float eL = sL.x > 0.002 ? texture2D(tB, vSimUv - vec2(texel.x, 0.0)).r + sL.x : e;
  float eT = sT.x > 0.002 ? texture2D(tB, vSimUv + vec2(0.0, texel.y)).r + sT.x : e;
  float eD = sD.x > 0.002 ? texture2D(tB, vSimUv - vec2(0.0, texel.y)).r + sD.x : e;
  vec3 Ns = normalize(vec3(-(eR - eL), 2.0 * dx, -(eT - eD)));
  Ng = normalize(mix(Ns, Ng, vEdge));
#endif
  // рябь
  vec2 rg = rippleGrad(vWorld.xz, time, dist);
  float rs = rippleAmp * smoothstep(0.03, 0.6, h) * (1.0 - 0.7 * smoothstep(0.3, 0.9, foamV));
  vec3 N = normalize(Ng + vec3(-rg.x, 0.0, -rg.y) * rs);

  float ndv = max(dot(N, V), 0.0);
  float F = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 R = reflect(-V, N);
  R.y = abs(R.y) + 0.02;
  R = normalize(R);
  vec3 refl = skyColor(R, 0.0);
  float sd = max(dot(R, sunDir), 0.0);
  vec3 spec = sunColor * (pow(sd, 900.0) * 55.0 + pow(sd, 90.0) * 1.2);

  vec3 scatterCol = vec3(0.015, 0.17, 0.23) * (0.55 + 0.6 * max(sunDir.y, 0.0));
  // подсветка гребней на просвет
  scatterCol += vec3(0.0, 0.09, 0.07) * pow(max(dot(V, -sunDir) * 0.5 + 0.5, 0.0), 3.0) * smoothstep(0.0, 0.5, vWorld.y) ;
  vec3 refr = scatterCol;
  float alpha = 1.0;
#ifndef FAR_OCEAN
  vec2 scr = gl_FragCoord.xy / res;
  float z0 = sceneViewZ(scr);
  float th0 = max(z0 - vViewZ, 0.0);
  vec2 off = N.xz * 0.035 * clamp(th0 * 2.0, 0.0, 1.0) / (1.0 + vViewZ * 0.03);
  vec2 scr2 = clamp(scr + off, vec2(0.001), vec2(0.999));
  float z1 = sceneViewZ(scr2);
  if (z1 < vViewZ) { scr2 = scr; z1 = z0; }
  float thick = max(z1 - vViewZ, 0.0) * dist / max(vViewZ, 0.01);
  vec3 scene = texture2D(tScene, scr2).rgb;
  vec3 T = exp(-thick * vec3(0.55, 0.17, 0.13));
  refr = scene * T + scatterCol * (1.0 - exp(-thick * 0.34));
  refr = mix(refr, scatterCol, vEdge);
  alpha = smoothstep(0.003, 0.03, h);
#endif
  vec3 col = mix(refr, refl, F) + spec * (1.0 - 0.8 * smoothstep(0.2, 0.7, foamV));

  // пена
  float fn = fbm(vWorld.xz * 2.3 + vec2(time * 0.05, 0.0)) * 0.7 + 0.3 * vnoise(vWorld.xz * 9.0);
  float foamMask = smoothstep(fn * 0.9 + 0.12, fn * 0.9 + 0.5, foamV * 1.25);
  // кромка прибоя на пляже
  float lace = smoothstep(0.22, 0.0, h) * smoothstep(0.15, 0.9, speed) * smoothstep(0.35, 0.6, fn + 0.25 * sin(time * 0.7 + vWorld.z));
  foamMask = clamp(max(foamMask, lace * 0.85), 0.0, 1.0);
  vec3 foamCol = vec3(0.93, 0.96, 0.97) * (0.32 + 0.72 * max(dot(Ng, sunDir), 0.0)) + vec3(0.1, 0.14, 0.18);
  col = mix(col, foamCol, foamMask);

  float fog = 1.0 - exp(-pow(dist * 0.0016, 1.4));
  col = mix(col, fogColor, fog);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0);
  gl_Position = p.xyww;
}
`;
const SKY_FRAG = /* glsl */ `
varying vec3 vDir;
${NOISE_GLSL}
${SKY_GLSL}
void main() {
  vec3 d = normalize(vDir);
  vec3 c = skyColor(vec3(d.x, max(d.y, 0.0), d.z), 1.0);
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function gridGeometry(x0, x1, nx, z0, z1, nz) {
  const pos = new Float32Array((nx + 1) * (nz + 1) * 3);
  let p = 0;
  for (let j = 0; j <= nz; j++)
    for (let i = 0; i <= nx; i++) {
      pos[p++] = x0 + ((x1 - x0) * i) / nx; pos[p++] = 0; pos[p++] = z0 + ((z1 - z0) * j) / nz;
    }
  const idx = new Uint32Array(nx * nz * 6);
  let k = 0;
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

export function buildWater(sim, shared) {
  const uniforms = {
    ...shared,
    tS: { value: null }, tB: { value: sim.tB }, tScene: { value: null }, tDepth: { value: null },
    texel: sim.uniforms.texel, dom: sim.uniforms.dom, res: { value: new THREE.Vector2(1, 1) },
    camNear: { value: 0.5 }, camFar: { value: 5000 }, dx: { value: DX }, rippleAmp: { value: 0.1 },
    edgeX: { value: XMAX }, edgeZ: { value: ZEND },
    waves: sim.uniforms.waves, wphase: sim.uniforms.wphase, cOverH: sim.uniforms.cOverH,
  };
  const mat = new THREE.ShaderMaterial({ vertexShader: WATER_VERT, fragmentShader: WATER_FRAG, uniforms, transparent: true, side: THREE.DoubleSide });
  const farMat = new THREE.ShaderMaterial({ vertexShader: WATER_VERT, fragmentShader: WATER_FRAG, uniforms, defines: { FAR_OCEAN: 1 }, side: THREE.DoubleSide });

  const water = new THREE.Group();
  const x0 = XMIN + DX / 2, x1 = XMAX - DX / 2;
  const hi = gridGeometry(x0, x1, NX - 1, ZMIN + DX / 2, ZMIN + DX / 2 + LZ, NZ);
  const lo = gridGeometry(x0, x1, (NX - 1) / 7 | 0, ZMIN + DX / 2, ZMIN + DX / 2 + LZ, NZ / 4);
  for (let t = -TILES; t <= TILES; t++) {
    const m = new THREE.Mesh(t === 0 ? hi : lo, mat);
    m.position.z = t * LZ;
    m.frustumCulled = false;
    water.add(m);
  }

  const far = new THREE.Group();
  const addFar = (ax, bx, az, bz) => {
    const g = new THREE.PlaneGeometry(bx - ax, bz - az);
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, farMat);
    m.position.set((ax + bx) / 2, -0.03, (az + bz) / 2);
    m.frustumCulled = false;
    far.add(m);
  };
  const BIG = 6000;
  addFar(XMAX - 0.4, BIG, -BIG, BIG);
  addFar(-BIG, XMAX - 0.4, ZEND - 0.4, BIG);
  addFar(-BIG, XMAX - 0.4, -BIG, -ZEND + 0.4);

  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(1, 32, 16),
    new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms: shared, side: THREE.BackSide, depthWrite: false })
  );
  sky.frustumCulled = false;
  sky.renderOrder = -10;

  return { water, far, sky, uniforms };
}
