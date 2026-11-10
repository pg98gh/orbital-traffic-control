import type { Renderer, RendererInit } from './types.js';

declare const __CESIUM_VERSION__: string;
export const CESIUM_BASE_URL = `/cesium/${__CESIUM_VERSION__}/`;

/**
 * Lädt Cesium erst nach dem Rendern der App-Shell (dynamischer Import, eigener Chunk).
 * CESIUM_BASE_URL muss gesetzt sein, bevor das Cesium-Modul ausgewertet wird.
 */
export async function create3D(init: RendererInit): Promise<Renderer> {
  (globalThis as unknown as { CESIUM_BASE_URL: string }).CESIUM_BASE_URL = CESIUM_BASE_URL;
  const { Globe3D } = await import('./globe3d.js');
  return new Globe3D(init);
}

export async function create2D(init: RendererInit): Promise<Renderer> {
  const { Map2D } = await import('./map2d.js');
  return new Map2D(init, CESIUM_BASE_URL);
}

/** WebGL-Erkennung ohne Cesium zu laden. */
export function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}
