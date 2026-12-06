import * as THREE from 'three';

// First-person "Minecraft-style" movement through the scanned mesh:
// WASD + mouse (pointer lock) on desktop, joystick + drag-look on touch screens.
// Collision is a capsule vs. the scan triangles using a BVH (three-mesh-bvh).

const EYE = 1.6; // eye height above the floor (m)
const RADIUS = 0.25;
const GRAVITY = 20;
const JUMP = 6.2;
const WALK = 3.2;
const SPRINT = 1.8;
const FLY = 6;
const STEPS = 5;

export class Walker {
  constructor(camera, dom) {
    this.camera = camera;
    this.dom = dom;
    this.collider = null;
    this.active = false;
    this.fly = false;
    this.yaw = 0;
    this.pitch = 0;
    this.vel = new THREE.Vector3();
    this.onGround = false;
    this.keys = new Set();
    this.joy = new THREE.Vector2(); // x: strafe right, y: forward (-1..1)
    this.jumpQueued = false;
    this.spawn = new THREE.Vector3();
    this.minY = -50;
    this.onLockChange = () => {};
    this.onFlyChange = () => {};

    this._seg = new THREE.Line3(new THREE.Vector3(0, -0.2, 0), new THREE.Vector3(0, -(EYE - RADIUS), 0));
    this._box = new THREE.Box3();
    this._inv = new THREE.Matrix4();
    this._s = new THREE.Line3();
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._v3 = new THREE.Vector3();
    this._lastSpace = 0;

    document.addEventListener('keydown', (e) => this._key(e, true));
    document.addEventListener('keyup', (e) => this._key(e, false));
    document.addEventListener('mousemove', (e) => {
      if (this.active && document.pointerLockElement === this.dom) this.look(e.movementX * 0.0022, e.movementY * 0.0022);
    });
    document.addEventListener('pointerlockchange', () => this.onLockChange(document.pointerLockElement === this.dom));
  }

  setCollider(mesh, minY) {
    this.collider = mesh;
    this.minY = minY - 8;
  }

  enter(position, yaw = 0) {
    this.active = true;
    this.spawn.copy(position);
    this.camera.position.copy(position);
    this.yaw = yaw;
    this.pitch = 0;
    this.vel.set(0, 0, 0);
    this.fly = false;
    this.onFlyChange(false);
    this._apply();
  }

  exit() {
    this.active = false;
    this.keys.clear();
    this.joy.set(0, 0);
    if (document.pointerLockElement === this.dom) document.exitPointerLock();
  }

  lock() {
    if (this.dom.requestPointerLock) this.dom.requestPointerLock();
  }

  look(dx, dy) {
    this.yaw -= dx;
    this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - dy));
    this._apply();
  }

  jump() {
    this.jumpQueued = true;
  }

  toggleFly() {
    this.fly = !this.fly;
    this.vel.set(0, 0, 0);
    this.onFlyChange(this.fly);
  }

  _apply() {
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }

  _key(e, down) {
    if (!this.active) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (down && !e.repeat) {
        const now = performance.now();
        if (now - this._lastSpace < 300) this.toggleFly(); // double-tap space, like Minecraft creative
        this._lastSpace = now;
        this.jumpQueued = true;
      }
    }
    if (down && !e.repeat && e.code === 'KeyF') this.toggleFly();
    if (down) this.keys.add(e.code);
    else this.keys.delete(e.code);
  }

  update(delta) {
    if (!this.active || !this.collider) return;
    delta = Math.min(delta, 0.05);
    const dt = delta / STEPS;
    const k = this.keys;
    const sprint = k.has('ShiftLeft') || k.has('ShiftRight');

    let mx = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) + this.joy.x;
    let mz = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) + this.joy.y;
    const ml = Math.hypot(mx, mz);
    if (ml > 1) {
      mx /= ml;
      mz /= ml;
    }
    const speed = this.fly ? FLY : WALK * (sprint && mz > 0 ? SPRINT : 1);
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    // forward = (-sin, -cos), right = (cos, -sin)
    const vx = (-sin * mz + cos * mx) * speed;
    const vz = (-cos * mz - sin * mx) * speed;

    for (let i = 0; i < STEPS; i++) {
      if (this.fly) {
        this.vel.y = ((k.has('Space') ? 1 : 0) - (k.has('ShiftLeft') || k.has('ShiftRight') ? 1 : 0)) * FLY * 0.7;
        this.jumpQueued = false;
      } else {
        if (!this.onGround) this.vel.y -= GRAVITY * dt;
        if (this.jumpQueued && this.onGround) {
          this.vel.y = JUMP;
          this.onGround = false;
        }
        this.jumpQueued = false;
      }
      const p = this.camera.position;
      p.x += vx * dt;
      p.z += vz * dt;
      p.y += this.vel.y * dt;
      this._collide(dt);
    }
    if (this.camera.position.y < this.minY) {
      this.camera.position.copy(this.spawn);
      this.vel.set(0, 0, 0);
    }
  }

  _collide(dt) {
    const cam = this.camera;
    const tree = this.collider.geometry.boundsTree;
    const seg = this._s;
    seg.start.copy(this._seg.start).add(cam.position);
    seg.end.copy(this._seg.end).add(cam.position);

    this._box.makeEmpty();
    this._box.expandByPoint(seg.start);
    this._box.expandByPoint(seg.end);
    this._box.min.addScalar(-RADIUS);
    this._box.max.addScalar(RADIUS);

    const tri = this._v1, cap = this._v2;
    tree.shapecast({
      intersectsBounds: (box) => box.intersectsBox(this._box),
      intersectsTriangle: (t) => {
        const dist = t.closestPointToSegment(seg, tri, cap);
        if (dist < RADIUS) {
          const depth = RADIUS - dist;
          const dir = cap.sub(tri).normalize();
          seg.start.addScaledVector(dir, depth);
          seg.end.addScaledVector(dir, depth);
        }
      },
    });

    // seg.start is where the capsule top ended up; derive the new camera position from it.
    const next = this._v3.copy(seg.start).sub(this._seg.start);
    const d = next.sub(cam.position); // correction applied by collisions
    this.onGround = d.y > Math.abs(dt * this.vel.y * 0.25);
    const off = Math.max(0, d.length() - 1e-5);
    d.normalize().multiplyScalar(off);
    cam.position.add(d);
    if (this.onGround) this.vel.set(0, 0, 0);
    else if (off > 0) {
      d.normalize();
      this.vel.addScaledVector(d, -d.dot(this.vel)); // slide along what we hit (e.g. bump head on ceiling)
      this.vel.x = 0;
      this.vel.z = 0;
    }
  }
}
