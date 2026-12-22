import { prefersReducedMotion } from './motion';
import {
  BAKE, FRONT_FRAG, LAKE_FRAG, LAKE_VERT, LAND_FRAG, LAND_VERT, QUAD, SHADE, SKY_FRAG, STAND_FRAG, STAND_VERT,
} from './world-shaders';

/* ---------- Le paysage ----------
   Un seul monde derrière toute l'appli : chaque page n'en est qu'un point de vue. Les pages décrivent
   ce qu'elles veulent voir (`setStage`), la caméra y vole. Dessin WebGL 2, sans bibliothèque.
   Sans WebGL 2 (ou sur un rendu logiciel), `worldOk` est faux : Relief.tsx reprend son dessin SVG. */

export type Stage = {
  /** Cadrage : calendrier (grand), bandeau des autres pages, verrou (plein écran), ciel seul (Massif). */
  view: 'calendar' | 'band' | 'lock' | 'sky';
  /** Altitude de 0 à 1 de chaque jour, et nombre d'actions en retard. */
  heights: number[]; late: number[];
  /** Mois affiché (0–11) : il donne la saison. */
  month: number;
  /** Jours parcourus par le sentier ; -1 si le mois est à venir. `hiker` : aujourd'hui est dans ce mois. */
  walked: number; hiker: boolean;
  /** Jour visé par la caméra. */
  focus: number | null;
  /** Point de vue du bandeau, propre à chaque page. */
  seat: number;
};
export type Projector = (day: number, what: 'peak' | 'shore') => [number, number];

const DIST = 12, TALL = 2.45, PZ = -1.5, TRAIL_Z = 0.3;
/** Terrain : ébauche pendant les mouvements, puis version fine calculée par bandes, sans à-coup. */
const MAPS = { rough: [704, 440], fine: [2048, 1408] } as const, STRIPS = 16;
type V3 = [number, number, number];
type Prog = { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null };

/** Neige (altitude), herbe et forêt, mois par mois. */
const SEASONS: [number, V3, V3][] = (() => {
  const winter: [number, V3, V3] = [-0.1, [0.2, 0.17, 0.1], [0.022, 0.052, 0.042]];
  const thaw: [number, V3, V3] = [0.5, [0.15, 0.15, 0.055], [0.02, 0.045, 0.03]];
  const spring: [number, V3, V3] = [0.85, [0.09, 0.15, 0.03], [0.018, 0.05, 0.022]];
  const summer: [number, V3, V3] = [1.45, [0.1, 0.15, 0.035], [0.015, 0.045, 0.02]];
  const gold: [number, V3, V3] = [1.15, [0.2, 0.15, 0.045], [0.24, 0.1, 0.014]];
  const late: [number, V3, V3] = [0.55, [0.17, 0.12, 0.05], [0.09, 0.045, 0.016]];
  return [winter, winter, thaw, spring, spring, summer, summer, summer, gold, gold, late, winter];
})();
const SNOWING = [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0.35, 1];

const flat = Array(31).fill(0) as number[];
let stage: Stage = {
  view: 'lock', month: new Date().getMonth(), walked: -1, hiker: false, focus: null, seat: 0, late: flat,
  heights: flat.map((_, i) => Math.max(0, Math.sin(i * 1.9) * 0.55 + Math.sin(i * 0.63 + 1) * 0.35)),
};
let wake = () => {};
export function setStage(s: Partial<Stage>) { stage = { ...stage, ...s }; wake(); }

/** Titre écrit dans le ciel : lu sur l'élément `[data-sky-title]` de la page (place, taille, texte). */
let titleDirty = true;
export function refreshTitle() { titleDirty = true; wake(); }

const watchers = new Set<(p: Projector) => void>();
/** Appelé à chaque image : place des éléments HTML sur le paysage. */
export function onWorldFrame(cb: (p: Projector) => void) { watchers.add(cb); wake(); return () => { watchers.delete(cb); }; }

export let worldOk = (() => {
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    const ok = !!gl && !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return ok;
  } catch { return false; }
})();
const fallback = new Set<() => void>();
export const onWorldLost = (cb: () => void) => { fallback.add(cb); return () => { fallback.delete(cb); }; };

/** Hauteur visible du paysage pour un cadrage (mêmes valeurs que --hero et --band dans world.css). */
export function stageHeight(view: Stage['view'], w: number, h: number) {
  const small = w <= 700;
  if (view === 'lock' || view === 'sky') return h;
  if (view === 'band') return small ? 176 : 236;
  return small ? 430 : Math.max(470, Math.min(680, h * 0.66));
}

/** Soleil ou lune à leur vraie place : lever à gauche vers 7 h, coucher à droite vers 20 h. */
function orbNow() {
  const d = new Date(), h = d.getHours() + d.getMinutes() / 60, day = h >= 7 && h < 20;
  return { day, t: day ? (h - 7) / 13 : ((h - 20 + 24) % 24) / 11 };
}
const unit = (v: V3): V3 => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };
const hex = (s: string): V3 => { const n = parseInt(s.trim().slice(1), 16); return Number.isNaN(n) ? [0.2, 0.4, 0.7] : [(n >> 16) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

/** Le randonneur : huit pas de marche, puis la pose d'arrêt. Dessiné une fois dans une planche de 9 cases. */
function hikerSheet() {
  const c = document.createElement('canvas'), N = 128; c.width = N * 9; c.height = N;
  const g = c.getContext('2d')!;
  g.lineCap = g.lineJoin = 'round';
  type P = [number, number];
  const limb = (pts: P[], w: number, color: string) => { g.strokeStyle = color; g.lineWidth = w; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); };
  /** Articulation entre deux points, pliée du côté `way`. */
  const joint = ([ax, ay]: P, [bx, by]: P, l: number, way: number): P => {
    const dx = bx - ax, dy = by - ay, d = Math.min(l * 1.99, Math.hypot(dx, dy)), h = Math.sqrt(l * l - (d * d) / 4), k = Math.hypot(dx, dy) || 1;
    return [(ax + bx) / 2 + (dy / k) * h * way, (ay + by) / 2 - (dx / k) * h * way];
  };
  for (let i = 0; i < 9; i++) {
    g.setTransform(1, 0, 0, 1, i * N, 0);
    const walk = i < 8, a = (i / 8) * Math.PI * 2, bob = walk ? Math.abs(Math.sin(a)) * 2 : 0;
    const shadow = g.createRadialGradient(62, 0, 2, 62, 0, 26);
    shadow.addColorStop(0, 'rgb(10 20 40 / .5)'); shadow.addColorStop(1, 'rgb(10 20 40 / 0)');
    g.save(); g.translate(0, 121); g.scale(1, 0.18); g.fillStyle = shadow; g.beginPath(); g.arc(62, 0, 26, 0, 7); g.fill(); g.restore();
    const hip: P = [60, 77 + bob], neck: P = [65, 41 + bob];
    const foot = (p: number): P => (walk ? [60 + Math.sin(p) * 17, 117 - Math.max(0, Math.cos(p)) * 9] : [p ? 55 : 66, 117]);
    const leg = (p: number, cloth: string, boot: string) => { const f = foot(p); limb([hip, joint(hip, f, 21, 1), f], 10, cloth); limb([[f[0] - 1, f[1]], [f[0] + 6, f[1] + 1]], 7, boot); };
    const arm = (p: number, sleeve: string) => {
      const s: P = [neck[0] - 1, neck[1] + 7], h: P = walk ? [70 + Math.sin(p) * 13, 66 + bob] : [78, 66];
      limb([h, [h[0] + (walk ? Math.sin(p) * 5 : 3), 119]], 1.8, '#c9ced6'); // bâton
      limb([s, joint(s, h, 14, -1), h], 7.5, sleeve); g.fillStyle = '#23272f'; g.beginPath(); g.arc(h[0], h[1], 3.6, 0, 7); g.fill();
    };
    arm(a, '#8f2a18'); leg(a + Math.PI, '#1d2530', '#191512');
    leg(a, '#2c3746', '#3b2a1e');
    // Sac à dos, tapis roulé
    g.fillStyle = '#31564f'; g.beginPath(); g.roundRect(41, 43 + bob, 19, 31, 7); g.fill();
    g.fillStyle = '#24423d'; g.beginPath(); g.roundRect(41, 59 + bob, 13, 14, 4); g.fill();
    g.fillStyle = '#8c8f86'; g.beginPath(); g.roundRect(43, 36 + bob, 17, 8, 4); g.fill();
    // Veste, éclairée par devant
    const coat = g.createLinearGradient(52, 0, 74, 0); coat.addColorStop(0, '#9c2f1b'); coat.addColorStop(1, '#dc5230');
    g.fillStyle = coat; g.beginPath(); g.moveTo(58, 41 + bob); g.quadraticCurveTo(72, 40 + bob, 73, 52 + bob); g.lineTo(70, 82 + bob); g.lineTo(52, 82 + bob); g.lineTo(54, 50 + bob); g.closePath(); g.fill();
    limb([[59, 43 + bob], [63, 53 + bob], [58, 66 + bob]], 2.6, '#24423d');
    arm(a + Math.PI, '#c4452a');
    // Tête, bonnet
    g.fillStyle = '#d9a582'; g.beginPath(); g.arc(69, 30 + bob, 8, 0, 7); g.fill();
    g.fillStyle = '#26384f'; g.beginPath(); g.arc(68, 28 + bob, 9, Math.PI * 0.93, Math.PI * 1.98); g.closePath(); g.fill();
    g.beginPath(); g.arc(65, 18.5 + bob, 3, 0, 7); g.fill();
  }
  return c;
}

export function mountWorld(canvas: HTMLCanvasElement): () => void {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'low-power' })!;
  const giveUp = () => { worldOk = false; delete document.documentElement.dataset.world; delete document.documentElement.dataset.drawn; fallback.forEach(f => f()); };
  if (!gl) { giveUp(); return () => {}; }
  gl.getExtension('EXT_color_buffer_float'); gl.getExtension('EXT_color_buffer_half_float');

  const make = (vs: string, fs: string): Prog => {
    const p = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src); gl.compileShader(sh);
      gl.attachShader(p, sh); gl.deleteShader(sh);
    }
    gl.bindAttribLocation(p, 0, 'a_uv'); gl.linkProgram(p);
    const seen = new Map<string, WebGLUniformLocation | null>();
    return { p, u: n => { if (!seen.has(n)) seen.set(n, gl.getUniformLocation(p, n)); return seen.get(n)!; } };
  };
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  const P: Record<'bake' | 'shade' | 'sky' | 'land' | 'lake' | 'stand' | 'front', Prog> = { bake: make(QUAD, BAKE), shade: make(QUAD, SHADE), sky: make(QUAD, SKY_FRAG), land: make(LAND_VERT, LAND_FRAG), lake: make(LAKE_VERT, LAKE_FRAG), stand: make(STAND_VERT, STAND_FRAG), front: make(QUAD, FRONT_FRAG) };
  /** Les shaders se compilent à côté : l'appli répond déjà, le paysage arrive quand il est prêt. */
  let built = false;
  const build = () => {
    const all = Object.values(P);
    if (parallel && !all.every(x => gl.getProgramParameter(x.p, parallel.COMPLETION_STATUS_KHR))) return false;
    const bad = all.find(x => !gl.getProgramParameter(x.p, gl.LINK_STATUS));
    if (bad && !gl.isContextLost()) {
      console.error('Paysage :', gl.getProgramInfoLog(bad.p), ...(gl.getAttachedShaders(bad.p) ?? []).map(s => gl.getShaderInfoLog(s)));
      wake = () => {}; giveUp();
      return false;
    }
    return (built = !bad);
  };

  /* ---------- Géométrie : un carré, et la grille du terrain ---------- */
  const mesh = (uv: Float32Array, idx: Uint32Array) => {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    return { vao, n: idx.length };
  };
  const quad = mesh(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), new Uint32Array([0, 1, 2, 2, 1, 3]));
  const sheet = (nx: number, nz: number) => {
    const uv = new Float32Array(nx * nz * 2), idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
    for (let k = 0, v = 0, t = 0; k < nz; k++) for (let i = 0; i < nx; i++, v++) {
      uv[v * 2] = i / (nx - 1); uv[v * 2 + 1] = k / (nz - 1);
      if (i < nx - 1 && k < nz - 1) { idx[t++] = v; idx[t++] = v + 1; idx[t++] = v + nx; idx[t++] = v + nx; idx[t++] = v + 1; idx[t++] = v + nx + 1; }
    }
    return mesh(uv, idx);
  };
  const grid = sheet(720, 460), gridFar = sheet(260, 180); // la seconde pour le reflet

  /* ---------- Textures ---------- */
  const texture = (w: number, h: number, half: boolean) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, half ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    return t;
  };
  const target = (t: WebGLTexture | null, w = 0, h = 0) => {
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    if (!w) return f;
    const depth = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    return f;
  };
  const MW = 1024, MH = 640; // reflet
  const map = ([w, h]: readonly [number, number]) => { const land = texture(w, h, true), shade = texture(w, h, false); return { w, h, land, shade, landF: target(land), shadeF: target(shade) }; };
  const rough = map(MAPS.rough), fine = map(MAPS.fine);
  let ground = rough;
  const mirror = texture(MW, MH, false), text = texture(1, 1, false), sprite = texture(1, 1, false);
  const mirrorF = target(mirror, MW, MH);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) { giveUp(); return () => {}; }
  const fill = (t: WebGLTexture | null, c: HTMLCanvasElement) => { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); };
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  fill(sprite, hikerSheet());
  gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);

  /* ---------- État animé ---------- */
  const cam = { x: 0, y: 1.9, z: DIST + 5, yh: 0, end: 0 };
  let days = stage.heights.map(() => 0), shownN = days.length, walk = -1, line = SEASONS[stage.month][0];
  let grass = SEASONS[stage.month][1], wood = SEASONS[stage.month][2], snowing = SNOWING[stage.month];
  let sky: V3[] = [], skyGoal: V3[] = [], night = 0, nightGoal = 0;
  let ink = 0, slide = 0, titleShown = '', mx = 0, my = 0, px = 0, py = 0;
  let raf = 0, last = 0, W = 0, H = 0, quality = 1, slow = 0, roughKey = '', fineKey = '', step = 0, first = true, visible = true;
  const drawnText = document.createElement('canvas');

  const readSky = () => {
    const s = getComputedStyle(document.documentElement), r = document.documentElement;
    skyGoal = ['--sky-1', '--sky-2', '--sky-3'].map(n => hex(s.getPropertyValue(n)));
    const dark = r.dataset.theme === 'dark' || (!r.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    nightGoal = dark || !orbNow().day ? 1 : 0;
    if (!sky.length) { sky = skyGoal; night = nightGoal; }
    wake();
  };

  /** Écrit le titre de la page dans une texture, à la place exacte de son élément HTML. */
  const writeTitle = () => {
    const el = document.querySelector<HTMLElement>('[data-sky-title]'), g = drawnText.getContext('2d')!;
    const dpr = Math.min(2, devicePixelRatio || 1);
    drawnText.width = Math.round(W * dpr); drawnText.height = Math.round(H * dpr);
    titleShown = el?.textContent ?? '';
    if (el) {
      const r = el.getBoundingClientRect(), o = canvas.getBoundingClientRect(), s = getComputedStyle(el);
      g.scale(dpr, dpr); g.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`; g.textBaseline = 'alphabetic';
      (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = s.letterSpacing === 'normal' ? '0px' : s.letterSpacing;
      g.fillStyle = '#fff';
      const m = g.measureText(titleShown), box = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
      g.fillText(titleShown, r.left - o.left, r.top - o.top + (r.height - box) / 2 + m.fontBoundingBoxAscent);
    }
    fill(text, drawnText);
  };

  /** Point visé par la caméra, selon la page. */
  const goal = () => {
    const vh = innerHeight, h = stageHeight(stage.view, W, vh), small = W <= 700, half = halfWidth();
    if (stage.view === 'sky') return { x: 0, y: 5.5, z: DIST, yh: vh * 1.06, end: h };
    if (stage.view === 'lock') return { x: 0, y: 1.5, z: DIST + 2.5, yh: vh * 0.6, end: h };
    if (stage.view === 'band') return { x: [-1.4, 1.2, 0, 2][stage.seat % 4] * (small ? 0.3 : 1), y: 1.15 + (stage.seat % 3) * 0.2, z: DIST - 1.2, yh: h * 1.03, end: h };
    const yh = h * (small ? 0.62 : 0.545);
    if (stage.focus !== null) {
      // Le sommet choisi vient à gauche : la fiche de la journée occupe la droite.
      // Un très haut sommet se regarde d'un peu plus loin, pour garder sa pointe à l'écran.
      const x = dayX(stage.focus, half), F = focal(), d = Math.max(8.7, ((top(stage.heights[stage.focus]) - 0.85) * F) / (h * 0.3));
      return { x: x + (small ? 0 : (W * 0.16 * d) / F), y: 0.85, z: d + PZ, yh: h * 0.52, end: h };
    }
    return { x: 0, y: 1.02, z: DIST, yh, end: h };
  };
  const focal = () => stageHeight('calendar', W, innerHeight) * (W <= 700 ? 2.5 : 2.85);
  const halfWidth = () => (W * DIST) / focal() / 2;
  const dayX = (i: number, half: number) => (((i + 0.5) / shownN) * 2 - 1) * half * 0.97 * ((DIST - PZ) / DIST);
  const wide = () => Math.max(0.42, Math.min(1, halfWidth() / 5));
  const top = (h: number) => 0.05 + h ** 0.8 * TALL * (W <= 700 ? 0.8 : 1);

  const use = (pr: Prog) => {
    gl.useProgram(pr.p);
    gl.uniform2f(pr.u('u_res'), W, H); gl.uniform3f(pr.u('u_cam'), cam.x + px, cam.y + py, cam.z);
    gl.uniform1f(pr.u('u_f'), focal()); gl.uniform1f(pr.u('u_yh'), cam.yh); gl.uniform1f(pr.u('u_half'), halfWidth());
    gl.uniform1f(pr.u('u_time'), prefersReducedMotion() ? 20 : (performance.now() / 1000) % 3600);
    return pr;
  };
  const bind = (pr: Prog, name: string, slot: number, t: WebGLTexture | null) => { gl.activeTexture(gl.TEXTURE0 + slot); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(pr.u(name), slot); gl.activeTexture(gl.TEXTURE0); };
  const draw = (m: { vao: WebGLVertexArrayObject | null; n: number }) => { gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_INT, 0); };

  const sunNow = (): V3 => {
    const { t } = orbNow(), a = Math.PI * (0.13 + 0.74 * t);
    return unit([-Math.cos(a) * 1.1, 0.34 + 0.5 * Math.sin(a), 0.42]);
  };

  const frame = (now: number) => {
    raf = 0;
    if (!visible || document.hidden) return;
    if (!built && !build()) { if (worldOk) raf = requestAnimationFrame(frame); return; }
    if (scrollY >= cam.end && !first) { last = now; return; } // paysage défilé hors de l'écran : tout s'arrête
    const still = prefersReducedMotion(), dt = first ? 16 : Math.min(100, now - last);
    // Au repos, 30 images par seconde suffisent à l'eau et aux nuages.
    if (!still && !moving && now - last < 30) { raf = requestAnimationFrame(frame); return; }
    // Machine lente : on baisse la définition plutôt que la fluidité.
    slow = slow * 0.95 + (dt > 48 ? 1 : 0) * 0.05;
    if (slow > 0.6 && quality > 0.5) { quality -= 0.2; slow = 0; }
    last = now;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (w !== W || h !== H) { W = w; H = h; titleDirty = true; }
    const dpr = Math.min(1.5, devicePixelRatio || 1) * quality, bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }

    /* Tout glisse vers son but, à vitesse indépendante de la cadence. */
    const ease = (ms: number) => (still ? 1 : 1 - Math.exp(-dt / ms));
    const G = goal(); moving = false;
    if (first) { cam.yh = G.yh; cam.end = G.end; }
    for (const k of ['x', 'y', 'z', 'yh', 'end'] as const) {
      const d = G[k] - cam[k], eps = k === 'yh' || k === 'end' ? 0.3 : 0.002;
      if (Math.abs(d) < eps) cam[k] = G[k]; else { cam[k] += d * ease(k === 'end' ? 170 : 380); moving = true; }
    }
    if (shownN !== stage.heights.length) { const n = stage.heights.length; days = Array.from({ length: n }, (_, i) => days[Math.min(days.length - 1, i)]); shownN = n; }
    let grow = false;
    days = days.map((v, i) => { const d = stage.heights[i] - v; if (Math.abs(d) < 0.002) return stage.heights[i]; grow = true; return v + d * ease(330); });
    const mixTo = (a: V3, b: V3, k: number): V3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    const S = SEASONS[stage.month], ks = ease(420);
    line += (S[0] - line) * ks; grass = mixTo(grass, S[1], ks); wood = mixTo(wood, S[2], ks); snowing += (SNOWING[stage.month] - snowing) * ks;
    sky = sky.map((c, i) => mixTo(c, skyGoal[i], ease(500))); night += (nightGoal - night) * ease(500);
    px += (mx * 0.22 - px) * ease(500); py += (my * 0.1 - py) * ease(500);
    const wd = stage.walked - walk; if (Math.abs(wd) > 0.01) { walk += still ? wd : Math.sign(wd) * Math.min(Math.abs(wd), dt * Math.max(0.004, Math.abs(wd) * 0.0016)); moving = true; }
    if (grow) moving = true;

    /* Titre : l'ancien s'efface, le nouveau arrive. */
    const el = document.querySelector<HTMLElement>('[data-sky-title]'), want = el?.textContent ?? '';
    if (!still && want !== titleShown && ink > 0.02) { ink = Math.max(0, ink - dt / 160); slide *= 0.9; moving = true; }
    else {
      if (want !== titleShown || titleDirty) { if (want !== titleShown) slide = still ? 0 : 60; titleDirty = false; writeTitle(); }
      if (ink < 1) { ink = still ? 1 : Math.min(1, ink + dt / 420); moving = true; }
      if (slide > 0.2) { slide -= slide * ease(190); moving = true; } else slide = 0;
    }
    if (still && moving) moving = false;

    /* Terrain et ombres : seulement quand ils changent. */
    const sun = sunNow(), shape = `${days.map(v => v.toFixed(3)).join()}|${halfWidth().toFixed(3)}`, key = `${shape}|${sun.map(v => v.toFixed(2)).join()}`;
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST);
    const bake = (m: typeof rough, what: 'land' | 'shade', from: number, to: number) => {
      gl.viewport(0, 0, m.w, m.h); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, Math.floor(from * m.h), m.w, Math.ceil((to - from) * m.h) + 1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, what === 'land' ? m.landF : m.shadeF);
      const pr = use(what === 'land' ? P.bake : P.shade);
      if (what === 'land') { gl.uniform1fv(pr.u('u_day'), days.map(top)); gl.uniform1i(pr.u('u_n'), days.length); gl.uniform1f(pr.u('u_wide'), wide()); gl.uniform1f(pr.u('u_trees'), m === fine ? 1 : 0); }
      else { bind(pr, 'u_land', 0, m.land); gl.uniform3fv(pr.u('u_sun'), sun); }
      draw(quad); gl.disable(gl.SCISSOR_TEST);
    };
    if (fineKey !== key) {
      // Le soleil seul a bougé : le relief fin reste valable, seules ses ombres se redessinent.
      const sunOnly = ground === fine && fineKey.startsWith(shape + '|');
      if (!sunOnly) {
        if (roughKey !== key) { bake(rough, 'land', 0, 1); bake(rough, 'shade', 0, 1); roughKey = key; step = 0; }
        ground = rough;
      }
      if (still) { bake(fine, 'land', 0, 1); bake(fine, 'shade', 0, 1); ground = fine; fineKey = key; }
      else if (sunOnly) { bake(fine, 'shade', 0, 1); fineKey = key; }
      else if (!grow) {
        const k = step % STRIPS;
        bake(fine, step < STRIPS ? 'land' : 'shade', k / STRIPS, (k + 1) / STRIPS);
        if (++step === STRIPS * 2) { ground = fine; fineKey = key; step = 0; }
      }
    }

    const { t, day } = orbNow(), low = 1 - Math.sin(Math.PI * t);
    const lamp: V3 = night > 0.5 ? [0.3, 0.42, 0.68] : day ? [1.25, 1.12 - low * 0.32, 0.98 - low * 0.55] : [0.5, 0.6, 0.85];
    const amb: V3 = night > 0.5 ? [0.075, 0.12, 0.23] : [0.32 + sky[2][0] * 0.12, 0.42 + sky[2][1] * 0.1, 0.62];
    const haze = mixTo(sky[2], sky[1], 0.12);
    const setSky = (pr: Prog) => {
      gl.uniform3fv(pr.u('u_s1'), sky[0]); gl.uniform3fv(pr.u('u_s2'), sky[1]); gl.uniform3fv(pr.u('u_s3'), sky[2]);
      gl.uniform1f(pr.u('u_night'), night); gl.uniform1f(pr.u('u_ink'), ink); gl.uniform1f(pr.u('u_slide'), slide);
      gl.uniform2f(pr.u('u_orb'), W * (0.06 + 0.88 * t), Math.min(cam.yh, H) * (W <= 700 && stage.view === 'calendar' ? 0.77 : 0.8 - Math.sin(Math.PI * t) * 0.38)); bind(pr, 'u_text', 3, text);
    };
    const { land, shade } = ground;
    const drawLand = (flip: number) => {
      const half = halfWidth(), hx = cam.x + (dayX(walk, half) - cam.x) * ((cam.z - TRAIL_Z) / (cam.z - PZ));
      let pr = use(P.land);
      bind(pr, 'u_land', 0, land); bind(pr, 'u_shade', 1, shade);
      gl.uniform3fv(pr.u('u_sun'), sun); gl.uniform3fv(pr.u('u_light'), lamp); gl.uniform3fv(pr.u('u_amb'), amb); gl.uniform3fv(pr.u('u_haze'), haze);
      gl.uniform1f(pr.u('u_flip'), flip); gl.uniform1f(pr.u('u_night'), night); gl.uniform1f(pr.u('u_line'), line); gl.uniform1f(pr.u('u_far'), 0.9);
      gl.uniform3fv(pr.u('u_grass'), grass); gl.uniform3fv(pr.u('u_wood'), wood); gl.uniform1f(pr.u('u_trail'), walk < 0 ? -999 : hx);
      draw(flip > 0 ? grid : gridFar);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      pr = use(P.stand);
      bind(pr, 'u_land', 0, land); bind(pr, 'u_sprite', 2, sprite); gl.uniform1f(pr.u('u_flip'), flip); gl.uniform3fv(pr.u('u_haze'), haze); gl.uniform1f(pr.u('u_night'), night);
      const size = W <= 700 ? 0.32 : 0.38;
      if (stage.hiker && walk >= 0) {
        gl.uniform1f(pr.u('u_kind'), 0); gl.uniform1f(pr.u('u_frame'), Math.abs(wd) > 0.02 ? Math.floor(now / 75) % 8 : 8);
        gl.uniform4f(pr.u('u_at'), hx, -1, TRAIL_Z, 0); gl.uniform2f(pr.u('u_size'), size, size); draw(quad);
      }
      gl.uniform1f(pr.u('u_kind'), 1);
      stage.late.forEach((n, i) => {
        if (!n || !days[i] || stage.view === 'band') return;
        const s = (0.85 + Math.min(4, n) * 0.16) * (W <= 700 ? 0.6 : 1), y = top(days[i]);
        gl.uniform4f(pr.u('u_at'), dayX(i, half) + Math.sin(now / 5200 + i) * 0.05, y - s * 0.2, PZ + 0.25, 0); gl.uniform2f(pr.u('u_size'), s * 1.25, s * 0.5); draw(quad);
      });
      gl.depthMask(true); gl.disable(gl.BLEND);
    };

    const wet = stage.view !== 'sky' || cam.yh < H;
    if (wet) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, mirrorF); gl.viewport(0, 0, MW, MH); gl.enable(gl.DEPTH_TEST);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); drawLand(-1);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, bw, bh); gl.disable(gl.DEPTH_TEST); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // Rien n'est dessiné sous la partie visible.
    gl.enable(gl.SCISSOR_TEST); gl.scissor(0, Math.max(0, Math.floor((H - cam.end) * bh / H)), bw, bh);
    let pr = use(P.sky); setSky(pr); draw(quad);
    if (wet) {
      gl.enable(gl.DEPTH_TEST);
      pr = use(P.lake); setSky(pr); bind(pr, 'u_mirror', 2, mirror); bind(pr, 'u_land', 0, land);
      // gl_FragCoord est en pixels du tampon : le shader du lac travaille dans ce repère.
      gl.uniform1f(pr.u('u_px'), dpr); gl.uniform3fv(pr.u('u_deep'), night > 0.5 ? [0.035, 0.09, 0.17] : mixTo(sky[0], [0.05, 0.25, 0.36], 0.55)); draw(quad);
      drawLand(1); gl.disable(gl.DEPTH_TEST);
    }
    gl.enable(gl.BLEND);
    pr = use(P.front);
    if (snowing > 0.02) { gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.uniform1f(pr.u('u_pass'), 0); gl.uniform1f(pr.u('u_snow'), snowing * 0.5); draw(quad); }
    if (stage.view === 'calendar' || stage.view === 'band' || cam.end < H - 1) {
      gl.blendFunc(gl.ZERO, gl.SRC_ALPHA); gl.uniform1f(pr.u('u_pass'), 1); gl.uniform1f(pr.u('u_end'), cam.end); gl.uniform1f(pr.u('u_fade'), stage.view === 'band' ? 46 : 34); draw(quad);
    }
    gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST);

    const F = focal(), half = halfWidth();
    const project: Projector = (i, what) => {
      // Le numéro du jour reste à l'aplomb de son sommet : seule sa hauteur est prise au bord de l'eau.
      const d = cam.z - (what === 'peak' ? PZ : 0.95), y = what === 'peak' ? top(days[i] ?? 0) : 0;
      return [W / 2 + ((dayX(i, half) - cam.x - px) * F) / (cam.z - PZ), cam.yh + ((cam.y + py - y) * F) / d];
    };
    watchers.forEach(f => f(project));
    if (first) { first = false; document.documentElement.dataset.drawn = ''; }
    if (!still) raf = requestAnimationFrame(frame);
  };
  let moving = true;

  wake = () => { if (!raf) raf = requestAnimationFrame(frame); };
  const pointer = (e: PointerEvent) => { if (e.pointerType !== 'mouse') return; mx = (e.clientX / innerWidth) * 2 - 1; my = 1 - (e.clientY / innerHeight) * 2; };
  const scrolled = () => { if (scrollY < cam.end) wake(); };
  addEventListener('scroll', scrolled, { passive: true });
  const seen = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) wake(); });
  const size = new ResizeObserver(() => wake());
  const theme = new MutationObserver(readSky), mq = matchMedia('(prefers-color-scheme: dark)');
  const show = () => { if (!document.hidden) { readSky(); wake(); } };
  const lost = (e: Event) => { e.preventDefault(); cancelAnimationFrame(raf); wake = () => {}; giveUp(); };
  const minute = setInterval(readSky, 60_000);
  seen.observe(canvas); size.observe(canvas); theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-sky'] });
  mq.addEventListener('change', readSky); addEventListener('pointermove', pointer, { passive: true }); document.addEventListener('visibilitychange', show);
  canvas.addEventListener('webglcontextlost', lost);
  document.fonts?.load('700 100px "Barlow Semi Condensed"').then(refreshTitle, () => {});
  readSky(); wake();

  return () => {
    cancelAnimationFrame(raf); raf = 0; wake = () => {}; clearInterval(minute);
    seen.disconnect(); size.disconnect(); theme.disconnect(); mq.removeEventListener('change', readSky);
    removeEventListener('scroll', scrolled); delete document.documentElement.dataset.drawn;
    removeEventListener('pointermove', pointer); document.removeEventListener('visibilitychange', show); canvas.removeEventListener('webglcontextlost', lost);
    for (const pr of Object.values(P)) gl.deleteProgram(pr.p);
    for (const x of [rough.land, rough.shade, fine.land, fine.shade, mirror, text, sprite]) gl.deleteTexture(x);
    for (const x of [rough.landF, rough.shadeF, fine.landF, fine.shadeF, mirrorF]) gl.deleteFramebuffer(x);
  };
}
