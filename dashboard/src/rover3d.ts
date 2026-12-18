import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export interface Rover3DState {
  leftCmd: number;
  rightCmd: number;
  tiltDeg: number;
  distCm: number | null;
  obsStopCm: number;
  obstacle: boolean;
  estop: boolean;
  mqWarnMask: number;
  warmingUp: boolean;
  connected: boolean;
}

export class Rover3DViewer {
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controls: OrbitControls;
  private grid: THREE.GridHelper;
  private gridOffX = 0;
  private gridOffZ = 0;
  private rover: THREE.Group;
  private sprocketsL: THREE.Mesh[] = [];
  private sprocketsR: THREE.Mesh[] = [];
  private sonarCone: THREE.Mesh;
  private sonarMat: THREE.MeshBasicMaterial;
  private beaconMat: THREE.MeshStandardMaterial;
  private mqRings: THREE.MeshBasicMaterial[] = [];
  private state: Rover3DState = {
    leftCmd: 0,
    rightCmd: 0,
    tiltDeg: 0,
    distCm: null,
    obsStopCm: 25,
    obstacle: false,
    estop: false,
    mqWarnMask: 0,
    warmingUp: true,
    connected: false
  };
  private rafId = 0;
  private paused = false;
  private lastT = performance.now();

  constructor(canvas: HTMLCanvasElement) {
    const w = canvas.clientWidth || 800;
    const h = canvas.clientHeight || 480;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf8fafc);
    this.scene.fog = new THREE.Fog(0xf8fafc, 8, 22);

    this.camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 50);
    this.camera.position.set(4.0, 2.6, 4.3);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setSize(w, h, false);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.target.set(0, 0.35, 0);
    this.controls.enablePan = false;
    this.controls.minDistance = 2.5;
    this.controls.maxDistance = 9.5;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;

    // Studio Lighting
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 0.95));

    const key = new THREE.DirectionalLight(0xffffff, 1.55);
    key.position.set(4.5, 7, 4.2);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 18;
    key.shadow.camera.left = -3.5;
    key.shadow.camera.right = 3.5;
    key.shadow.camera.top = 3.5;
    key.shadow.camera.bottom = -3.5;
    key.shadow.bias = -0.0004;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x38bdf8, 0.5);
    rim.position.set(-5, 3, -4);
    this.scene.add(rim);

    // Shadow Floor + Engineering Grid
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 30),
      new THREE.ShadowMaterial({ opacity: 0.14 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    this.grid = new THREE.GridHelper(18, 36, 0x94a3b8, 0xe2e8f0);
    this.grid.position.y = 0.002;
    this.scene.add(this.grid);

    // Rover Assembly
    this.rover = new THREE.Group();
    const matHull = new THREE.MeshStandardMaterial({ color: 0xf8fafc, metalness: 0.25, roughness: 0.35 });
    const matTrim = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.5, roughness: 0.4 });
    const matTrack = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.15, roughness: 0.85 });
    const matMetal = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85, roughness: 0.25 });
    const matPCB = new THREE.MeshStandardMaterial({ color: 0x0369a1, metalness: 0.2, roughness: 0.45 });
    this.beaconMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xd97706,
      emissiveIntensity: 0.6,
      roughness: 0.2
    });
    this.sonarMat = new THREE.MeshBasicMaterial({
      color: 0x059669,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false
    });

    // Main Chassis + Deck + Roll-bar
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.36, 1.18), matHull);
    chassis.position.set(0, 0.46, 0);
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    this.rover.add(chassis);

    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.06, 0.98), matTrim);
    deck.position.set(-0.04, 0.67, 0);
    deck.castShadow = true;
    this.rover.add(deck);

    // Front Mine-Inspection LED Headlight Bar + Rear Bumper
    const ledMat = new THREE.MeshStandardMaterial({ color: 0xe0f2fe, emissive: 0x38bdf8, emissiveIntensity: 0.7 });
    const ledBar = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.06, 0.76), ledMat);
    ledBar.position.set(1.06, 0.60, 0);
    const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 1.12), matTrim);
    rearBumper.position.set(-1.07, 0.36, 0);
    rearBumper.castShadow = true;
    this.rover.add(ledBar, rearBumper);

    // 4 Track Pods + Sprockets
    const pods: Array<[number, number]> = [
      [-0.72, -0.78], [0.72, -0.78],
      [-0.72,  0.78], [0.72,  0.78]
    ];
    const wheelGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.28, 16);
    wheelGeo.rotateX(Math.PI / 2);

    pods.forEach(([px, pz]) => {
      const pod = new THREE.Group();
      pod.position.set(px, 0.24, pz);

      const belt = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.34, 0.26), matTrack);
      belt.castShadow = true;
      belt.receiveShadow = true;
      pod.add(belt);

      // Tread cleat ribs for mechanical detail
      for (let rx = -0.36; rx <= 0.36; rx += 0.18) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.36, 0.275), matTrim);
        rib.position.x = rx;
        pod.add(rib);
      }

      const w1 = new THREE.Mesh(wheelGeo, matMetal);
      w1.position.x = -0.34;
      w1.castShadow = true;
      const w2 = new THREE.Mesh(wheelGeo, matMetal);
      w2.position.x = 0.34;
      w2.castShadow = true;
      pod.add(w1, w2);

      if (pz < 0) this.sprocketsL.push(w1, w2);
      else this.sprocketsR.push(w1, w2);

      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.12, 0.28), matMetal);
      arm.position.set(0, 0.16, pz > 0 ? -0.16 : 0.16);
      arm.castShadow = true;
      pod.add(arm);

      this.rover.add(pod);
    });

    // Front HC-SR04 Ultrasonic + Schematic Cone
    const usGroup = new THREE.Group();
    usGroup.position.set(1.08, 0.46, 0);
    const usPcb = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.22, 0.5), matPCB);
    usPcb.castShadow = true;
    usGroup.add(usPcb);

    const barrelGeo = new THREE.CylinderGeometry(0.085, 0.085, 0.14, 20);
    barrelGeo.rotateZ(Math.PI / 2);
    const b1 = new THREE.Mesh(barrelGeo, matMetal);
    b1.position.set(0.08, 0, -0.14);
    b1.castShadow = true;
    const b2 = new THREE.Mesh(barrelGeo, matMetal);
    b2.position.set(0.08, 0, 0.14);
    b2.castShadow = true;
    usGroup.add(b1, b2);

    const coneGeo = new THREE.ConeGeometry(0.72, 1.85, 24, 1, true);
    coneGeo.rotateZ(Math.PI / 2);
    this.sonarCone = new THREE.Mesh(coneGeo, this.sonarMat);
    this.sonarCone.position.set(1.02, 0, 0);
    usGroup.add(this.sonarCone);
    this.rover.add(usGroup);

    // Top MPU6050 IMU Breakout
    const mpuPcb = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.04, 0.22), matPCB);
    mpuPcb.position.set(0.22, 0.72, 0);
    mpuPcb.castShadow = true;
    const mpuChip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.03, 0.08), matTrack);
    mpuChip.position.set(0.22, 0.75, 0);
    this.rover.add(mpuPcb, mpuChip);

    // 3x MQ-2/4/7 Gas Canisters with live status rings
    [-0.28, 0, 0.28].forEach((mz) => {
      const mqPcb = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.03, 0.2), matPCB);
      mqPcb.position.set(-0.48, 0.72, mz);
      const mqCan = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.14, 18), matMetal);
      mqCan.position.set(-0.48, 0.8, mz);
      mqCan.castShadow = true;
      const ringMat = new THREE.MeshBasicMaterial({ color: 0x059669 });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.014, 8, 20), ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(-0.48, 0.74, mz);
      this.mqRings.push(ringMat);
      this.rover.add(mqPcb, mqCan, ring);
    });

    // Amber Mine-Safety Strobe Beacon
    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.14, 18), this.beaconMat);
    beacon.position.set(-0.82, 0.77, 0);
    beacon.castShadow = true;
    this.rover.add(beacon);

    this.scene.add(this.rover);
    this.start();
  }

  updateState(next: Partial<Rover3DState>): void {
    Object.assign(this.state, next);
  }

  resize(): void {
    const canvas = this.renderer.domElement;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  resetCamera(): void {
    this.camera.position.set(4.0, 2.6, 4.3);
    this.controls.target.set(0, 0.35, 0);
    this.controls.update();
  }

  setPaused(p: boolean): void {
    this.paused = p;
  }

  private start(): void {
    const loop = (now: number) => {
      if (this.paused) {
        this.lastT = now;
        this.rafId = requestAnimationFrame(loop);
        return;
      }
      const dt = Math.min(0.05, (now - this.lastT) / 1000);
      this.lastT = now;

      // Smoothly tilt 3D chassis to match real scalar tiltDeg
      const targetTilt = THREE.MathUtils.degToRad(Math.min(45, Math.max(0, this.state.tiltDeg)));
      this.rover.rotation.z += (targetTilt - this.rover.rotation.z) * 0.12;

      // Rotate sprockets proportionally to commanded PWM and scroll 3D ground plane
      const wL = (this.state.leftCmd / 150) * 6 * dt;
      const wR = (this.state.rightCmd / 150) * 6 * dt;
      this.sprocketsL.forEach((m) => (m.rotation.z -= wL));
      this.sprocketsR.forEach((m) => (m.rotation.z -= wR));

      const fwd = ((this.state.leftCmd + this.state.rightCmd) * 0.5) / 150;
      const yawRate = ((this.state.rightCmd - this.state.leftCmd) / 150) * 1.15;
      if (Math.abs(yawRate) > 0.001) {
        this.rover.rotation.y += yawRate * dt;
      } else if (this.state.leftCmd === 0 && this.state.rightCmd === 0 && !this.state.connected) {
        this.rover.rotation.y += (0 - this.rover.rotation.y) * 0.05;
      }
      if (Math.abs(fwd) > 0.001) {
        const speed = fwd * 2.4 * dt;
        const yaw = this.rover.rotation.y;
        this.gridOffX = (((this.gridOffX - Math.cos(yaw) * speed) % 0.5) + 0.5) % 0.5;
        this.gridOffZ = (((this.gridOffZ + Math.sin(yaw) * speed) % 0.5) + 0.5) % 0.5;
        this.grid.position.x = this.gridOffX;
        this.grid.position.z = this.gridOffZ;
      }

      // Ultrasonic schematic cone color & scale
      if (!this.state.connected || this.state.distCm === null) {
        this.sonarMat.color.setHex(0xd97706);
        this.sonarMat.opacity = 0.08;
        this.sonarCone.scale.set(1, 0.6, 0.6);
      } else if (this.state.obstacle) {
        this.sonarMat.color.setHex(0xdc2626);
        this.sonarMat.opacity = 0.28;
        this.sonarCone.scale.set(0.45, 0.7, 0.7);
      } else {
        this.sonarMat.color.setHex(0x059669);
        this.sonarMat.opacity = 0.16;
        const s = Math.max(0.35, Math.min(1.2, this.state.distCm / 120));
        this.sonarCone.scale.set(s, 1, 1);
      }

      // MQ sensor status rings
      for (let i = 0; i < 3; i++) {
        const warn = (this.state.mqWarnMask >> i) & 1;
        if (!this.state.connected) this.mqRings[i].color.setHex(0x94a3b8);
        else if (warn) this.mqRings[i].color.setHex(0xdc2626);
        else if (this.state.warmingUp) this.mqRings[i].color.setHex(0xd97706);
        else this.mqRings[i].color.setHex(0x059669);
      }

      // Beacon pulse
      const tSec = now / 1000;
      if (this.state.estop) {
        this.beaconMat.color.setHex(0xdc2626);
        this.beaconMat.emissive.setHex(0xdc2626);
        this.beaconMat.emissiveIntensity = 0.5 + 0.5 * Math.sin(tSec * 10);
      } else {
        this.beaconMat.color.setHex(0xf59e0b);
        this.beaconMat.emissive.setHex(0xd97706);
        this.beaconMat.emissiveIntensity = this.state.connected ? 0.35 + 0.35 * Math.sin(tSec * 3.5) : 0.1;
      }

      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
