/**
 * DEMO 5 aircraft — procedural low-poly high-wing monoplane, flat-shaded.
 * Body axes follow the flight model: +x right, +y up, +z nose-forward.
 * Elevator/ailerons/rudder are separate pivoted meshes driven live by the
 * control state; the prop spins with throttle+airspeed; a small instrument
 * panel (canvas texture) sits in the cockpit for the cockpit camera.
 */
import {
  BoxGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  SphereGeometry,
} from 'three';
import type { ResourceTracker } from '../../core/tracker';

export class Aircraft {
  readonly group = new Group();
  private prop = new Group();
  private aileronL!: Mesh;
  private aileronR!: Mesh;
  private elevator!: Mesh;
  private rudder!: Mesh;
  private propAngle = 0;
  private shell: Mesh[] = []; // hidden around the pilot's head in cockpit view

  readonly panelGroup = new Group();
  private panelCanvas: HTMLCanvasElement;
  private panelCtx: CanvasRenderingContext2D;
  private panelTex: CanvasTexture;

  constructor(tracker: ResourceTracker) {
    const cream = tracker.material(
      new MeshStandardMaterial({ color: new Color(0.8, 0.77, 0.7), flatShading: true, roughness: 0.65 }),
    );
    const red = tracker.material(
      new MeshStandardMaterial({ color: new Color(0.62, 0.14, 0.1), flatShading: true, roughness: 0.55 }),
    );
    const dark = tracker.material(
      new MeshStandardMaterial({ color: new Color(0.1, 0.1, 0.11), flatShading: true, roughness: 0.5 }),
    );
    const glass = tracker.material(
      new MeshStandardMaterial({ color: new Color(0.07, 0.1, 0.13), flatShading: true, roughness: 0.15, metalness: 0.4 }),
    );

    // --- fuselage (nose +z)
    const fusGeo = tracker.geometry(new CylinderGeometry(0.42, 0.26, 6.2, 6));
    fusGeo.rotateX(Math.PI / 2);
    const fus = new Mesh(fusGeo, cream);
    fus.position.set(0, 0.15, -0.2);
    this.group.add(fus);

    // --- cabin hump
    const cabinGeo = tracker.geometry(new BoxGeometry(0.95, 0.55, 1.9));
    const cabin = new Mesh(cabinGeo, cream);
    cabin.position.set(0, 0.6, 1.15);
    this.group.add(cabin);

    // --- canopy glass
    const canGeo = tracker.geometry(new SphereGeometry(0.5, 8, 6));
    canGeo.scale(0.9, 0.65, 1.7);
    const canopy = new Mesh(canGeo, glass);
    canopy.position.set(0, 0.78, 1.15);
    this.group.add(canopy);
    this.shell = [fus, cabin, canopy];

    // --- spinner + prop
    const spinGeo = tracker.geometry(new ConeGeometry(0.3, 0.75, 8));
    spinGeo.rotateX(Math.PI / 2);
    const spinner = new Mesh(spinGeo, red);
    spinner.position.set(0, 0.15, 3.25);
    this.group.add(spinner);
    const bladeGeo = tracker.geometry(new BoxGeometry(0.16, 2.1, 0.05));
    const blade1 = new Mesh(bladeGeo, dark);
    const blade2 = new Mesh(bladeGeo, dark);
    blade2.rotation.z = Math.PI / 2;
    this.prop.add(blade1, blade2);
    this.prop.position.set(0, 0.15, 3.3);
    this.group.add(this.prop);

    // --- main wing (high-wing)
    const wingGeo = tracker.geometry(new BoxGeometry(10.2, 0.14, 1.55));
    const wing = new Mesh(wingGeo, cream);
    wing.position.set(0, 0.82, 0.55);
    this.group.add(wing);

    // --- wing struts
    const strutGeo = tracker.geometry(new CylinderGeometry(0.04, 0.04, 1.15, 4));
    for (const sideX of [-1.6, 1.6]) {
      const strut = new Mesh(strutGeo, cream);
      strut.position.set(sideX, 0.25, 0.75);
      strut.rotation.z = sideX > 0 ? 0.35 : -0.35;
      this.group.add(strut);
    }

    // --- ailerons (pivot at leading edge)
    const ailGeo = tracker.geometry(new BoxGeometry(2.3, 0.09, 0.5));
    ailGeo.translate(0, 0, 0.25);
    this.aileronL = new Mesh(ailGeo, red);
    this.aileronL.position.set(-3.5, 0.82, 1.07);
    this.aileronR = new Mesh(ailGeo, red);
    this.aileronR.position.set(3.5, 0.82, 1.07);
    this.group.add(this.aileronL, this.aileronR);

    // --- horizontal stabilizer + elevator
    const stabGeo = tracker.geometry(new BoxGeometry(3.4, 0.09, 0.95));
    const stab = new Mesh(stabGeo, cream);
    stab.position.set(0, 0.28, -2.75);
    this.group.add(stab);
    const elevGeo = tracker.geometry(new BoxGeometry(3.4, 0.07, 0.55));
    elevGeo.translate(0, 0, -0.275);
    this.elevator = new Mesh(elevGeo, red);
    this.elevator.position.set(0, 0.28, -3.22);
    this.group.add(this.elevator);

    // --- vertical fin + rudder
    const finGeo = tracker.geometry(new BoxGeometry(0.11, 1.35, 1.25));
    const fin = new Mesh(finGeo, cream);
    fin.position.set(0, 0.85, -2.85);
    this.group.add(fin);
    const rudGeo = tracker.geometry(new BoxGeometry(0.09, 1.25, 0.55));
    rudGeo.translate(0, 0, -0.275);
    this.rudder = new Mesh(rudGeo, red);
    this.rudder.position.set(0, 0.85, -3.47);
    this.group.add(this.rudder);

    // --- tail cone tip
    const tailGeo = tracker.geometry(new ConeGeometry(0.26, 0.8, 6));
    tailGeo.rotateX(-Math.PI / 2);
    const tail = new Mesh(tailGeo, red);
    tail.position.set(0, 0.15, -3.7);
    this.group.add(tail);

    // --- fixed gear
    const gearGeo = tracker.geometry(new CylinderGeometry(0.05, 0.05, 0.85, 4));
    const wheelGeo = tracker.geometry(new CylinderGeometry(0.3, 0.3, 0.2, 8));
    wheelGeo.rotateZ(Math.PI / 2);
    for (const sideX of [-1.05, 1.05]) {
      const strut = new Mesh(gearGeo, dark);
      strut.position.set(sideX, -0.55, 0.9);
      strut.rotation.z = sideX > 0 ? -0.5 : 0.5;
      this.group.add(strut);
      const wheel = new Mesh(wheelGeo, dark);
      wheel.position.set(sideX * 1.35, -0.95, 0.9);
      this.group.add(wheel);
    }
    const noseStrut = new Mesh(gearGeo, dark);
    noseStrut.position.set(0, -0.5, 2.3);
    this.group.add(noseStrut);
    const noseWheelGeo = tracker.geometry(new CylinderGeometry(0.24, 0.24, 0.16, 8));
    noseWheelGeo.rotateZ(Math.PI / 2);
    const noseWheel = new Mesh(noseWheelGeo, dark);
    noseWheel.position.set(0, -0.88, 2.3);
    this.group.add(noseWheel);

    // --- cockpit panel (visible in cockpit camera mode)
    const panelBaseGeo = tracker.geometry(new BoxGeometry(0.9, 0.36, 0.06));
    const panelBase = new Mesh(panelBaseGeo, dark);
    this.panelGroup.add(panelBase);
    this.panelCanvas = document.createElement('canvas');
    this.panelCanvas.width = 512;
    this.panelCanvas.height = 192;
    const pctx = this.panelCanvas.getContext('2d');
    if (pctx === null) throw new Error('2d context unavailable');
    this.panelCtx = pctx;
    this.panelTex = tracker.texture(new CanvasTexture(this.panelCanvas));
    const screenGeo = tracker.geometry(new PlaneGeometry(0.82, 0.3));
    const screen = new Mesh(screenGeo, tracker.material(
      new MeshBasicMaterial({ map: this.panelTex }),
    ));
    screen.position.set(0, 0.005, -0.036);
    screen.rotation.y = Math.PI;
    this.panelGroup.add(screen);
    this.panelGroup.position.set(0, 0.55, 1.95);
    this.panelGroup.rotation.x = 0.35;
    this.panelGroup.visible = false;
    this.group.add(this.panelGroup);

    this.drawPanel(0, 0, 0, 0, 0);
  }

  /** deflect the control surfaces (control units, -1..1) */
  setDeflections(elevator: number, aileron: number, rudder: number): void {
    this.elevator.rotation.x = -elevator * 0.5;
    this.aileronL.rotation.x = aileron * 0.55;
    this.aileronR.rotation.x = -aileron * 0.55;
    this.rudder.rotation.y = -rudder * 0.5;
  }

  /** prop spin: idle at throttle 0, fast at full; a stopped engine windmills */
  updateProp(dt: number, throttle: number, airspeed: number): void {
    const rpm = 12 + throttle * 130 + Math.min(40, airspeed * 0.25);
    this.propAngle += rpm * dt;
    this.prop.rotation.z = this.propAngle;
  }

  setPanelVisible(v: boolean): void {
    this.panelGroup.visible = v;
  }

  /** hide fuselage/cabin/canopy around the pilot's head (cockpit camera) */
  setShellVisible(v: boolean): void {
    for (const m of this.shell) m.visible = v;
  }

  /** redraw the cockpit screen (call at ~15 Hz) */
  drawPanel(ias: number, alt: number, hdg: number, roll: number, pitch: number): void {
    const c = this.panelCtx;
    const W = 512;
    const H = 192;
    c.fillStyle = '#0b0d10';
    c.fillRect(0, 0, W, H);

    // --- attitude ball (left)
    const cx = 96;
    const cy = 96;
    const r = 74;
    c.save();
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.clip();
    c.translate(cx, cy);
    c.rotate(-roll);
    const pitchPx = (pitch / (Math.PI / 2)) * r;
    c.translate(0, pitchPx);
    c.fillStyle = '#5f8fc4';
    c.fillRect(-r * 2, -r * 4, r * 4, r * 4);
    c.fillStyle = '#7a5b34';
    c.fillRect(-r * 2, 0, r * 4, r * 4);
    c.strokeStyle = '#e8e8e8';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(-r * 2, 0);
    c.lineTo(r * 2, 0);
    c.stroke();
    c.restore();
    // fixed reference marks
    c.strokeStyle = '#ffc76a';
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(cx - 34, cy);
    c.lineTo(cx - 12, cy);
    c.lineTo(cx, cy + 9);
    c.lineTo(cx + 12, cy);
    c.lineTo(cx + 34, cy);
    c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.25)';
    c.lineWidth = 1;
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.stroke();

    // --- digital readouts (right)
    c.fillStyle = '#ffc76a';
    c.font = '600 22px ui-monospace, Menlo, monospace';
    c.textAlign = 'left';
    const deg = 180 / Math.PI;
    c.fillText('IAS', 200, 52);
    c.fillText('ALT', 200, 92);
    c.fillText('HDG', 200, 132);
    c.fillStyle = '#e8e8e8';
    c.font = '28px ui-monospace, Menlo, monospace';
    c.textAlign = 'right';
    c.fillText(`${Math.round(ias)}`, 330, 54);
    c.fillText(`${Math.round(alt)}`, 330, 94);
    c.fillText(`${String(Math.round((hdg * deg + 360) % 360)).padStart(3, '0')}`, 330, 134);
    c.fillStyle = '#6a6a72';
    c.font = '18px ui-monospace, Menlo, monospace';
    c.fillText('m/s', 392, 54);
    c.fillText('m', 392, 94);
    this.panelTex.needsUpdate = true;
  }
}
