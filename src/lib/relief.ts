import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from './motion';
import { isActive, type CalEvent, type DB } from './types';
import { iso, todayIso, toMinutes } from './utils';

/* ---------- Relief du mois ----------
   Le mois est une chaîne de montagnes : un sommet par jour, d'autant plus haut que la journée
   est chargée (heures de réunion + échéances). Aucune valeur décorative : une journée vide est
   une vallée. */

export type ReliefDay = {
  key: string; day: number; weekday: number;
  /** Heures de réunion (sans les évènements sans horaire). */
  hours: number;
  events: number; dues: number;
  /** Échéances dépassées et toujours ouvertes : elles couvrent le sommet de nuages. */
  late: number;
  /** Charge utilisée pour l'altitude. */
  load: number;
  /** Élément le plus long du jour : il donne son nom au sommet. */
  name: string;
};

const DUE_LOAD = 0.75; // une échéance pèse trois quarts d'heure
const UNTIMED_LOAD = 1; // un évènement sans horaire pèse une heure
const FULL_DAY = 6; // charge à partir de laquelle un sommet atteint le haut du relief

/** Durée d'un évènement en heures (0 sans horaire). */
export const eventHours = (e: CalEvent) => {
  if (!e.start_time) return 0;
  const s = toMinutes(e.start_time);
  const end = e.end_time ? toMinutes(e.end_time) : s + 60;
  return (end > s ? end - s : 30) / 60;
};

export function reliefOf(db: DB, year: number, month: number): ReliefDay[] {
  const n = new Date(year, month + 1, 0).getDate(), today = todayIso();
  const days: (ReliefDay & { best: number })[] = Array.from({ length: n }, (_, i) => {
    const d = new Date(year, month, i + 1);
    return { key: iso(d), day: i + 1, weekday: d.getDay(), hours: 0, events: 0, dues: 0, late: 0, load: 0, name: '', best: 0 };
  });
  const prefix = days[0].key.slice(0, 7);
  const at = (date: string) => (date.startsWith(prefix) ? days[Number(date.slice(8)) - 1] : undefined);
  for (const e of db.events) {
    const d = at(e.date);
    if (!d) continue;
    const h = eventHours(e), w = h || UNTIMED_LOAD;
    d.events++; d.hours += h; d.load += w;
    if (w > d.best) { d.best = w; d.name = e.name; }
  }
  for (const t of db.tasks) {
    const d = t.due_date && t.status !== 'Terminé' ? at(t.due_date) : undefined;
    if (!d) continue;
    d.dues++; d.load += DUE_LOAD;
    if (t.due_date! < today && isActive(t.status)) d.late++;
    if (DUE_LOAD > d.best) { d.best = DUE_LOAD; d.name = t.name; }
  }
  return days;
}

/** Altitudes de 0 à 1. L'échelle ne grossit pas un mois calme : il reste vallonné. */
export function altitudes(days: ReliefDay[]) {
  const max = Math.max(FULL_DAY, ...days.map(d => d.load));
  return days.map(d => (d.load / max) ** 0.8);
}

export type Pt = [number, number];
const BASE = 87; // pied du relief (% de la hauteur du bandeau)
const TOP = 52; // plus haut sommet
const y = (h: number) => BASE - h * (BASE - TOP);

/** Crête : un sommet par jour, un col entre deux jours. Coordonnées en % du bandeau. */
export function ridge(h: number[]): { points: Pt[]; peaks: Pt[] } {
  const n = h.length;
  // Une journée chargée soulève aussi ses voisines : elle a des contreforts, comme une vraie montagne.
  // Le sommet lui-même garde l'altitude exacte de sa charge.
  const land = h.map((_, i) => Math.max(...h.map((v, j) => v * Math.max(0, 1 - Math.abs(i - j) * 0.36) - (i === j ? 0 : 0.03))));
  const peaks = land.map((v, i): Pt => [((i + 0.5) / n) * 100, y(Math.max(0, v))]);
  // Un léger dénivelé fixe évite une ligne parfaitement plate dans les vallées.
  const cols = Array.from({ length: n + 1 }, (_, i): Pt => {
    const a = Math.max(0, land[i - 1] ?? land[i] ?? 0), b = Math.max(0, land[i] ?? land[i - 1] ?? 0);
    return [(i / n) * 100, y(Math.min(a, b) * 0.7 + Math.max(a, b) * 0.2) + 1.2 + (i % 3) * 0.5];
  });
  const points: Pt[] = [];
  peaks.forEach((p, i) => points.push(cols[i], p));
  points.push(cols[n]);
  return { points, peaks };
}

/** Versants à l'ombre : de chaque vrai sommet jusqu'au creux suivant, comme sur le logo. */
export function shades(points: Pt[], peaks: Pt[]): Pt[][] {
  const out: Pt[][] = [];
  for (let i = 0; i < peaks.length; i++) {
    const top = peaks[i][1];
    if (top > (peaks[i - 1]?.[1] ?? 100) || top >= (peaks[i + 1]?.[1] ?? 100)) continue;
    let j = i;
    while (j + 1 < peaks.length && peaks[j + 1][1] > peaks[j][1]) j++;
    const edge = points.slice(i * 2 + 1, j * 2 + 2), w = peaks[j][0] - peaks[i][0];
    out.push([...edge, [peaks[j][0] - w * 0.35, 93], [peaks[i][0] + w * 0.18, 93], [peaks[i][0] - w * 0.06, (top + 93) / 2]]);
  }
  return out;
}

const resample = (h: number[], n: number) => (h.length === n ? h : Array.from({ length: n }, (_, i) => {
  const p = (i / (n - 1)) * (h.length - 1), a = Math.floor(p), b = Math.min(h.length - 1, a + 1);
  return h[a] + (h[b] - h[a]) * (p - a);
}));

/** Altitudes affichées : la montagne se soulève à l'ouverture, puis se déforme quand les données ou le mois changent. */
export function useMorph(target: number[]) {
  const [shown, setShown] = useState<number[]>(() => (prefersReducedMotion() ? target : target.map(() => 0)));
  const now = useRef(shown);
  const sig = target.map(v => v.toFixed(3)).join();
  useEffect(() => {
    const from = resample(now.current, target.length);
    const put = (v: number[]) => { now.current = v; setShown(v); };
    if (prefersReducedMotion()) { put(target); return; }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / 900));
      const e = 1 - (1 - k) ** 4;
      put(target.map((v, i) => from[i] + (v - from[i]) * e));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  return resample(shown, target.length);
}

/** Sommets à nommer : les plus chargés, assez éloignés pour que leurs panneaux ne se touchent pas. */
export function summits(days: ReliefDay[], count = 3, gap = 5) {
  const out: number[] = [];
  for (const { i } of days.map((d, i) => ({ i, load: d.load })).filter(d => d.load >= 1).sort((a, b) => b.load - a.load)) {
    if (out.every(o => Math.abs(o - i) >= gap)) out.push(i);
    if (out.length === count) break;
  }
  return out;
}

/** « 3 h 30 · 2 échéances » */
export function loadLabel(d: { hours: number; events: number; dues: number; late?: number }) {
  const min = Math.round(d.hours * 60);
  const h = min ? (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ' ' + String(min % 60).padStart(2, '0') : ''}`) : '';
  const due = d.dues ? `${d.dues} échéance${d.dues > 1 ? 's' : ''}${d.late ? ` (${d.late === d.dues ? '' : d.late + ' '}en retard)` : ''}` : '';
  const ev = !min && d.events ? `${d.events} événement${d.events > 1 ? 's' : ''}` : '';
  return [h, ev, due].filter(Boolean).join(' · ') || 'Rien de prévu';
}

/* ---------- Courbes de niveau ----------
   Chaque sujet a son propre terrain, tiré de son identifiant : toujours le même. */
export function contours(seed: string, rings = 11): string[] {
  let s = 2166136261;
  for (const c of seed) s = Math.imul(s ^ c.charCodeAt(0), 16777619);
  const rnd = () => { s = Math.imul(s ^ (s >>> 15), 2246822519); s = Math.imul(s ^ (s >>> 13), 3266489917); return ((s ^= s >>> 16) >>> 0) / 4294967296; };
  const waves = [2, 3, 5].map(k => ({ k, a: (0.09 + rnd() * 0.13) * (3 / (k + 1)), p: rnd() * Math.PI * 2 }));
  const dx = (rnd() - 0.5) * 9, dy = (rnd() - 0.5) * 5;
  return Array.from({ length: rings }, (_, r) => {
    const R = 10 + r * 13, k = r / rings;
    const pts = Array.from({ length: 72 }, (_, i) => {
      const t = (i / 72) * Math.PI * 2;
      const w = waves.reduce((sum, v) => sum + v.a * Math.sin(v.k * t + v.p + k * 1.3), 1);
      return `${(200 + dx * (rings - r) + Math.cos(t) * R * w * 1.35).toFixed(1)} ${(100 + dy * (rings - r) + Math.sin(t) * R * w).toFixed(1)}`;
    });
    return `M${pts.join('L')}Z`;
  });
}
