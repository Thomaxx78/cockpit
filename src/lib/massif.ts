import type { CalEvent, DB, Task } from './types';
import { eventHours } from './relief';
import { iso } from './utils';

/* ---------- Le Massif ----------
   Quatre mois en maquette : une chaîne de montagnes par sujet (axe z), un pas par jour (axe x).
   L'altitude d'un sommet = la charge du sujet ce jour-là. Dessin en WebGL2, sans bibliothèque. */

export const MONTHS = 4;
export const WIDTH = 22; // largeur de la maquette (unités du monde)
const TALL = 2.7; // plus haut sommet
const PER_DAY = 2, PER_ROW = 8; // finesse du maillage

export type Peak = {
  id: string; day: string; x: number; row: number; load: number; hours: number; name: string;
  subject: string | null; events: CalEvent[]; tasks: Task[];
};
export type Scene = {
  start: Date; days: number; depth: number;
  rows: { id: string | null; name: string; color: string }[];
  peaks: Peak[];
  months: { label: string; x: number }[];
  todayX: number | null;
};

const dayIndex = (start: Date, d: string) => Math.round((new Date(d + 'T12:00:00').getTime() - start.getTime()) / 86400000 - 0.5);

export function buildScene(db: DB, first: Date, today: string): Scene {
  const start = new Date(first.getFullYear(), first.getMonth(), 1);
  const end = new Date(first.getFullYear(), first.getMonth() + MONTHS, 1);
  const days = Math.round((end.getTime() - start.getTime()) / 86400000);
  const x = (i: number) => ((i + 0.5) / days - 0.5) * WIDTH;
  const rows: Scene['rows'] = db.subjects.map(s => ({ id: s.id, name: s.name, color: s.color }));
  const known = new Set(db.subjects.map(s => s.id));
  const from = iso(start), to = iso(end);
  const inside = (d: string | null): d is string => !!d && d >= from && d < to;
  const events = db.events.filter(e => inside(e.date)), tasks = db.tasks.filter(t => inside(t.due_date) && t.status !== 'Terminé');
  if (!rows.length || [...events, ...tasks].some(i => !i.subject_id || !known.has(i.subject_id))) rows.push({ id: null, name: 'Sans sujet', color: '#7c8b99' });

  const map = new Map<string, Peak & { best: number }>();
  const at = (day: string, sid: string | null) => {
    const subject = sid && known.has(sid) ? sid : null;
    const id = `${day}|${subject}`;
    let p = map.get(id);
    if (!p) map.set(id, p = { id, day, x: x(dayIndex(start, day)), row: rows.findIndex(r => r.id === subject), load: 0, hours: 0, name: '', subject, events: [], tasks: [], best: 0 });
    return p;
  };
  for (const e of events) {
    const p = at(e.date, e.subject_id), h = eventHours(e), w = h || 1;
    p.events.push(e); p.hours += h; p.load += w;
    if (w > p.best) { p.best = w; p.name = e.name; }
  }
  for (const t of tasks) {
    const p = at(t.due_date!, t.subject_id);
    p.tasks.push(t); p.load += 0.75;
    if (0.75 > p.best) { p.best = 0.75; p.name = t.name; }
  }
  const months = Array.from({ length: MONTHS }, (_, i) => {
    const d = new Date(start.getFullYear(), start.getMonth() + i, 1);
    return { label: d.toLocaleDateString('fr-FR', { month: 'long' }), x: x(dayIndex(start, iso(d)) + 14) };
  });
  return {
    start, days, rows, months, peaks: [...map.values()].sort((a, b) => b.load - a.load),
    depth: Math.min(12, Math.max(5, rows.length * 1.15)), todayX: inside(today) ? x(dayIndex(start, today)) : null,
  };
}

export const rowZ = (s: Scene, row: number) => ((row + 0.5) / s.rows.length - 0.5) * s.depth;
const scale = (s: Scene) => Math.max(6, s.peaks[0]?.load ?? 0);
export const peakHeight = (s: Scene, p: Peak) => 0.14 + (p.load / scale(s)) ** 0.75 * TALL;

const noise = (i: number, k: number) => { const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v); };

/** Bruit doux : valeurs au hasard tous les `step` points, reliées en courbe. */
function rolling(i: number, k: number, step: number) {
  const x = i / step, z = k / step, x0 = Math.floor(x), z0 = Math.floor(z), e = (t: number) => t * t * (3 - 2 * t), fx = e(x - x0), fz = e(z - z0);
  const a = noise(x0, z0), b = noise(x0 + 1, z0), c = noise(x0, z0 + 1), d = noise(x0 + 1, z0 + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

/** Relief du maillage, et rang du sujet à qui appartient chaque point (pour sa couleur). */
export type Land = { h: Float32Array; row: Uint8Array };

/** Altitudes du maillage. `only` : un seul sujet reste debout, les autres redeviennent plaine. */
export function heights(s: Scene, only: string): Land {
  const nx = s.days * PER_DAY + 1, nz = s.rows.length * PER_ROW + 1;
  const h = new Float32Array(nx * nz), row = new Uint8Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    h[k * nx + i] = 0.02 + rolling(i, k, 9) * 0.13;
    row[k * nx + i] = Math.min(s.rows.length - 1, Math.floor(k / PER_ROW));
  }
  for (const p of s.peaks) {
    if (only !== 'all' && p.subject !== only) continue;
    const top = peakHeight(s, p);
    const ci = Math.round((p.x / WIDTH + 0.5) * (nx - 1)), ck = p.row * PER_ROW + PER_ROW / 2;
    const ri = 7 + top * 6.5, rk = 4.5 + top * 1.7; // pied de la montagne, en mailles
    const turn = noise(ci, ck) * 6.28, arms = 4 + Math.floor(noise(ck, ci) * 3); // arêtes, propres à chaque sommet
    for (let k = Math.max(0, Math.ceil(ck - rk)); k <= Math.min(nz - 1, ck + rk); k++) {
      for (let i = Math.max(0, Math.ceil(ci - ri)); i <= Math.min(nx - 1, ci + ri); i++) {
        const a = (i - ci) / ri, b = (k - ck) / rk, flat = Math.hypot(a, b);
        const d = flat * (1.16 + 0.2 * Math.cos(Math.atan2(b, a) * arms + turn + flat * 2.5));
        if (d >= 1) continue;
        const rough = d > 0.02 ? (noise(i + 9, k + 3) - 0.5) * 0.3 * Math.min(1, d * 3) + (rolling(i, k, 4) - 0.5) * 0.3 : 0;
        const v = (1 - d) ** 1.5 * top * (1 + rough) + 0.05;
        if (v > h[k * nx + i]) { h[k * nx + i] = v; row[k * nx + i] = p.row; }
      }
    }
  }
  return { h, row };
}

/* ---------- Petites matrices (colonnes) ---------- */
type Mat = Float32Array;
type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export type Camera = { yaw: number; pitch: number; dist: number; x: number; z: number };
const FOV = 0.6;

export function viewProjection(c: Camera, aspect: number): Mat {
  const target: V3 = [c.x, 0.4, c.z];
  const eye: V3 = [
    c.x + Math.sin(c.yaw) * Math.cos(c.pitch) * c.dist, 0.4 + Math.sin(c.pitch) * c.dist, c.z + Math.cos(c.yaw) * Math.cos(c.pitch) * c.dist,
  ];
  const f = unit(sub(target, eye));
  // « Haut » tiré du lacet : reste défini même à la verticale (vue carte).
  const up0: V3 = [-Math.sin(c.yaw) * Math.sin(c.pitch), Math.cos(c.pitch), -Math.cos(c.yaw) * Math.sin(c.pitch)];
  const r = unit(cross(f, up0)), u = cross(r, f);
  const t = 1 / Math.tan(FOV / 2), near = 0.5, far = 160;
  const A = (far + near) / (near - far), B = (2 * far * near) / (near - far);
  const v = [[...r, -dot(r, eye)], [...u, -dot(u, eye)], [-f[0], -f[1], -f[2], dot(f, eye)]];
  const m = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    m[i * 4] = (t / aspect) * v[0][i]; m[i * 4 + 1] = t * v[1][i];
    m[i * 4 + 2] = A * v[2][i] + (i === 3 ? B : 0); m[i * 4 + 3] = -v[2][i];
  }
  return m;
}

/** Point du monde → pixels CSS. */
export function project(m: Mat, x: number, y: number, z: number, w: number, h: number): [number, number] {
  const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * w, (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5) * h];
}

/** Recul nécessaire pour cadrer la maquette. Sur un écran étroit, on accepte d'en voir une partie. */
export const fitDistance = (aspect: number) => (WIDTH + 3) / (2 * Math.tan(FOV / 2) * Math.max(1, Math.min(2, aspect))) + 3.5;

/* ---------- Rendu ---------- */
const VERT = `#version 300 es
in vec2 a_pos; in float a_h0; in float a_h1; in float a_wall; in vec3 a_color;
uniform mat4 u_vp; uniform float u_morph;
out vec3 v_pos; out vec3 v_color; out float v_wall;
void main() {
  float y = a_wall > .5 ? -.55 : mix(a_h0, a_h1, u_morph);
  v_pos = vec3(a_pos.x, y, a_pos.y); v_color = a_color; v_wall = a_wall;
  gl_Position = u_vp * vec4(v_pos, 1.);
}`;
const FRAG = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_color; in float v_wall;
uniform vec3 u_sun; uniform vec3 u_light; uniform vec3 u_snow; uniform vec3 u_shade; uniform float u_today; uniform float u_width;
out vec4 o;
void main() {
  vec3 n = normalize(cross(dFdx(v_pos), dFdy(v_pos)));
  float h = v_pos.y;
  float wall = step(.001, v_wall);
  // Plaine enneigée à peine teintée ; les versants portent la couleur du sujet, le sommet redevient blanc.
  float slope = smoothstep(.14, .42, h) * (1. - smoothstep(.75, 1.9, h));
  float steep = smoothstep(.25, .8, 1. - abs(n.y));
  vec3 c = mix(u_snow, v_color, .07 + .5 * slope + .22 * steep * smoothstep(.2, .6, h));
  // Courbes de niveau, une maîtresse toutes les cinq
  float lv = h / .16, w = fwidth(lv);
  float line = 1. - smoothstep(0., 1.3, abs(fract(lv - .5) - .5) / max(w, 1e-4));
  float major = step(.5, 1. - step(.5, mod(floor(lv + .5), 5.)));
  c = mix(c, v_color * .8, line * (.28 + .34 * major) * (1. - smoothstep(.35, .9, w)) * step(.17, h));
  float lit = max(0., dot(n, u_sun));
  c *= mix(u_shade, u_light, .22 + .78 * lit);
  c = mix(c, mix(u_shade, u_snow, .3) * (.8 + .2 * abs(n.x)), wall);
  // Aujourd'hui : le trait jaune qui traverse tout le massif
  float d = abs(v_pos.x - u_today);
  c = mix(c, vec3(1., .784, 0.), 1. - smoothstep(u_width, u_width + fwidth(v_pos.x) * 1.2, d));
  o = vec4(c, 1.);
}`;

const rgb = (hex: string): V3 => {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  return Number.isNaN(n) ? [0.5, 0.55, 0.6] : [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
};

export type Look = { sun: V3; light: V3; snow: V3; shade: V3 };
/** Lumière de l'heure réelle : le soleil passe de gauche à droite, la nuit est lunaire. */
export function lookNow(dark: boolean): Look {
  const d = new Date(), h = d.getHours() + d.getMinutes() / 60, sky = document.documentElement.dataset.sky ?? 'day';
  const t = h >= 7 && h < 20 ? (h - 7) / 13 : 0.3;
  const a = Math.PI * (0.12 + 0.76 * t);
  const light: Record<string, V3> = { dawn: [1.08, 0.96, 0.86], day: [1.06, 1.05, 1.02], dusk: [1.1, 0.9, 0.78], night: [0.8, 0.9, 1.06] };
  const k = dark ? 0.88 : 1;
  const l = light[sky] ?? light.day;
  return {
    sun: unit([-Math.cos(a), 0.45 + 0.5 * Math.sin(a), 0.5]), light: [l[0] * k, l[1] * k, l[2] * k],
    snow: dark ? [0.72, 0.82, 0.92] : [1, 1, 1], shade: dark ? [0.13, 0.2, 0.3] : sky === 'night' ? [0.3, 0.4, 0.56] : [0.5, 0.61, 0.74],
  };
}

export type Renderer = { setScene(s: Scene, land: Land): void; morphTo(land: Land): void; draw(m: Mat, morph: number, look: Look, todayX: number | null): void; dispose(): void };

/** `null` si le navigateur n'a pas WebGL2. */
export function createRenderer(canvas: HTMLCanvasElement): Renderer | null {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true });
  if (!gl) return null;
  const prog = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { console.error(gl.getShaderInfoLog(sh)); return null; }
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(prog)); return null; }
  const vao = gl.createVertexArray(), buf = { pos: gl.createBuffer(), h0: gl.createBuffer(), h1: gl.createBuffer(), wall: gl.createBuffer(), color: gl.createBuffer(), idx: gl.createBuffer() };
  const uni = (n: string) => gl.getUniformLocation(prog, n);
  const u = { vp: uni('u_vp'), morph: uni('u_morph'), sun: uni('u_sun'), light: uni('u_light'), snow: uni('u_snow'), shade: uni('u_shade'), today: uni('u_today'), width: uni('u_width') };
  let tints: V3[] = [], count = 0, rim: number[] = [], from = new Float32Array(), to = new Float32Array(), morph = 1;

  /** Le bord est dessiné deux fois : en surface, et tout en bas pour former la tranche de la maquette. */
  const expand = (h: Float32Array) => { const out = new Float32Array(h.length + rim.length * 2); out.set(h); rim.forEach((v, i) => { out[h.length + i] = h[v]; }); return out; };
  const upload = (b: WebGLBuffer | null, name: string, size: number, data: Float32Array) => {
    const loc = gl.getAttribLocation(prog, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); }
  };
  const heightsUp = () => { gl.bindVertexArray(vao); upload(buf.h0, 'a_h0', 1, expand(from)); upload(buf.h1, 'a_h1', 1, expand(to)); };

  const paint = (row: Uint8Array) => {
    const out = new Float32Array((row.length + rim.length * 2) * 3);
    row.forEach((r, v) => out.set(tints[r], v * 3));
    gl.bindVertexArray(vao); upload(buf.color, 'a_color', 3, out);
  };

  return {
    setScene(s, { h, row }) {
      const nx = s.days * PER_DAY + 1, nz = s.rows.length * PER_ROW + 1, n = nx * nz;
      rim = [];
      for (let i = 0; i < nx; i++) rim.push((nz - 1) * nx + i);
      for (let k = nz - 2; k >= 0; k--) rim.push(k * nx + nx - 1);
      for (let i = nx - 2; i >= 0; i--) rim.push(i);
      for (let k = 1; k < nz; k++) rim.push(k * nx);
      const total = n + rim.length * 2;
      const pos = new Float32Array(total * 2), wall = new Float32Array(total);
      tints = s.rows.map(r => rgb(r.color));
      for (let k = 0; k < nz; k++) {
        for (let i = 0; i < nx; i++) {
          const v = k * nx + i;
          pos.set([(i / (nx - 1) - 0.5) * WIDTH, (k / (nz - 1) - 0.5) * s.depth], v * 2);
        }
      }
      rim.forEach((v, i) => {
        for (const [o, w] of [[n + i, 0.01], [n + rim.length + i, 1]]) {
          pos.set(pos.subarray(v * 2, v * 2 + 2), o * 2); wall[o] = w;
        }
      });
      const idx: number[] = [];
      for (let k = 0; k < nz - 1; k++) for (let i = 0; i < nx - 1; i++) {
        const a = k * nx + i, b = a + 1, c = a + nx, d = c + 1;
        // Diagonale alternée : facettes irrégulières, comme de la roche.
        if ((i + k) % 2) idx.push(a, c, b, b, c, d); else idx.push(a, c, d, a, d, b);
      }
      for (let i = 0; i < rim.length - 1; i++) { const a = n + i, c = a + rim.length; idx.push(a, c, a + 1, a + 1, c, c + 1); }
      count = idx.length;
      gl.bindVertexArray(vao);
      upload(buf.pos, 'a_pos', 2, pos); upload(buf.wall, 'a_wall', 1, wall); paint(row);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
      // Même maillage : on repart du relief affiché ; sinon les montagnes sortent du sol.
      from = to.length === h.length ? from.map((v, i) => v + (to[i] - v) * morph) : new Float32Array(h.length).fill(0.05);
      to = h; morph = 0; heightsUp();
    },
    morphTo({ h, row }) { paint(row); from = from.map((v, i) => v + (to[i] - v) * morph); to = h; morph = 0; heightsUp(); },
    draw(m, k, look, todayX) {
      morph = k;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.uniformMatrix4fv(u.vp, false, m); gl.uniform1f(u.morph, k);
      gl.uniform3fv(u.sun, look.sun); gl.uniform3fv(u.light, look.light); gl.uniform3fv(u.snow, look.snow); gl.uniform3fv(u.shade, look.shade);
      gl.uniform1f(u.today, todayX ?? 999); gl.uniform1f(u.width, 0.028);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
    },
    dispose() { Object.values(buf).forEach(b => gl.deleteBuffer(b)); gl.deleteVertexArray(vao); gl.deleteProgram(prog); },
  };
}
