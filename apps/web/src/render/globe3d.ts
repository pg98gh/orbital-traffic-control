import { Cartesian2, Cartesian3, Color, Math as CMath, NearFarScalar } from '@cesium/core';
import {
  BlendOption,
  Cartographic,
  CesiumWidget,
  ImageryLayer,
  LabelCollection,
  LabelStyle,
  PointPrimitiveCollection,
  PolylineCollection,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  TileMapServiceImageryProvider,
  VerticalOrigin,
  buildModuleUrl,
  type Label,
  type PointPrimitive,
  type Polyline,
} from '@cesium/engine';
import '@cesium/engine/Source/Widget/CesiumWidget.css';
import '../cesium-credits.css';
import type { TierSettings } from '../lib/quality.js';
import type { CameraView, Renderer, RendererInit } from './types.js';

type Cartesian2T = InstanceType<typeof Cartesian2>;
type Cartesian3T = InstanceType<typeof Cartesian3>;

const scratch = new Cartesian3();

/**
 * 3D-Globus mit CesiumJS ohne Ion (ADR-002): gebündelte Natural-Earth-II-Textur, Objekte als
 * PointPrimitiveCollection (nie Entity-API), Positionen in-place aktualisiert, requestRenderMode.
 */
export class Globe3D implements Renderer {
  readonly kind = '3d' as const;
  private readonly widget: CesiumWidget;
  private readonly points: PointPrimitiveCollection;
  private readonly prims: PointPrimitive[] = [];
  private readonly lines: PolylineCollection;
  private readonly labels: LabelCollection;
  private readonly stationLabels = new Map<number, Label>();
  private selectedLabel: Label | null = null;
  private track: Polyline | null = null;
  private observer: PointPrimitive | null = null;
  private mask: Uint8Array | null = null;
  private valid: Uint8Array;
  private selected: number | null = null;
  private readonly handler: ScreenSpaceEventHandler;
  private frameCb: ((t: number, durationMs: number) => void) | null = null;
  private renderStart = 0;
  private lastPointerType = 'mouse';

  constructor(private readonly init: RendererInit) {
    const baseLayer = ImageryLayer.fromProviderAsync(
      TileMapServiceImageryProvider.fromUrl(buildModuleUrl('Assets/Textures/NaturalEarthII')),
      {},
    );
    this.widget = new CesiumWidget(init.container, {
      baseLayer,
      requestRenderMode: true,
      maximumRenderTimeChange: Number.POSITIVE_INFINITY,
      useBrowserRecommendedResolution: false,
      shouldAnimate: false,
      scene3DOnly: true,
      contextOptions: { webgl: { powerPreference: 'high-performance' } },
    });
    const scene = this.widget.scene;
    scene.globe.showGroundAtmosphere = init.settings.atmosphere;
    scene.highDynamicRange = false;
    scene.screenSpaceCameraController.minimumZoomDistance = 200_000;
    scene.screenSpaceCameraController.maximumZoomDistance = 2_000_000_000;

    this.points = scene.primitives.add(
      new PointPrimitiveCollection({ blendOption: BlendOption.OPAQUE }),
    ) as PointPrimitiveCollection;
    this.lines = scene.primitives.add(new PolylineCollection()) as PolylineCollection;
    this.labels = scene.primitives.add(new LabelCollection()) as LabelCollection;

    const n = init.categoryIndex.length;
    this.valid = new Uint8Array(n);
    const colors = init.colors.map((c) => Color.fromCssColorString(c));
    const scaler = new NearFarScalar(1.5e6, 1.6, 8e7, 0.7);
    for (let i = 0; i < n; i++) {
      const cat = init.categories[init.categoryIndex[i] ?? 0];
      this.prims.push(
        this.points.add({
          id: i,
          position: Cartesian3.ZERO,
          color: colors[init.categoryIndex[i] ?? 0] ?? Color.WHITE,
          pixelSize: cat === 'station' ? 7 : cat === 'debris' ? 2.5 : 3.5,
          scaleByDistance: scaler,
          show: false,
        }),
      );
      if (cat === 'station') {
        this.stationLabels.set(i, this.makeLabel(init.names[i] ?? '', 0.8));
      }
    }

    this.handler = new ScreenSpaceEventHandler(scene.canvas);
    scene.canvas.addEventListener('pointerdown', (e) => {
      this.lastPointerType = e.pointerType;
    });
    this.handler.setInputAction((movement: { position: Cartesian2T }) => {
      const size = this.lastPointerType === 'touch' ? 48 : 12; // Toleranz ≥ 24 px Radius bei Touch
      const picked = scene.pick(movement.position, size, size) as
        { primitive?: unknown; id?: unknown } | undefined;
      const id = picked && picked.primitive && typeof picked.id === 'number' ? picked.id : null;
      init.onPick(id);
    }, ScreenSpaceEventType.LEFT_CLICK);

    scene.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      init.onContextLost();
    });
    scene.preRender.addEventListener(() => {
      this.renderStart = performance.now();
    });
    scene.postRender.addEventListener(() => {
      const now = performance.now();
      this.frameCb?.(now, now - this.renderStart);
    });

    if (init.camera) this.setCamera(init.camera, false);
    else this.setCamera({ lonDeg: 10, latDeg: 30, heightKm: 25_000 }, false);
    this.applySettings(init.settings);
  }

  private makeLabel(text: string, scale: number): Label {
    return this.labels.add({
      text, // Cesium rendert Labels als Text in eine Textur, kein HTML
      font: '600 14px system-ui, sans-serif',
      fillColor: Color.WHITE,
      outlineColor: Color.BLACK,
      outlineWidth: 3,
      style: LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: VerticalOrigin.BOTTOM,
      pixelOffset: new Cartesian2(0, -10),
      scale,
      show: false,
      position: Cartesian3.ZERO,
    });
  }

  private setCamera(v: CameraView, fly: boolean): void {
    const destination = Cartesian3.fromDegrees(v.lonDeg, v.latDeg, v.heightKm * 1000);
    if (fly && !this.init.reducedMotion) this.widget.camera.flyTo({ destination, duration: 1.5 });
    else this.widget.camera.setView({ destination });
    this.requestRender();
  }

  updatePositions(ecefKm: Float64Array): void {
    const n = this.prims.length;
    for (let i = 0; i < n; i++) {
      const p = this.prims[i];
      if (!p) continue;
      const x = ecefKm[i * 3] ?? Number.NaN;
      if (Number.isNaN(x)) {
        this.valid[i] = 0;
        p.show = false;
        continue;
      }
      this.valid[i] = 1;
      scratch.x = x * 1000;
      scratch.y = (ecefKm[i * 3 + 1] ?? 0) * 1000;
      scratch.z = (ecefKm[i * 3 + 2] ?? 0) * 1000;
      p.position = scratch;
      p.show = !this.mask || this.mask[i] === 1;
    }
    for (const [i, label] of this.stationLabels) {
      const p = this.prims[i];
      label.show = !!p?.show;
      if (p?.show) label.position = p.position;
    }
    if (this.selectedLabel && this.selected !== null) {
      const p = this.prims[this.selected];
      this.selectedLabel.show = !!p && this.valid[this.selected] === 1;
      if (p) this.selectedLabel.position = p.position;
    }
    this.requestRender();
  }

  setVisibility(mask: Uint8Array): void {
    this.mask = mask;
    for (let i = 0; i < this.prims.length; i++) {
      const p = this.prims[i];
      if (p) p.show = this.valid[i] === 1 && mask[i] === 1;
    }
    this.requestRender();
  }

  setSelected(index: number | null, track: Float64Array | null, flyTo: boolean): void {
    if (this.selected !== null) {
      const prev = this.prims[this.selected];
      if (prev) {
        prev.outlineWidth = 0;
        prev.pixelSize = prev.pixelSize > 8 ? prev.pixelSize - 5 : prev.pixelSize;
      }
    }
    if (this.selectedLabel) {
      this.labels.remove(this.selectedLabel);
      this.selectedLabel = null;
    }
    if (this.track) {
      this.lines.remove(this.track);
      this.track = null;
    }
    this.selected = index;
    if (index !== null) {
      const p = this.prims[index];
      if (p) {
        p.outlineColor = Color.WHITE;
        p.outlineWidth = 2;
        p.pixelSize += 5;
        if (!this.stationLabels.has(index)) {
          this.selectedLabel = this.makeLabel(this.init.names[index] ?? '', 1);
          this.selectedLabel.position = p.position;
          this.selectedLabel.show = this.valid[index] === 1;
        }
        if (flyTo && this.valid[index] === 1) {
          const c = Cartographic.fromCartesian(p.position);
          this.setCamera(
            {
              lonDeg: CMath.toDegrees(c.longitude),
              latDeg: CMath.toDegrees(c.latitude),
              heightKm: Math.max(c.height / 1000 + 8000, 12_000),
            },
            true,
          );
        }
      }
      if (track && track.length >= 6) {
        const positions: Cartesian3T[] = [];
        for (let i = 0; i < track.length; i += 3) {
          positions.push(
            new Cartesian3(
              (track[i] ?? 0) * 1000,
              (track[i + 1] ?? 0) * 1000,
              (track[i + 2] ?? 0) * 1000,
            ),
          );
        }
        this.track = this.lines.add({ positions, width: 1.5, material: undefined });
        this.track.material.uniforms.color = Color.fromCssColorString('#ffd166').withAlpha(0.85);
      }
    }
    this.requestRender();
  }

  setObserver(lat: number | null, lon: number | null): void {
    if (this.observer) {
      this.points.remove(this.observer);
      this.observer = null;
    }
    if (lat !== null && lon !== null) {
      this.observer = this.points.add({
        position: Cartesian3.fromDegrees(lon, lat, 0),
        color: Color.fromCssColorString('#00f5d4'),
        pixelSize: 9,
        outlineColor: Color.BLACK,
        outlineWidth: 2,
      });
    }
    this.requestRender();
  }

  applySettings(s: TierSettings): void {
    const scene = this.widget.scene;
    this.widget.resolutionScale = s.resolutionScale;
    scene.globe.enableLighting = s.lighting;
    scene.globe.showGroundAtmosphere = s.atmosphere;
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = s.atmosphere;
    scene.fog.enabled = s.atmosphere;
    this.requestRender();
  }

  getCamera(): CameraView | null {
    const c = this.widget.camera.positionCartographic;
    return {
      lonDeg: CMath.toDegrees(c.longitude),
      latDeg: CMath.toDegrees(c.latitude),
      heightKm: c.height / 1000,
    };
  }

  requestRender(): void {
    this.widget.scene.requestRender();
  }

  onFrame(cb: (t: number, durationMs: number) => void): void {
    this.frameCb = cb;
  }

  destroy(): void {
    this.handler.destroy();
    this.widget.destroy();
    this.init.container.replaceChildren();
  }
}
