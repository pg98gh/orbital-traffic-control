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

export interface WebGLProbe {
  available: boolean;
  /** Software-Rasterisierung ohne GPU → sehr langsam, startet in Qualitätsstufe „Niedrig“ */
  software: boolean;
}

const SOFTWARE_RENDERER = /llvmpipe|softpipe|swiftshader|software|basic render/i;

/** WebGL-Erkennung ohne Cesium zu laden. */
export function probeWebGL(): WebGLProbe {
  try {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return { available: false, software: false };
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(
      info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    );
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { available: true, software: SOFTWARE_RENDERER.test(renderer) };
  } catch {
    return { available: false, software: false };
  }
}
