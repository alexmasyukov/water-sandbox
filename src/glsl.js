import { NWAVES } from './config.js';

export const NOISE_GLSL = /* glsl */ `
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), u.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
`;

export const SKY_GLSL = /* glsl */ `
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform vec3 fogColor;
uniform float time;
uniform vec2 windVec;
vec3 skyColor(vec3 d, float sunDisk) {
  float h = max(d.y, 0.0);
  vec3 zen = vec3(0.1, 0.27, 0.66);
  vec3 c = mix(fogColor, zen, pow(h, 0.55));
  float s = max(dot(d, sunDir), 0.0);
  c += sunColor * (pow(s, 6.0) * 0.18 + pow(s, 60.0) * 0.5);
  c += sunColor * sunDisk * smoothstep(0.9994, 0.9997, s) * 40.0;
  if (d.y > 0.02) {
    vec2 p = d.xz / (d.y + 0.08) * 0.7 + windVec * time * 0.0012 + 3.0;
    float cl = fbm(p);
    float m = smoothstep(0.55, 0.85, cl) * smoothstep(0.02, 0.2, d.y);
    vec3 cc = mix(vec3(0.95, 0.96, 1.0), vec3(1.0, 0.97, 0.9) * 1.25, pow(s, 3.0));
    c = mix(c, cc, m * 0.7);
  }
  return c;
}
`;

// Набегающие волны (зыбь): одна и та же функция для волнопродуктора симуляции и для дальнего океана.
export const SWELL_GLSL = /* glsl */ `
uniform vec4 waves[${NWAVES}]; // kx, kz, omega, amp
uniform float wphase[${NWAVES}];
uniform float cOverH;
float swell(vec2 p, float t, out vec2 vel, out vec2 grad) {
  float e = 0.0; vel = vec2(0.0); grad = vec2(0.0);
  for (int i = 0; i < ${NWAVES}; i++) {
    vec4 w = waves[i];
    float ph = dot(w.xy, p) + w.z * t + wphase[i];
    float s = w.w * sin(ph);
    e += s;
    vel -= s * cOverH * normalize(w.xy);
    grad += w.w * cos(ph) * w.xy;
  }
  return e;
}
`;
