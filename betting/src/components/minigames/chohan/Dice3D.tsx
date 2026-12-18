'use client';
// 席上那两颗 3D 骰子(WebGL)。
//
// 点数在盖盅那一刻已由服务端定好,所以不跑物理:自由旋转 + 末段 slerp 到「目标面朝上」的姿态,
// 落点百分之百精确。性能上的几条硬规矩(原设计):
//   · 全局只有 1 个 WebGL 上下文,renderer / 几何 / 材质 / 贴图都是模块级单例,两颗骰子共用一个场景;
//   · 六个面合成一张 3×2 图集,整颗骰子 1 个材质 = 1 次 draw call;
//   · 按需渲染:只在揭盅那 0.76 秒跑 RAF,停稳后画最后一帧就停手;
//   · 不开阴影(席面那圈投影用 CSS 假装)。
// 拿不到 WebGL、或系统开了「减少动态效果」时回落到 CSS 平面骰。
// 单例由「当前持有者」负责释放:卸载时只释放自己拿到的那一份,重复挂载不会泄漏也不会误删别人的。

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Die } from './Die';
import { reducedMotion } from './chohanView';

/** 骰子边长(世界单位) */
const DIE = 1;
/** 两颗骰子的中心间距 */
const GAP = 0.72;
/** 水平可视宽度:两边留出翻滚余量(立方体对角朝上时半径涨到 0.87,按静止尺寸裁会切角) */
const VIEW_W = 5.2;
/** 后备存储宽度上限:骰子实际显示不到 180 CSS px,再大纯烧 GPU */
const MAX_PX = 460;
/** 揭盅时「翻滚 → 落定」的时长 */
const SETTLE_MS = 760;
/** 起跳高度 */
const HOP = 0.38;

/** 面值 → 立方体哪一面(BoxGeometry 面序 +X/-X/+Y/-Y/+Z/-Z,对面相加等于 7) */
const FACE_VALUES = [1, 6, 2, 5, 3, 4];

const PIP_ON: Record<number, number[]> = {
  1: [5],
  2: [1, 9],
  3: [1, 5, 9],
  4: [1, 3, 7, 9],
  5: [1, 3, 5, 7, 9],
  6: [1, 3, 4, 6, 7, 9],
};

const PIP_BLACK = '#1b1310';
const PIP_RED = '#c41e3a';
const ATLAS_COLS = 3;
const ATLAS_ROWS = 2;
const CELL = 128;

// 自带光照的极简着色器(环境项 + 两个 N·L),不拖整套灯光管线;光源方向写在视图空间。
const VERT = `
varying vec2 vUv;
varying vec3 vN;
void main() {
  vUv = uv;
  vN = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG = `
uniform sampler2D uMap;
varying vec2 vUv;
varying vec3 vN;
const vec3 KEY = vec3(-0.359, 0.799, 0.482);
const vec3 FILL = vec3(0.797, 0.193, -0.572);
void main() {
  vec3 n = normalize(vN);
  float d = 0.62 + 0.38 * max(dot(n, KEY), 0.0) + 0.16 * max(dot(n, FILL), 0.0);
  gl_FragColor = vec4(texture2D(uMap, vUv).rgb * d, 1.0);
}
`;

// ------------------------------------------------------------------ 贴图图集
function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function paintPip(g: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string, red: boolean) {
  // 先一圈浅凹陷投影,点才像「钻进去的」
  g.beginPath();
  g.arc(cx, cy + r * 0.12, r * 1.06, 0, Math.PI * 2);
  g.fillStyle = 'rgba(0, 0, 0, 0.22)';
  g.fill();

  const grd = g.createRadialGradient(cx - r * 0.32, cy - r * 0.36, r * 0.1, cx, cy, r);
  if (red) {
    grd.addColorStop(0, '#e85a5a');
    grd.addColorStop(0.45, color);
    grd.addColorStop(1, '#7a1018');
  } else {
    grd.addColorStop(0, '#3a322c');
    grd.addColorStop(0.45, color);
    grd.addColorStop(1, '#0a0806');
  }
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fillStyle = grd;
  g.fill();
}

function paintFace(g: CanvasRenderingContext2D, ox: number, oy: number, value: number) {
  const edge = g.createLinearGradient(ox, oy, ox, oy + CELL);
  edge.addColorStop(0, '#e4d9c6');
  edge.addColorStop(1, '#bcae97');
  g.fillStyle = edge;
  g.fillRect(ox, oy, CELL, CELL);

  const inset = CELL * 0.1;
  const body = g.createLinearGradient(ox, oy, ox + CELL * 0.35, oy + CELL);
  body.addColorStop(0, '#fffefa');
  body.addColorStop(0.55, '#f6f1e6');
  body.addColorStop(1, '#e7ddc9');
  roundRect(g, ox + inset, oy + inset, CELL - inset * 2, CELL - inset * 2, CELL * 0.32);
  g.fillStyle = body;
  g.fill();

  const red = value === 1 || value === 4;
  // 一点的坑比其它面大一圈(日式骰子的老规矩)
  const base = value === 1 ? CELL * 0.155 : CELL * 0.098;
  for (const slot of PIP_ON[value]) {
    const col = (slot - 1) % 3;
    const row = Math.floor((slot - 1) / 3);
    paintPip(g, ox + CELL * (0.264 + col * 0.236), oy + CELL * (0.264 + row * 0.236), base, red ? PIP_RED : PIP_BLACK, red);
  }
}

function paintAtlas(): HTMLCanvasElement | null {
  const c = document.createElement('canvas');
  c.width = CELL * ATLAS_COLS;
  c.height = CELL * ATLAS_ROWS;
  const g = c.getContext('2d');
  if (!g) return null;
  for (let v = 1; v <= 6; v++) {
    const idx = v - 1;
    paintFace(g, (idx % ATLAS_COLS) * CELL, Math.floor(idx / ATLAS_COLS) * CELL, v);
  }
  return c;
}

/** 圆角方盒顶点多,不能按「每面 4 顶点」切图集:按法线主轴判面,再用坐标投影到该面的 UV。 */
function remapUvRounded(geo: THREE.BufferGeometry) {
  const half = DIE / 2;
  const pos = geo.getAttribute('position');
  const nrm = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  const padU = 0.5 / (CELL * ATLAS_COLS);
  const padV = 0.5 / (CELL * ATLAS_ROWS);

  for (let i = 0; i < pos.count; i++) {
    const nx = nrm.getX(i);
    const ny = nrm.getY(i);
    const nz = nrm.getZ(i);
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);

    let face: number;
    if (ax >= ay && ax >= az) face = nx >= 0 ? 0 : 1;
    else if (ay >= ax && ay >= az) face = ny >= 0 ? 2 : 3;
    else face = nz >= 0 ? 4 : 5;

    const x = pos.getX(i) / half;
    const y = pos.getY(i) / half;
    const z = pos.getZ(i) / half;

    let u0: number;
    let v0: number;
    switch (face) {
      case 0: u0 = (1 - z) * 0.5; v0 = (y + 1) * 0.5; break;
      case 1: u0 = (z + 1) * 0.5; v0 = (y + 1) * 0.5; break;
      case 2: u0 = (x + 1) * 0.5; v0 = (1 - z) * 0.5; break;
      case 3: u0 = (x + 1) * 0.5; v0 = (z + 1) * 0.5; break;
      case 4: u0 = (x + 1) * 0.5; v0 = (y + 1) * 0.5; break;
      default: u0 = (1 - x) * 0.5; v0 = (y + 1) * 0.5; break;
    }
    u0 = Math.min(1, Math.max(0, u0));
    v0 = Math.min(1, Math.max(0, v0));

    const cell = FACE_VALUES[face] - 1;
    const baseU = (cell % ATLAS_COLS) / ATLAS_COLS;
    const baseV = (ATLAS_ROWS - 1 - Math.floor(cell / ATLAS_COLS)) / ATLAS_ROWS;
    uv.setXY(i, baseU + padU + u0 * (1 / ATLAS_COLS - 2 * padU), baseV + padV + v0 * (1 / ATLAS_ROWS - 2 * padV));
  }
  uv.needsUpdate = true;
}

// --------------------------------------------------------------- 目标姿态
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const HALF_PI = Math.PI / 2;

/** 让 value 这一面朝上(世界 +Y)所需的旋转;每个都只要绕一根轴转 90°/180°,没有万向锁。 */
function faceUpQuaternion(value: number, yaw: number, out: THREE.Quaternion) {
  switch (value) {
    case 1: out.setFromAxisAngle(AXIS_Z, HALF_PI); break;
    case 6: out.setFromAxisAngle(AXIS_Z, -HALF_PI); break;
    case 2: out.identity(); break;
    case 5: out.setFromAxisAngle(AXIS_X, Math.PI); break;
    case 3: out.setFromAxisAngle(AXIS_X, -HALF_PI); break;
    default: out.setFromAxisAngle(AXIS_X, HALF_PI); break;
  }
  // 绕 Y 自转不改变哪面朝上,只是让两颗骰子不摆得一模一样
  if (yaw) out.premultiply(new THREE.Quaternion().setFromAxisAngle(AXIS_Y, yaw));
  return out;
}

// ------------------------------------------------------------ 单例渲染资源
interface Shared {
  renderer: THREE.WebGLRenderer;
  canvas: HTMLCanvasElement;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  dice: [THREE.Mesh, THREE.Mesh];
  geo: RoundedBoxGeometry;
  mat: THREE.ShaderMaterial;
  tex: THREE.CanvasTexture;
  w: number;
  h: number;
  lost: boolean;
}

let SHARED: Shared | null = null;

function disposeShared(s: Shared) {
  if (SHARED === s) SHARED = null;
  try {
    s.geo.dispose();
    s.mat.dispose();
    s.tex.dispose();
    s.renderer.dispose();
    // 立即交还上下文:只 dispose 的话要等 GC,反复进出页面会顶到浏览器的上下文数上限
    s.renderer.forceContextLoss();
    s.canvas.remove();
  } catch {
    // 上下文已丢失时 dispose 可能抛,资源随上下文一起回收
  }
}

function getShared(): Shared | null {
  if (SHARED && !SHARED.lost) return SHARED;
  if (SHARED) disposeShared(SHARED);

  const atlas = paintAtlas();
  if (!atlas) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let renderer: THREE.WebGLRenderer;
  try {
    // dpr ≥ 2 时降采样本身够平滑,再开 MSAA 是白给的开销
    renderer = new THREE.WebGLRenderer({ antialias: dpr < 2, alpha: true, powerPreference: 'default' });
  } catch {
    return null;
  }

  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const canvas = renderer.domElement;
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';

  const tex = new THREE.CanvasTexture(atlas);
  // 着色器直接把采样值写进帧缓冲,不做色彩空间转换 —— 画出来就是 paintFace 写死的色值
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());

  const geo = new RoundedBoxGeometry(DIE, DIE, DIE, 5, DIE * 0.2);
  remapUvRounded(geo);

  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: tex } },
    vertexShader: VERT,
    fragmentShader: FRAG,
    toneMapped: false,
  });

  const scene = new THREE.Scene();
  const dice: [THREE.Mesh, THREE.Mesh] = [new THREE.Mesh(geo, mat), new THREE.Mesh(geo, mat)];
  dice[0].position.x = -GAP;
  dice[1].position.x = GAP;
  dice.forEach((m) => scene.add(m));

  // 正交相机从斜上方俯视:同时看到顶面和两个侧面,才像摆在席上的骰子
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 40);
  camera.position.set(0, 4.6, 3.0);
  camera.lookAt(0, 0, 0);

  const s: Shared = { renderer, canvas, scene, camera, dice, geo, mat, tex, w: 0, h: 0, lost: false };
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    s.lost = true;
  });
  SHARED = s;
  return s;
}

// ------------------------------------------------------------------ 动画引擎
class DiceEngine {
  private raf = 0;
  private destroyed = false;
  private readonly s: Shared | null;
  private readonly from = [new THREE.Quaternion(), new THREE.Quaternion()];
  private readonly target = [new THREE.Quaternion(), new THREE.Quaternion()];
  private readonly spin = [new THREE.Quaternion(), new THREE.Quaternion()];
  private readonly axis = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly turns = [0, 0];
  private t0 = 0;

  constructor(private readonly host: HTMLElement) {
    this.s = getShared();
  }

  private live(): Shared | null {
    return this.s && !this.s.lost && !this.destroyed ? this.s : null;
  }

  attach(): boolean {
    const s = this.live();
    if (!s) return false;
    this.host.appendChild(s.canvas);
    this.fit();
    return true;
  }

  /**
   * 画布尺寸跟着宿主走。两道闸缺一不可:CSS 尺寸先取整,再比对后备存储尺寸,都没变就不画 ——
   * 宿主宽度会在亚像素间来回跳,ResizeObserver 每帧都叫;少了取整,后备存储会被反复重建。
   */
  fit() {
    const s = this.live();
    if (!s) return;
    const r = this.host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const cssW = Math.round(r.width);
    const cssH = Math.round(r.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(64, Math.min(MAX_PX, Math.round(cssW * dpr)));
    const h = Math.max(32, Math.round((w * cssH) / cssW));
    if (w === s.w && h === s.h) return;

    s.w = w;
    s.h = h;
    s.renderer.setSize(w, h, false);
    const halfW = VIEW_W / 2;
    const halfH = (halfW * h) / w;
    s.camera.left = -halfW;
    s.camera.right = halfW;
    s.camera.top = halfH;
    s.camera.bottom = -halfH;
    s.camera.updateProjectionMatrix();
    // 改过尺寸的后备存储是空的,必须补一帧,否则骰子会消失到下一次开盅
    this.render();
  }

  private render() {
    const s = this.live();
    if (s) s.renderer.render(s.scene, s.camera);
  }

  /** 两颗骰子固定的小角度偏摆:不能每次渲染都变,否则静置时触发一次 resize 就会自己转一下 */
  private yawFor(i: number) {
    return i === 0 ? -0.26 : 0.32;
  }

  /** 不播动画,直接摆成结果姿态并画一帧 */
  set(values: [number, number]) {
    const s = this.live();
    if (!s) return;
    this.stop();
    s.dice.forEach((m, i) => {
      faceUpQuaternion(values[i], this.yawFor(i), m.quaternion);
      m.position.y = 0;
    });
    this.render();
  }

  /** 翻滚落定:起手随机轴自由旋转,末段 slerp 进目标姿态 */
  play(values: [number, number]) {
    const s = this.live();
    if (!s) return;
    this.stop();
    this.t0 = performance.now();
    s.dice.forEach((m, i) => {
      this.from[i].copy(m.quaternion);
      faceUpQuaternion(values[i], this.yawFor(i), this.target[i]);
      this.axis[i].set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
      this.turns[i] = 2.2 + Math.random() * 1.6;
    });
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    const s = this.live();
    if (!s) return;
    const t = Math.min(1, (now - this.t0) / SETTLE_MS);
    // 转速前快后慢;末段才往目标姿态收,收的过程也是缓的,像「晃两下停住」
    const ease = 1 - Math.pow(1 - t, 3);
    const lock = t <= 0.5 ? 0 : Math.pow((t - 0.5) / 0.5, 1.6);

    for (let i = 0; i < 2; i++) {
      const m = s.dice[i];
      this.spin[i].setFromAxisAngle(this.axis[i], this.turns[i] * Math.PI * 2 * ease).multiply(this.from[i]);
      m.quaternion.copy(this.spin[i]).slerp(this.target[i], lock);
      const damp = (1 - t) * (1 - t);
      m.position.y = HOP * damp * Math.abs(Math.cos(t * Math.PI * 2.2));
    }
    this.render();

    if (t >= 1) {
      this.raf = 0;
      // 收尾写死成目标姿态:插值末帧可能差千分之一度,而这一帧会长期停在屏幕上
      s.dice.forEach((m, i) => {
        m.quaternion.copy(this.target[i]);
        m.position.y = 0;
      });
      this.render();
      return;
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  stop() {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  /** 骰子常驻席面,离场即释放上下文,不留闲置计时器 */
  destroy() {
    this.destroyed = true;
    this.stop();
    if (this.s) disposeShared(this.s);
  }
}

// ---------------------------------------------------------------- 组件
export function Dice3D({ phase, dice }: { phase: string; dice: [number, number] }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<DiceEngine | null>(null);
  const [failed, setFailed] = useState(() => reducedMotion());
  const [d1, d2] = dice;
  const latest = useRef<[number, number]>(dice);
  latest.current = dice;

  useLayoutEffect(() => {
    if (failed) return undefined;
    const host = hostRef.current;
    if (!host) return undefined;

    const engine = new DiceEngine(host);
    if (!engine.attach()) {
      engine.destroy();
      setFailed(true);
      return undefined;
    }
    engineRef.current = engine;
    engine.set(latest.current);

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => engine.fit()) : null;
    ro?.observe(host);

    return () => {
      ro?.disconnect();
      engineRef.current = null;
      engine.destroy();
    };
  }, [failed]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    // 揭盅那一下才翻滚;其余时候(含首次进场、盖着盅)直接摆成结果姿态
    if (phase === 'lifting') engine.play([d1, d2]);
    else engine.set([d1, d2]);
  }, [phase, d1, d2]);

  if (failed) {
    return (
      <div className="ch-dice">
        <Die face={d1} jitter={-8} />
        <Die face={d2} jitter={11} />
      </div>
    );
  }

  return <div className="ch-dice ch-dice-3d" ref={hostRef} role="img" aria-label={`骰子 ${d1} 点和 ${d2} 点`} />;
}
