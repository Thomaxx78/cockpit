import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { prefersReducedMotion } from '../lib/motion';
import { altitudes, contours, loadLabel, reliefOf, ridge, shades, summits, useMorph, type Pt } from '../lib/relief';
import { useStore } from '../lib/store';
import { MOBILE, todayIso, useMedia } from '../lib/utils';
import { onWorldFrame, refreshTitle, setStage } from '../lib/world';
import { useStage, useWorld } from './World';

const path = (pts: Pt[]) => pts.map(p => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join('L');

/* Massifs lointains : pur décor, toujours les mêmes. */
const FAR = 'M0 66L6 57L11 62L19 47L25 56L31 51L38 61L47 50L53 57L61 43L68 55L74 49L82 59L90 46L96 54L100 50V100H0Z';
const MID = 'M0 74L8 68L14 73L23 60L30 70L40 64L49 74L57 62L64 71L73 63L80 73L88 61L95 69L100 65V100H0Z';

/** Soleil ou lune, à sa vraie place : lever à gauche vers 7 h, coucher à droite vers 20 h. */
function useSky() {
  const read = () => {
    const d = new Date(), h = d.getHours() + d.getMinutes() / 60;
    const day = h >= 7 && h < 20;
    const t = day ? (h - 7) / 13 : ((h - 20 + 24) % 24) / 11;
    return { day, x: 6 + t * 88, y: 62 - Math.sin(Math.PI * t) * 21 };
  };
  const [sky, setSky] = useState(read);
  useEffect(() => { const id = setInterval(() => setSky(read()), 60_000); return () => clearInterval(id); }, []);
  return sky;
}

/** Fond de l'écran de verrouillage : le paysage en plein écran, ou son dessin SVG. */
export function Backdrop() {
  useStage('lock');
  return useWorld() ? null : <Sky ground />;
}

/** Ciel, astre et massifs lointains (dessin SVG). */
function Sky({ ground = false }: { ground?: boolean }) {
  const sky = useSky();
  return (
    <div className="sky" aria-hidden="true">
      <i className={sky.day ? 'sky-sun' : 'sky-moon'} style={{ left: `${sky.x}%`, top: `${sky.y}%` }} />
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <path className="ridge-far" d={FAR} />
        <path className="ridge-mid" d={MID} />
        {ground && <path className="ridge-near" d="M0 88L9 82L17 87L28 78L37 85L50 80L61 88L74 79L86 86L100 80V100H0Z" />}
      </svg>
    </div>
  );
}

/** Le randonneur marche du début du mois jusqu'à aujourd'hui. Il avance le long de la crête. */
function useWalk(goal: number, key: string) {
  const [at, setAt] = useState(() => (prefersReducedMotion() ? goal : 0));
  const cur = useRef(at);
  useEffect(() => {
    if (prefersReducedMotion()) { cur.current = goal; setAt(goal); return; }
    const from = cur.current, t0 = performance.now() + 250, ms = 500 + Math.abs(goal - from) * 55;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      cur.current = from + (goal - from) * k * k * (3 - 2 * k);
      setAt(cur.current);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [goal, key]);
  return at;
}

type Props = {
  month?: Date; onDay?: (key: string) => void; selected?: string | null; className?: string; children?: ReactNode;
  /** Bandeau : titre écrit dans le ciel, et point de vue propre à la page. */
  title?: string; seat?: number;
};

/**
 * Bandeau de tête : le mois en relief, sous le ciel de l'heure qu'il est.
 * Avec `onDay` (calendrier), chaque sommet ouvre sa journée ; sinon le bandeau est compact.
 */
export function Relief(props: Props) {
  return useWorld() ? <Landscape {...props} /> : <Drawing {...props} />;
}

/** Repères HTML posés sur le paysage WebGL (lib/world.ts) : jours, panneaux, titre. */
function Landscape({ month, onDay, selected, className = '', children, title, seat = 0 }: Props) {
  const { db } = useStore();
  const today = todayIso();
  const ref = month ?? new Date();
  const y = ref.getFullYear(), m = ref.getMonth();
  const days = useMemo(() => reliefOf(db, y, m), [db, y, m]);
  const [hover, setHover] = useState<number | null>(null);
  const marks = useRef<HTMLDivElement>(null);
  const here = days.findIndex(d => d.key === today);
  const mobile = useMedia(MOBILE); // au téléphone un jour est toujours choisi : la caméra garde le mois entier
  const focus = selected && !mobile ? days.findIndex(d => d.key === selected) : -1;
  const full = !!onDay;

  useEffect(() => {
    setStage({
      view: full ? 'calendar' : 'band', month: m, seat, heights: altitudes(days), late: days.map(d => d.late),
      hiker: here >= 0, walked: here >= 0 ? here : days[0].key < today ? days.length : -1, focus: focus >= 0 ? focus : null,
    });
  }, [days, full, m, seat, here, focus, today]);
  useLayoutEffect(refreshTitle, [title]);

  // Chaque image : les repères suivent leur jour. Écriture directe, sans passer par React.
  useLayoutEffect(() => {
    if (!full) return;
    return onWorldFrame(at => {
      const box = marks.current;
      if (!box) return;
      const step = at(1, 'shore')[0] - at(0, 'shore')[0], w = box.clientWidth;
      for (const el of Array.from(box.children) as HTMLElement[]) {
        const i = Number(el.dataset.day);
        if (el.dataset.kind === 'day') {
          const [x, yy] = at(i, 'shore');
          el.style.transform = `translateX(${(x - step / 2).toFixed(1)}px)`; el.style.width = `${step.toFixed(1)}px`; el.style.setProperty('--y', `${yy.toFixed(1)}px`);
        } else {
          const [x, yy] = at(i, 'peak');
          el.style.transform = `translate(${x.toFixed(1)}px, ${yy.toFixed(1)}px)`;
          el.classList.toggle('at-end', x > w - 230);
          el.style.visibility = x < -20 || x > w + 20 ? 'hidden' : '';
        }
      }
    });
  }, [full, days]);

  const signs = !full ? [] : [...new Set([...(hover !== null ? [hover] : []), ...(focus >= 0 ? [focus] : hover !== null ? [] : summits(days))])];
  return (
    <section className={`relief ${full ? 'full' : 'compact'} ${className}`} aria-label={full ? 'Paysage du mois : plus un sommet est haut, plus la journée est chargée' : undefined} aria-hidden={full ? undefined : true}>
      {title && <div className="band-title" data-sky-title>{title}</div>}
      {full && (
        <div className="marks" ref={marks} onPointerLeave={() => setHover(null)} aria-hidden="true">
          {days.map((d, i) => (
            <button
              key={d.key} type="button" tabIndex={-1} data-kind="day" data-day={i}
              className={`mark-day ${d.key === today ? 'here' : ''} ${d.weekday % 6 === 0 ? 'off' : ''} ${d.weekday === 1 ? 'mon' : ''} ${selected === d.key ? 'on' : ''}`}
              onPointerEnter={e => e.pointerType === 'mouse' && setHover(i)} onClick={() => onDay!(d.key)}
            ><span>{d.day}</span></button>
          ))}
          {signs.map(i => (
            <div key={days[i].key} className="summit" data-kind="sign" data-day={i}>
              <span className="summit-sign">
                <b>{days[i].name || new Date(days[i].key + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long' })}</b>
                <small>{days[i].day} {ref.toLocaleDateString('fr-FR', { month: 'short' })} · {loadLabel(days[i])}</small>
              </span>
            </div>
          ))}
        </div>
      )}
      {children}
    </section>
  );
}

/** Le même mois en dessin SVG, pour les navigateurs sans WebGL 2. */
function Drawing({ month, onDay, selected, className = '', children }: Props) {
  const { db } = useStore();
  const today = todayIso();
  const ref = month ?? new Date();
  const y = ref.getFullYear(), m = ref.getMonth();
  const days = useMemo(() => reliefOf(db, y, m), [db, y, m]);
  const shown = useMorph(useMemo(() => altitudes(days), [days]));
  const { points, peaks } = ridge(shown);
  const [hover, setHover] = useState<number | null>(null);

  const n = days.length;
  const here = days.findIndex(d => d.key === today);
  // Sommet du jour i = point 2i+1 de la crête (cols et sommets alternent).
  const goal = here >= 0 ? here * 2 + 1 : days[0].key < today ? n * 2 : 0;
  const at = Math.min(useWalk(goal, days[0].key), points.length - 1);
  const i0 = Math.floor(at), a = points[i0], b = points[Math.min(points.length - 1, i0 + 1)], f = at - i0;
  const pos: Pt = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  const walking = Math.abs(goal - at) > 0.02;
  const stride = walking ? Math.sin(at * 5) : 0.8;

  const named = onDay ? summits(days) : [];
  const signs = hover !== null ? [hover] : named;

  return (
    <section className={`relief ${onDay ? 'full' : 'compact'} ${className}`} aria-label={onDay ? 'Relief du mois : plus un sommet est haut, plus la journée est chargée' : undefined} aria-hidden={onDay ? undefined : true}>
      <Sky />
      <svg className="relief-land" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="relief-shade" x1="0" x2="0" y1="50" y2="92" gradientUnits="userSpaceOnUse">
            <stop offset="0" className="shade-top" /><stop offset="1" className="shade-end" />
          </linearGradient>
          <linearGradient id="relief-snow" x1="0" x2="0" y1="50" y2="97" gradientUnits="userSpaceOnUse">
            <stop offset="0" className="snow-top" /><stop offset="1" className="snow-end" />
          </linearGradient>
        </defs>
        <path d={`M0 101L${path(points)}L100 101Z`} fill="url(#relief-snow)" />
        {/* Versant à l'ombre de chaque sommet, comme sur le logo. */}
        <path fill="url(#relief-shade)" d={shades(points, peaks).map(s => `M${path(s)}Z`).join('')} />
        {goal > 0 && <path className="trail" d={`M${path([...points.slice(0, i0 + 1), pos])}`} />}
      </svg>

      {here >= 0 && (
        <svg className="relief-hiker" style={{ left: `${pos[0]}%`, top: `${pos[1]}%` }} viewBox="-5 -9 10 9" aria-hidden="true">
          <path d={`M${stride} 0L.5 -1.4L0 -2.6L${-stride * 0.4} -1.3L${-stride} 0M0 -2.6L.45 -4.9M-1 -3.5L.45 -4.9L1.7 -3.6M1.7 -5.2V0`} />
          <circle cx=".6" cy="-6.1" r="1.05" />
        </svg>
      )}

      {/* Mauvais temps : des nuages sur les jours qui ont des actions en retard. */}
      {days.map((d, i) => d.late > 0 && (
        <svg key={d.key} className="cloud" viewBox="0 0 60 28" aria-hidden="true" style={{ left: `${peaks[i][0]}%`, top: `${peaks[i][1]}%`, '--s': Math.min(1.5, 0.85 + d.late * 0.15), '--i': i } as CSSProperties}>
          <path d="M12 26a9 9 0 0 1-1-18 13 13 0 0 1 24-3 10 10 0 0 1 14 7 7 7 0 0 1-1 14Z" />
        </svg>
      ))}

      {signs.map(i => {
        const d = days[i], x = peaks[i][0];
        return (
          <div key={d.key} className={`summit ${x < 14 ? 'at-start' : x > 86 ? 'at-end' : ''}`} style={{ left: `${x}%`, top: `${peaks[i][1]}%` }} aria-hidden="true">
            <span className="summit-sign">
              <b>{d.name || new Date(d.key + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long' })}</b>
              <small>{d.day} {ref.toLocaleDateString('fr-FR', { month: 'short' })} · {loadLabel(d)}</small>
            </span>
          </div>
        );
      })}

      {onDay && (
        // Raccourci à la souris vers la journée ; au clavier, la grille du mois donne le même accès.
        <div className="relief-days" onPointerLeave={() => setHover(null)} aria-hidden="true">
          {days.map((d, i) => (
            <button
              key={d.key} type="button" tabIndex={-1}
              className={`${d.key === today ? 'here' : ''} ${d.weekday % 6 === 0 ? 'off' : ''} ${d.weekday === 1 ? 'mon' : ''} ${selected === d.key ? 'on' : ''}`}
              onPointerEnter={e => e.pointerType === 'mouse' && setHover(i)} onClick={() => onDay(d.key)}
            ><span>{d.day}</span></button>
          ))}
        </div>
      )}
      {children}
    </section>
  );
}

/** Courbes de niveau propres à un sujet, dans sa couleur. */
export function Contours({ seed }: { seed: string }) {
  const rings = useMemo(() => contours(seed), [seed]);
  return (
    <svg className="contours" viewBox="0 0 400 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {rings.map((d, i) => <path key={i} d={d} className={i % 4 === 0 ? 'major' : ''} style={{ '--i': i } as CSSProperties} />)}
    </svg>
  );
}
