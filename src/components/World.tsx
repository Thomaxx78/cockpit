import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { mountWorld, onWorldLost, setStage, worldOk, type Stage } from '../lib/world';
import '../styles/world.css';

/** Vrai tant que le paysage WebGL est affichable ; sinon les pages reprennent le dessin SVG. */
export const useWorld = () => useSyncExternalStore(onWorldLost, () => worldOk);

/** Le paysage, derrière toute l'appli. Monté une seule fois : il survit aux changements de page et au verrou. */
export function World() {
  const ok = useWorld();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!ok) return;
    document.documentElement.dataset.world = '';
    const stop = mountWorld(canvas.current!);
    return () => { stop(); delete document.documentElement.dataset.world; };
  }, [ok]);
  // Sous le contenu, mais hors de #root : l'écran de démarrage et les fondus d'écran ne le touchent pas.
  return ok ? createPortal(<canvas ref={canvas} className="world" aria-hidden="true" />, document.body) : null;
}

/** Cadrage plein écran (verrou, Massif). */
export function useStage(view: Stage['view']) {
  useEffect(() => { setStage({ view, focus: null }); }, [view]);
}
