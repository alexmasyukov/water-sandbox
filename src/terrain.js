import * as THREE from 'three';
import { NX, NZ, DX, LX, LZ, XMIN, XMAX, ZMIN, ZEND, TILES } from './config.js';
import { NOISE_GLSL } from './glsl.js';

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function shoreX(z) {
  const kz = (2 * Math.PI) / LZ;
  return -18 + 1.6 * Math.sin(kz * z * 2 + 0.7) + 0.8 * Math.sin(kz * z * 3 + 2.1);
}

// Высота рельефа без волнорезов. Периодична по Z (период LZ) в пределах домена симуляции.
export function baseHeight(x, z) {
  const kz = (2 * Math.PI) / LZ;
  const x0 = -18 + 1.6 * Math.sin(kz * z * 2 + 0.7) + 0.8 * Math.sin(kz * z * 3 + 2.1);
  const s = x - x0;
  let y = s < 0 ? 2.4 * (1 - Math.exp(s / 24)) : -6 * (1 - Math.exp(-s / 60));
  // подводный бар, на котором волны начинают рушиться
  y += 0.55 * Math.exp(-(((s - 26) / 7) ** 2)) * (1 + 0.3 * Math.sin(kz * z + 1.0));
  // мелкая рябь песка
  y += 0.05 * Math.sin(x * 0.9 + Math.sin(kz * z * 5)) * Math.sin(kz * z * 7 + x * 0.3);
  // дюны вглубь суши (вне домена симуляции)
  const m = smooth(-27, -80, s);
  y += m * (3 + 2.5 * Math.sin(x * 0.05 + z * 0.021) + 1.5 * Math.sin(z * 0.043 + x * 0.02 + 1.3));
  y += smooth(-90, -500, s) * 30;
  return y;
}

// Волнорезы: ориентированные бетонные блоки. hx — полудлина вдоль локальной X.
export const BREAKWATERS = [
  { cx: -10, cz: -15, hx: 14, hz: 0.9, angle: 0, top: 1.3 },
  { cx: -10, cz: 17, hx: 14, hz: 0.9, angle: 0, top: 1.3 },
  { cx: 14, cz: 1, hx: 1.6, hz: 10, angle: 0.18, top: 1.1 },
];

export function buildTerrainData() {
  const B = new Float32Array(NX * NZ);
  for (let j = 0; j < NZ; j++) {
    const z = ZMIN + (j + 0.5) * DX;
    for (let i = 0; i < NX; i++) {
      const x = XMIN + (i + 0.5) * DX;
      let y = baseHeight(x, z);
      for (const w of BREAKWATERS) {
        const dx = x - w.cx, dz = z - w.cz;
        const c = Math.cos(w.angle), s = Math.sin(w.angle);
        const lx = dx * c + dz * s, lz = -dx * s + dz * c;
        if (Math.abs(lx) <= w.hx && Math.abs(lz) <= w.hz) y = Math.max(y, w.top);
      }
      B[j * NX + i] = y;
    }
  }
  return B;
}

function buildPatch(xs, zs) {
  const nx = xs.length, nz = zs.length;
  const pos = new Float32Array(nx * nz * 3);
  const uv = new Float32Array(nx * nz * 2);
  let p = 0, q = 0;
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      pos[p++] = xs[i]; pos[p++] = baseHeight(xs[i], zs[j]); pos[p++] = zs[j];
      uv[q++] = xs[i] * 0.2; uv[q++] = zs[j] * 0.2;
    }
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let k = 0;
  for (let j = 0; j < nz - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  return g;
}

const range = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
// сетка, сгущающаяся к a
const grow = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * (i / n) ** 2.2);

function canvasTexture(size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function sandTexture() {
  return canvasTexture(512, (g, n) => {
    g.fillStyle = '#d9c39a';
    g.fillRect(0, 0, n, n);
    for (let i = 0; i < 26000; i++) {
      const v = Math.random();
      g.fillStyle = v < 0.5 ? `rgba(120,95,60,${0.05 + Math.random() * 0.12})` : `rgba(255,245,220,${0.05 + Math.random() * 0.14})`;
      const r = Math.random() * 1.6 + 0.4;
      g.fillRect(Math.random() * n, Math.random() * n, r, r);
    }
    for (let i = 0; i < 0; i++) {
      const x = Math.random() * n, y = Math.random() * n, r = 30 + Math.random() * 70;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(${Math.random() < 0.5 ? '150,120,80' : '240,225,190'},0.12)`);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
  });
}

export function concreteTexture() {
  return canvasTexture(256, (g, n) => {
    g.fillStyle = '#9a9a96';
    g.fillRect(0, 0, n, n);
    for (let i = 0; i < 9000; i++) {
      const d = Math.random() < 0.5;
      g.fillStyle = d ? `rgba(40,40,40,${Math.random() * 0.12})` : `rgba(230,230,225,${Math.random() * 0.12})`;
      const r = Math.random() * 2.5 + 0.5;
      g.fillRect(Math.random() * n, Math.random() * n, r, r);
    }
    for (let i = 0; i < 14; i++) {
      const x = Math.random() * n, y = Math.random() * n, r = 20 + Math.random() * 50;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(60,62,58,0.18)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    g.strokeStyle = 'rgba(50,50,50,0.25)';
    g.lineWidth = 2;
    g.strokeRect(1, 1, n - 2, n - 2);
  });
}

// Материал песка: мокрый песок темнее, под водой — каустика.
export function makeTerrainMaterial(uniforms) {
  const mat = new THREE.MeshStandardMaterial({ map: sandTexture(), roughness: 0.95, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWp;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWp;
        uniform sampler2D tS, tWet;
        uniform vec4 dom;
        uniform float time;
        uniform vec3 sunDir;
        ${NOISE_GLSL}
        float wetK; float waterH;
        float caustic(vec2 p, float t) {
          p += 0.35 * vec2(vnoise(p * 0.7 + t * 0.3), vnoise(p * 0.7 + 5.2 - t * 0.27));
          p += 1.3 * vec2(vnoise(p * 0.23 + 3.1), vnoise(p * 0.23 + 8.7));
          float a = abs(sin(p.x * 2.1 + t * 1.3 + 1.7 * sin(p.y * 1.3 - t * 0.6) + 3.0 * vnoise(p * 0.5)));
          float b = abs(sin(p.y * 2.3 - t * 1.1 + 1.9 * sin(p.x * 1.1 + t * 0.7) + 3.0 * vnoise(p * 0.5 + 4.0)));
          float c = abs(sin((p.x * 0.8 + p.y) * 1.6 + t * 0.9 + 1.5 * sin((p.x - p.y * 0.7) * 0.9)));
          return pow(1.0 - min(min(a, b), c), 6.0);
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 suv = (vWp.xz - dom.xy) / dom.zw;
        waterH = texture2D(tS, suv).x;
        wetK = max(texture2D(tWet, suv).r, smoothstep(0.0, 0.03, waterH));
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.52, 0.5, 0.48), wetK);`
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.35, wetK * 0.8);')
      .replace(
        '#include <opaque_fragment>',
        `float cau = caustic(vWp.xz * 1.4, time) * smoothstep(0.05, 0.5, waterH) * exp(-waterH * 0.7);
        outgoingLight += diffuseColor.rgb * cau * 0.9 * max(sunDir.y, 0.0);
        #include <opaque_fragment>`
      );
  };
  return mat;
}

export function buildTerrainMeshes(material) {
  const group = new THREE.Group();
  const add = (xs, zs) => {
    const m = new THREE.Mesh(buildPatch(xs, zs), material);
    m.receiveShadow = true;
    group.add(m);
  };
  // ближняя зона (домен симуляции и его повторы вдоль берега)
  add(range(XMIN, XMAX, LX * 2), range(-ZEND, ZEND, (2 * TILES + 1) * LZ * 2));
  // суша вглубь
  add(grow(XMIN, -1500, 60).reverse(), range(-ZEND, ZEND, 160));
  // берег дальше вдоль побережья
  const farX = grow(XMIN, -1500, 40).reverse().concat(range(XMIN, XMAX, 128).slice(1));
  add(farX, grow(ZEND, 3000, 30));
  add(farX, grow(-ZEND, -3000, 30).reverse());
  return group;
}

export function buildBreakwaterMeshes() {
  const group = new THREE.Group();
  const tex = concreteTexture();
  for (let t = -TILES; t <= TILES; t++)
    for (const w of BREAKWATERS) {
      const depth = 9;
      const geo = new THREE.BoxGeometry(w.hx * 2 + 0.44, depth, w.hz * 2 + 0.44); // чуть шире растра, чтобы закрыть ступеньки сетки
      const uv = geo.attributes.uv;
      // масштаб текстуры ~ по метрам
      const sizes = [[w.hz * 2, depth], [w.hz * 2, depth], [w.hx * 2, w.hz * 2], [w.hx * 2, w.hz * 2], [w.hx * 2, depth], [w.hx * 2, depth]];
      for (let f = 0; f < 6; f++)
        for (let v = 0; v < 4; v++) {
          const i = f * 4 + v;
          uv.setXY(i, (uv.getX(i) * sizes[f][0]) / 3, (uv.getY(i) * sizes[f][1]) / 3);
        }
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, color: 0xc9c7c0 }));
      m.position.set(w.cx, w.top - depth / 2, w.cz + t * LZ);
      m.rotation.y = -w.angle;
      m.castShadow = m.receiveShadow = true;
      group.add(m);
    }
  return group;
}
