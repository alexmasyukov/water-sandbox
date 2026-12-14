import * as THREE from 'three';

// Сетка симуляции: X — от берега в море, Z — вдоль берега (периодична).
export const NX = 512;
export const NZ = 256;
export const DX = 0.25;
export const LX = NX * DX; // 128 м
export const LZ = NZ * DX; // 64 м
export const XMIN = -40;
export const XMAX = XMIN + LX;
export const ZMIN = -LZ / 2;
export const ZMAX = LZ / 2;
export const G = 9.81;
export const SIM_DT = 1 / 180;
export const TILES = 2; // повторов домена вдоль берега в каждую сторону (только рендер)
export const ZEND = (TILES + 0.5) * LZ;
export const MAX_BODIES = 64;
export const NWAVES = 8;
export const GEN_WIDTH = 14; // ширина зоны генерации волн у правой границы

export const SUN_DIR = new THREE.Vector3(0.6, 0.5, -0.62).normalize();
export const SUN_COLOR = new THREE.Color(1.0, 0.93, 0.82);
export const FOG_COLOR = new THREE.Color(0.66, 0.78, 0.9);
