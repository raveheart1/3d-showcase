/**
 * Cube — the Phase 1 shell fixture. Exercises the whole contract: every
 * widget type, presets, URL state, quality table, and the full post stack
 * (an emissive edge frame so bloom has something to chew on). It is meant to
 * look deliberate: three-point lighting, soft shadows, restrained palette.
 */
import {
  BoxGeometry,
  CircleGeometry,
  Color,
  DirectionalLight,
  GridHelper,
  Group,
  Mesh,
  MeshStandardMaterial,
  PointLight,
  Scene,
} from 'three';
import type { Demo, DemoContext, ParamSchema, Vec3 } from '../../core/contract';
import { OrbitCamera } from '../../core/controls';
import type { QualityLevel } from '../../core/quality';

const ACCENT = '#7fd8ff';

/** per-level numeric tables — each demo declares its own */
const SHADOW_MAP_SIZE: Readonly<Record<QualityLevel, number>> = {
  low: 512,
  medium: 1024,
  high: 2048,
  ultra: 2048,
};

const BASE_Y = 0.62;
const BOUNCE_TIME = 0.7;
const BOUNCE_HEIGHT = 0.9;

type Finish = 'studio' | 'noir' | 'daylight';

export class CubeDemo implements Demo {
  readonly id = 'cube';
  readonly title = 'Cube';
  readonly blurb = 'The shell fixture: one honest cube through the whole pipeline.';
  readonly tags = ['three.js', 'lighting', 'fixture'] as const;
  readonly requires = ['webgl2'] as const;
  readonly audioReactive = false;
  readonly accent = ACCENT;
  readonly renderScale = { low: 0.75, medium: 1, high: 1, ultra: 1 } as const;
  readonly help = {
    description:
      'A path-traced look without the path tracer: a single cube lit by a three-point rig with ' +
      'PCF-soft shadow mapping, rendered into a half-float HDR target, then pushed through the ' +
      'shared chain — 6-mip filtered bloom, ACES filmic tonemapping, sub-pixel chromatic ' +
      'aberration, vignette, shadow-weighted grain, and an 8x8 Bayer dither before the sRGB ' +
      'output transform. It exists to prove the shell: params, URL state, disposal.',
    source: 'src/demos/cube/index.ts',
  } as const;

  readonly params: ParamSchema = {
    params: [
      { kind: 'slider', key: 'speed', label: 'spin', min: 0, max: 4, step: 0.05, default: 1, unit: 'x' },
      { kind: 'slider', key: 'size', label: 'size', min: 0.5, max: 2, step: 0.05, default: 1 },
      { kind: 'slider', key: 'metalness', label: 'metal', min: 0, max: 1, step: 0.01, default: 0.6 },
      { kind: 'slider', key: 'roughness', label: 'rough', min: 0, max: 1, step: 0.01, default: 0.35 },
      { kind: 'color', key: 'color', label: 'color', default: '#c8ccd4' },
      {
        kind: 'select',
        key: 'finish',
        label: 'finish',
        options: [
          { value: 'studio', label: 'studio' },
          { value: 'noir', label: 'noir' },
          { value: 'daylight', label: 'daylight' },
        ],
        default: 'studio',
      },
      { kind: 'toggle', key: 'wireframe', label: 'wire', default: false },
      { kind: 'toggle', key: 'glowFrame', label: 'glow frame', default: true },
      { kind: 'vec3', key: 'lightDir', label: 'key dir', default: [2.5, 3.5, 1.5], step: 0.1, min: -8, max: 8 },
      { kind: 'slider', key: 'bloom', label: 'bloom', min: 0, max: 2, step: 0.05, default: 0.7 },
      { kind: 'slider', key: 'exposure', label: 'exposure', min: 0.2, max: 2, step: 0.05, default: 1 },
      { kind: 'button', key: 'flip', label: 'flip it' },
    ],
    presets: [
      { name: 'default', values: {} },
      {
        name: 'neon',
        values: {
          color: '#101318',
          metalness: 0.9,
          roughness: 0.2,
          finish: 'noir',
          glowFrame: true,
          wireframe: false,
          bloom: 1.3,
          exposure: 1.1,
        },
      },
      {
        name: 'clay',
        values: {
          color: '#c9946a',
          metalness: 0.05,
          roughness: 0.85,
          finish: 'daylight',
          glowFrame: false,
          wireframe: false,
          bloom: 0.15,
          exposure: 1.0,
        },
      },
      {
        name: 'ghost',
        values: {
          color: '#2a2e38',
          metalness: 0.2,
          roughness: 0.5,
          finish: 'noir',
          glowFrame: false,
          wireframe: true,
          bloom: 0.9,
          exposure: 0.9,
        },
      },
    ],
  };

  private ctx!: DemoContext;
  private spinGroup!: Group;
  private cube!: Mesh;
  private cubeMat!: MeshStandardMaterial;
  private wire!: Mesh;
  private frameGroup!: Group;
  private keyLight!: DirectionalLight;
  private rimLight!: PointLight;
  private fillLight!: PointLight;
  private controls!: OrbitCamera;
  private bounceT = -1;

  async init(ctx: DemoContext): Promise<void> {
    this.ctx = ctx;
    const { scene, tracker } = ctx;
    (scene as Scene).background = new Color(0x0a0a0c);

    // --- floor + grid
    const floorMat = tracker.material(
      new MeshStandardMaterial({ color: 0x111116, roughness: 0.95, metalness: 0 }),
    );
    const floor = new Mesh(tracker.geometry(new CircleGeometry(9, 72)), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    const grid = new GridHelper(18, 36, 0x1d1d26, 0x14141b);
    tracker.geometry(grid.geometry);
    tracker.material(grid.material);
    grid.position.y = 0.001;
    scene.add(grid);

    // --- cube + wireframe overlay + emissive edge frame
    this.spinGroup = new Group();
    this.spinGroup.position.y = BASE_Y;
    scene.add(this.spinGroup);

    const boxGeo = tracker.geometry(new BoxGeometry(1, 1, 1));
    this.cubeMat = tracker.material(
      new MeshStandardMaterial({ color: 0xc8ccd4, metalness: 0.6, roughness: 0.35 }),
    );
    this.cube = new Mesh(boxGeo, this.cubeMat);
    this.cube.castShadow = true;
    this.spinGroup.add(this.cube);

    const wireMat = tracker.material(
      new MeshStandardMaterial({
        color: new Color(ACCENT),
        wireframe: true,
        metalness: 0,
        roughness: 1,
      }),
    );
    this.wire = new Mesh(boxGeo, wireMat);
    this.wire.scale.setScalar(1.003);
    this.wire.visible = false;
    this.spinGroup.add(this.wire);

    this.frameGroup = this.buildEdgeFrame();
    this.spinGroup.add(this.frameGroup);

    // --- three-point rig
    this.keyLight = new DirectionalLight(0xfff2e0, 3.2);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(SHADOW_MAP_SIZE[ctx.quality], SHADOW_MAP_SIZE[ctx.quality]);
    this.keyLight.shadow.camera.left = -3;
    this.keyLight.shadow.camera.right = 3;
    this.keyLight.shadow.camera.top = 3;
    this.keyLight.shadow.camera.bottom = -3;
    this.keyLight.shadow.camera.far = 20;
    this.keyLight.shadow.bias = -0.0004;
    this.keyLight.shadow.radius = 6;
    scene.add(this.keyLight);

    this.rimLight = new PointLight(new Color(ACCENT), 26, 0, 2);
    this.rimLight.position.set(-3.2, 2.2, -2.6);
    scene.add(this.rimLight);

    this.fillLight = new PointLight(0x8899bb, 7, 0, 2);
    this.fillLight.position.set(1.5, 1.2, 3.5);
    scene.add(this.fillLight);

    // --- camera
    this.controls = new OrbitCamera(ctx.camera, ctx.renderer.domElement, {
      radius: 4.1,
      theta: 0.65,
      phi: 1.15,
      minRadius: 2,
      maxRadius: 12,
      signal: ctx.signal,
    });
    this.controls.target.set(0, BASE_Y, 0);

    // --- post defaults tuned for this scene
    ctx.post.settings.bloom.threshold = 0.85;
    ctx.post.settings.bloom.knee = 0.45;

    // apply all current param values (defaults or from URL)
    for (const def of this.params.params) {
      if (def.kind === 'button') continue;
      this.onParamChange(def.key, ctx.params[def.key] ?? def.default);
    }
  }

  /** 12 thin emissive bars along the cube edges — bloom fuel. */
  private buildEdgeFrame(): Group {
    const { tracker } = this.ctx;
    const group = new Group();
    const t = 0.022;
    const barMat = tracker.material(
      new MeshStandardMaterial({
        color: 0x000000,
        emissive: new Color(ACCENT),
        emissiveIntensity: 3.2,
        roughness: 0.4,
        metalness: 0,
      }),
    );
    const geoX = tracker.geometry(new BoxGeometry(1 + t, t, t));
    const geoY = tracker.geometry(new BoxGeometry(t, 1 + t, t));
    const geoZ = tracker.geometry(new BoxGeometry(t, t, 1 + t));
    for (const a of [-0.5, 0.5]) {
      for (const b of [-0.5, 0.5]) {
        const ex = new Mesh(geoX, barMat);
        ex.position.set(0, a, b);
        const ey = new Mesh(geoY, barMat);
        ey.position.set(a, 0, b);
        const ez = new Mesh(geoZ, barMat);
        ez.position.set(a, b, 0);
        group.add(ex, ey, ez);
      }
    }
    return group;
  }

  update(dt: number, _elapsed: number, _frame: number): void {
    this.controls.update(dt);
    const speed = Number(this.ctx.params['speed'] ?? 1);
    this.spinGroup.rotation.y += dt * speed * 0.9;
    this.spinGroup.rotation.x = Math.sin(_elapsed * 0.3) * 0.08;

    if (this.bounceT >= 0) {
      this.bounceT += dt;
      const t = this.bounceT / BOUNCE_TIME;
      if (t >= 1) {
        this.bounceT = -1;
        this.spinGroup.position.y = BASE_Y;
      } else {
        this.spinGroup.position.y = BASE_Y + BOUNCE_HEIGHT * 4 * t * (1 - t);
      }
    }
  }

  resize(_w: number, _h: number, _dpr: number): void {
    // aspect handled by the runtime; nothing demo-specific to redo
  }

  onParamChange(key: string, value: unknown): void {
    const p = this.ctx?.params;
    switch (key) {
      case 'size':
        this.spinGroup.scale.setScalar(Number(value));
        break;
      case 'metalness':
        this.cubeMat.metalness = Number(value);
        break;
      case 'roughness':
        this.cubeMat.roughness = Number(value);
        break;
      case 'color':
        this.cubeMat.color.set(String(value));
        break;
      case 'wireframe':
        this.wire.visible = Boolean(value);
        break;
      case 'glowFrame':
        this.frameGroup.visible = Boolean(value);
        break;
      case 'finish':
        this.applyFinish(value as Finish);
        break;
      case 'lightDir': {
        const v = value as Vec3;
        this.keyLight.position.set(v[0], v[1], v[2]);
        break;
      }
      case 'bloom':
        this.ctx.post.settings.bloom.intensity = Number(value);
        break;
      case 'exposure':
        this.ctx.post.settings.tonemap.exposure = Number(value);
        break;
      case 'flip':
        if (this.bounceT < 0) this.bounceT = 0;
        break;
      case 'speed':
        break; // read live in update()
      default:
        void p;
        break;
    }
  }

  private applyFinish(finish: Finish): void {
    switch (finish) {
      case 'studio':
        this.keyLight.intensity = 3.2;
        this.keyLight.color.set(0xfff2e0);
        this.rimLight.intensity = 26;
        this.fillLight.intensity = 7;
        break;
      case 'noir':
        this.keyLight.intensity = 1.1;
        this.keyLight.color.set(0xdfe8ff);
        this.rimLight.intensity = 46;
        this.fillLight.intensity = 2;
        break;
      case 'daylight':
        this.keyLight.intensity = 4.6;
        this.keyLight.color.set(0xffffff);
        this.rimLight.intensity = 10;
        this.fillLight.intensity = 12;
        break;
    }
  }

  onQualityChange(level: QualityLevel): void {
    const size = SHADOW_MAP_SIZE[level];
    this.keyLight.shadow.mapSize.set(size, size);
    this.keyLight.shadow.map?.dispose();
    this.keyLight.shadow.map = null;
  }

  hudLines(): string[] {
    const speed = Number(this.ctx.params['speed'] ?? 1);
    return [
      `spin ${(speed * 0.9).toFixed(2)} rad/s`,
      `seed ${this.ctx.rng.seed}`,
      `bounce ${this.bounceT >= 0 ? 'active' : 'idle'}`,
    ];
  }

  dispose(): void {
    // tracker kills geometry/materials; shadow maps are renderer-owned
    this.keyLight.shadow.map?.dispose();
    this.keyLight.shadow.map = null;
  }
}

export const cubeDemo = new CubeDemo();
