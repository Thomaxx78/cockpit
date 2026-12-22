import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Check, ChevronLeft, ChevronRight, Map as MapIcon, Mountain, X } from 'lucide-react';
import { useEditors } from '../components/editors';
import { Dot, SubjectFilter } from '../components/ui';
import {
  buildScene, createRenderer, fitDistance, heights, lookNow, MONTHS, peakHeight, project, rowZ, viewProjection, type Camera, type Peak, type Renderer,
} from '../lib/massif';
import { useStage } from '../components/World';
import { prefersReducedMotion } from '../lib/motion';
import { loadLabel } from '../lib/relief';
import { useStore } from '../lib/store';
import { useTheme } from '../lib/theme';
import { fmtShort, go, timeRange, todayIso } from '../lib/utils';
import '../styles/massif.css';

const RELIEF = { yaw: -0.42, pitch: 0.56 }, MAP = { yaw: 0, pitch: Math.PI / 2 };
const SIGNS = 7; // sommets nommés en même temps
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const label = (p: Peak) => loadLabel({ hours: p.hours, events: p.events.length, dues: p.tasks.length });

export function Massif() {
  const { db, subject } = useStore();
  const { editEvent, editTask } = useEditors();
  const { resolved } = useTheme();
  const today = todayIso();
  useStage('sky');
  const [first, setFirst] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() - 1, 1); });
  const [only, setOnly] = useState('all');
  const [mode, setMode] = useState<'relief' | 'map'>('relief');
  const [picked, setPicked] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);

  const scene = useMemo(() => buildScene(db, first, today), [db, first, today]);
  const peaks = useMemo(() => scene.peaks.filter(p => only === 'all' || p.subject === only), [scene, only]);
  const sel = peaks.find(p => p.id === picked);
  const signs = useMemo(() => {
    const top = peaks.slice(0, SIGNS), extra = [picked, hover].map(id => peaks.find(p => p.id === id)).filter((p): p is Peak => !!p);
    return [...new Set([...extra, ...top])];
  }, [peaks, picked, hover]);

  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), marks = useRef<HTMLDivElement>(null), foot = useRef<HTMLDivElement>(null);
  const gl = useRef<Renderer | null>(null);
  const cam = useRef<Camera>({ yaw: -1.1, pitch: 0.2, dist: 1.5, x: 0, z: 0 }); // dist : multiple du cadrage idéal
  const goal = useRef<Camera>({ ...RELIEF, dist: 1, x: 0, z: 1 });
  const morph = useRef({ t0: 0, k: 1 });
  const raf = useRef(0);
  const live = useRef({ scene, peaks, signs, dark: resolved === 'dark' });
  live.current = { scene, peaks, signs, dark: resolved === 'dark' };
  const matrix = useRef(new Float32Array(16));

  /** Une image. Se relance tant que la caméra ou le relief bougent, puis s'arrête : rien ne tourne au repos. */
  const frame = useCallback((now: number) => {
    raf.current = 0;
    const c = canvas.current, r = gl.current, el = box.current;
    if (!c || !r || !el) return;
    const { scene: s, dark } = live.current;
    const w = el.clientWidth, h = el.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const still = prefersReducedMotion(), a = cam.current, g = goal.current;
    let moving = false;
    for (const key of ['yaw', 'pitch', 'dist', 'x', 'z'] as const) {
      const d = g[key] - a[key];
      if (still || Math.abs(d) < 0.0008) a[key] = g[key]; else { a[key] += d * 0.085; moving = true; }
    }
    if (morph.current.k < 1) {
      const t = still ? 1 : clamp((now - morph.current.t0) / 1300, 0, 1);
      morph.current.k = 1 - (1 - t) ** 4;
      if (t < 1) moving = true; else morph.current.k = 1;
    }
    const m = viewProjection({ ...a, dist: a.dist * fitDistance(w / h) }, w / h);
    matrix.current = m;
    r.draw(m, morph.current.k, lookNow(dark), s.todayX);

    // Repères HTML : placés par projection ; un panneau qui en recouvrirait un plus important s'efface.
    const floor = foot.current ? foot.current.offsetTop + (foot.current.lastElementChild as HTMLElement).offsetTop : h; // haut des puces
    const used: [number, number, number, number][] = [];
    for (const n of Array.from(marks.current?.children ?? []) as HTMLElement[]) {
      const [x, y] = project(m, Number(n.dataset.x), Number(n.dataset.y) * (n.dataset.grow ? morph.current.k : 1), Number(n.dataset.z), w, h);
      n.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      let show = x > 0 && x < w && (n.dataset.grow ? y > 136 && y < floor : y < floor - 56);
      if (show && n.dataset.grow) {
        const sign = n.firstElementChild as HTMLElement, sw = sign.offsetWidth, sh = sign.offsetHeight;
        // Près du bord droit, le panneau pointe vers la gauche.
        const flip = x + sw > w - 8;
        n.classList.toggle('flip', flip);
        const b: typeof used[number] = [flip ? x - sw : x, y - sh - 18, flip ? x + 14 : x + sw, y - 8];
        show = !used.some(o => b[0] < o[2] + 4 && b[2] > o[0] - 4 && b[1] < o[3] + 4 && b[3] > o[1] - 4);
        if (show) used.push(b);
      }
      n.style.visibility = show ? 'visible' : 'hidden';
    }
    if (moving) raf.current = requestAnimationFrame(frame);
  }, []);
  const wake = useCallback(() => { if (!raf.current) raf.current = requestAnimationFrame(frame); }, [frame]);

  useEffect(() => {
    gl.current = createRenderer(canvas.current!);
    if (!gl.current) { setBroken(true); return; }
    const ro = new ResizeObserver(wake);
    ro.observe(box.current!);
    const minute = setInterval(wake, 60_000); // la lumière suit l'heure
    return () => { ro.disconnect(); clearInterval(minute); cancelAnimationFrame(raf.current); raf.current = 0; gl.current?.dispose(); gl.current = null; };
  }, [wake]);

  const shape = `${scene.days}|${scene.rows.map(r => r.id + r.color).join()}|${first.getTime()}`;
  const drawn = useRef('');
  useEffect(() => {
    const r = gl.current;
    if (!r) return;
    const land = heights(scene, only);
    if (drawn.current === shape) r.morphTo(land); else r.setScene(scene, land);
    drawn.current = shape;
    morph.current = { t0: performance.now(), k: 0 };
    wake();
    return () => { if (!gl.current) drawn.current = ''; };
  }, [scene, only, shape, wake]);
  useEffect(wake, [signs, resolved, wake]);

  /* ---------- Caméra ---------- */
  const overview = useCallback((m: 'relief' | 'map') => { goal.current = { ...(m === 'map' ? MAP : RELIEF), dist: 1, x: 0, z: m === 'map' ? 0.4 : 1 }; wake(); }, [wake]);
  const choose = (m: 'relief' | 'map') => { setMode(m); setPicked(null); overview(m); };
  const pick = (p: Peak | null) => {
    setPicked(p?.id ?? null);
    if (p) { goal.current = { ...goal.current, x: p.x, z: rowZ(scene, p.row), dist: Math.min(goal.current.dist, 0.55) }; wake(); } else overview(mode);
  };
  const zoom = useCallback((f: number) => { goal.current.dist = clamp(goal.current.dist * f, 0.3, 1.5); wake(); }, [wake]);
  const slide = (dx: number) => { goal.current.x = clamp(goal.current.x + dx, -10, 10); wake(); };

  useEffect(() => {
    const c = canvas.current!;
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.001)); };
    c.addEventListener('wheel', wheel, { passive: false });
    return () => c.removeEventListener('wheel', wheel);
  }, [zoom]);

  const touches = useRef(new Map<number, [number, number]>());
  const moved = useRef(0);
  const nearest = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    let best: Peak | null = null, dist = e.pointerType === 'mouse' ? 26 : 38;
    for (const p of live.current.peaks) {
      const [x, y] = project(matrix.current, p.x, peakHeight(scene, p) * 0.8, rowZ(scene, p.row), r.width, r.height);
      const d = Math.hypot(x - (e.clientX - r.left), y - (e.clientY - r.top));
      if (d < dist) { dist = d; best = p; }
    }
    return best;
  };
  const down = (e: PointerEvent) => { touches.current.set(e.pointerId, [e.clientX, e.clientY]); moved.current = 0; e.currentTarget.setPointerCapture(e.pointerId); };
  const move = (e: PointerEvent) => {
    const old = touches.current.get(e.pointerId);
    if (!old) { if (e.pointerType === 'mouse') setHover(nearest(e)?.id ?? null); return; }
    const dx = e.clientX - old[0], dy = e.clientY - old[1];
    const other = [...touches.current].find(([id]) => id !== e.pointerId)?.[1];
    if (other) {
      // Deux doigts : pincer pour zoomer, glisser pour avancer dans le temps.
      zoom(Math.hypot(old[0] - other[0], old[1] - other[1]) / Math.max(20, Math.hypot(e.clientX - other[0], e.clientY - other[1])));
      slide(-dx * 0.012 * goal.current.dist);
    } else if (e.shiftKey || mode === 'map') {
      goal.current.z = clamp(goal.current.z - dy * 0.022 * goal.current.dist, -6, 6); slide(-dx * 0.022 * goal.current.dist);
    } else {
      goal.current.yaw = clamp(goal.current.yaw - dx * 0.005, -1.5, 1.5); goal.current.pitch = clamp(goal.current.pitch + dy * 0.004, 0.12, 1.5); wake();
    }
    moved.current += Math.abs(dx) + Math.abs(dy);
    touches.current.set(e.pointerId, [e.clientX, e.clientY]);
  };
  const up = (e: PointerEvent) => {
    touches.current.delete(e.pointerId);
    if (e.type === 'pointerup' && moved.current < 6) { const p = nearest(e); if (p || picked) pick(p); }
  };
  const keys = (e: KeyboardEvent) => {
    const run = ({ ArrowLeft: () => slide(-1), ArrowRight: () => slide(1), ArrowUp: () => zoom(0.85), ArrowDown: () => zoom(1.18), Escape: () => pick(null) } as Record<string, () => void>)[e.key];
    if (run) { e.preventDefault(); run(); }
  };

  const shift = (n: number) => { setPicked(null); setFirst(d => new Date(d.getFullYear(), d.getMonth() + n, 1)); };
  const last = new Date(first.getFullYear(), first.getMonth() + MONTHS - 1, 1);
  const month = (d: Date) => d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  const s = sel && subject(sel.subject);

  return (
    <div className="massif" ref={box}>
      <canvas
        ref={canvas} tabIndex={0} role="img" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => setHover(null)} onKeyDown={keys}
        className={hover ? 'over' : ''} aria-label={`Maquette de ${month(first)} à ${month(last)} : ${peaks.length} sommets. Flèches gauche et droite pour avancer dans le temps, haut et bas pour zoomer.`}
      />
      {broken && <p className="massif-broken">Ce navigateur n’affiche pas la 3D (WebGL 2). Le relief du calendrier donne la même information, mois par mois.</p>}

      <div ref={marks} className="massif-marks" hidden={broken}>
        {scene.todayX !== null && <div className="massif-today" data-x={scene.todayX} data-y={-0.55} data-z={scene.depth / 2} aria-hidden="true"><b>Aujourd’hui</b></div>}
        {scene.months.map(m => <div key={m.label} className="massif-month" data-x={m.x} data-y={-0.55} data-z={scene.depth / 2 + 0.25} aria-hidden="true"><span>{m.label}</span></div>)}
        {signs.map(p => (
          <div key={p.id} className={`massif-peak ${p.id === picked ? 'on' : ''}`} data-grow="1" data-x={p.x} data-y={peakHeight(scene, p)} data-z={rowZ(scene, p.row)}>
            <button className="massif-sign" onClick={() => pick(p)}><b>{p.name}</b><small>{fmtShort(p.day)} · {label(p)}</small></button>
          </div>
        ))}
      </div>

      <div className="massif-head">
        <div>
          <h2>Massif</h2>
          <p>{month(first)} – {month(last)}</p>
        </div>
        <div className="massif-tools">
          <button className="icon-btn" onClick={() => shift(-1)} aria-label="Un mois plus tôt"><ChevronLeft size={18} /></button>
          <button className="icon-btn" onClick={() => shift(1)} aria-label="Un mois plus tard"><ChevronRight size={18} /></button>
          <div className="massif-modes" role="group" aria-label="Point de vue">
            <button className={mode === 'relief' ? 'on' : ''} aria-pressed={mode === 'relief'} onClick={() => choose('relief')}><Mountain size={16} /> Relief</button>
            <button className={mode === 'map' ? 'on' : ''} aria-pressed={mode === 'map'} onClick={() => choose('map')}><MapIcon size={16} /> Carte</button>
          </div>
        </div>
      </div>

      <div className="massif-foot" ref={foot}>
        {sel ? (
          <section className="massif-card" aria-live="polite">
            <header>
              <div><h3>{new Date(sel.day + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
                <p><Dot color={s?.color} /> {s ? <button className="link" onClick={() => go('sujets/' + s.id)}>{s.name}</button> : 'Sans sujet'}</p></div>
              <button className="icon-btn" onClick={() => pick(null)} aria-label="Fermer"><X size={18} /></button>
            </header>
            {sel.events.map(e => <button key={e.id} className="massif-item" onClick={() => editEvent(e)}><b>{timeRange(e.start_time, e.end_time) || 'Journée'}</b><span>{e.name}</span></button>)}
            {sel.tasks.map(t => <button key={t.id} className="massif-item" onClick={() => editTask(t)}><b><Check size={14} strokeWidth={3} /></b><span>{t.name}</span></button>)}
          </section>
        ) : !peaks.length && <p className="massif-none">Aucun sommet sur ces quatre mois. Ajoute une réunion ou une échéance pour faire pousser la montagne.</p>}
        <SubjectFilter value={only} onChange={v => { setOnly(v); setPicked(null); overview(mode); }} />
      </div>
    </div>
  );
}
