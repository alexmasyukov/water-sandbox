// Бассейн: X — от берега к волнопродуктору, Y — вверх, Z — поперёк. Мировые единицы — метры.
export const DX = 0.08; // размер ячейки сетки
export const GX = 180, GY = 40, GZ = 64;
export const LX = GX * DX, LY = GY * DX, LZ = GZ * DX; // 14.4 × 3.2 × 5.12 м
export const WATER_LEVEL = 1.0;
export const SPACING = 0.66; // начальный шаг частиц в ячейках
export const RHO0 = 1 / SPACING ** 3; // плотность покоя (частиц на ячейку)
export const MAX_PARTICLES = 262144;
export const MAX_BODIES = 32;
export const SUB_DT = 1 / 300;
export const G = 9.81;
export const PARTICLE_MASS = (1000 * DX ** 3) / RHO0; // кг
export const PADDLE_X = 13.75, PADDLE_HALF = 0.3; // волнопродуктор (поршень)
export const SUN_DIR = (() => { const v = [0.45, 0.62, -0.64]; const l = Math.hypot(...v); return v.map((a) => a / l); })();

// статичные волнорезы: центр, полуразмеры, поворот вокруг Y
export const BREAKWATERS = [
  { c: [6.2, 0.6, 1.3], h: [2.0, 0.7, 0.2], yaw: 0 },
  { c: [9.4, 0.55, 3.6], h: [0.25, 0.7, 1.0], yaw: 0.2 },
];

export function terrainH(x, z) {
  const xs = x + 0.35 * Math.sin(z * 1.2272 + 1.0) + 0.12 * Math.sin(z * 3.68 + 0.4);
  const s = Math.min(1, Math.max(0, (9.2 - xs) / 7.0));
  return 0.2 + 1.3 * s * s * (3 - 2 * s) + 0.02 * Math.sin(x * 5 + z * 3) * Math.sin(z * 4 - x * 2);
}
export const TERRAIN_WGSL = /* wgsl */ `
fn terrainH(x: f32, z: f32) -> f32 {
  let xs = x + 0.35 * sin(z * 1.2272 + 1.0) + 0.12 * sin(z * 3.68 + 0.4);
  let s = clamp((9.2 - xs) / 7.0, 0.0, 1.0);
  return 0.2 + 1.3 * s * s * (3.0 - 2.0 * s) + 0.02 * sin(x * 5.0 + z * 3.0) * sin(z * 4.0 - x * 2.0);
}
`;
