import { useEffect, useRef, useState } from 'preact/hooks';

/** Téléphone, debout ou couché. Une tablette garde la disposition large, mais reçoit les mêmes gestes. */
const PHONE = '(max-width: 700px), (max-height: 500px) and (pointer: coarse)';

export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => matchMedia(PHONE).matches);
  useEffect(() => {
    const media = matchMedia(PHONE), change = () => setPhone(media.matches);
    media.addEventListener('change', change);
    change();
    return () => media.removeEventListener('change', change);
  }, []);
  return phone;
}

export interface TouchHandlers {
  /** Zone qui se saisit dès le contact, sans défilement : règle, poignée. */
  grab: (e: PointerEvent) => boolean;
  tap: (e: PointerEvent, double: boolean) => void;
  /** Appui long. Rend `true` si un déplacement commence. */
  hold: (e: PointerEvent) => boolean;
  drag: (e: PointerEvent) => void;
  drop: () => void;
  /** `ratio` depuis le début du pincement ; `null` à son premier instant. */
  pinch: (ratio: number | null, clientX: number) => void;
}

const HOLD_MS = 380, SLOP = 10, DOUBLE_MS = 320;

/**
 * Gestes au doigt sur un canevas qui défile. Un doigt fait défiler, avec l'élan du système (`touch-action: pan-x pan-y`) ;
 * un appui long saisit ; deux doigts zooment. Le défilement natif annule le pointeur : il ne reste alors rien à défaire.
 */
export function useTouch(target: { current: HTMLElement | null }, handlers: TouchHandlers) {
  const on = useRef(handlers);
  on.current = handlers;
  const s = useRef({ mode: 'idle' as 'idle' | 'wait' | 'drag' | 'pinch', id: -1, x: 0, y: 0, timer: 0, spread: 1, tap: { at: 0, x: 0, y: 0 } }).current;
  const rest = () => { clearTimeout(s.timer); if (s.mode === 'drag') on.current.drop(); s.mode = 'idle'; };

  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const spread = (t: TouchList) => Math.max(20, Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY));
    const middle = (t: TouchList) => (t[0]!.clientX + t[1]!.clientX) / 2;
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2 || s.mode === 'drag') return;
      if (e.cancelable) e.preventDefault();
      clearTimeout(s.timer);
      s.mode = 'pinch'; s.spread = spread(e.touches);
      on.current.pinch(null, middle(e.touches));
    };
    const move = (e: TouchEvent) => {
      if (s.mode !== 'drag' && s.mode !== 'pinch') return;
      if (e.cancelable) e.preventDefault();
      if (s.mode === 'pinch' && e.touches.length === 2) on.current.pinch(spread(e.touches) / s.spread, middle(e.touches));
    };
    const end = (e: TouchEvent) => { if (s.mode === 'pinch' && !e.touches.length) s.mode = 'idle'; };
    el.addEventListener('touchstart', start, { passive: false });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    return () => {
      clearTimeout(s.timer);
      el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end);
    };
  }, [target.current]);

  /** Chaque fonction rend `true` si elle a traité un doigt : la souris et le stylet gardent leur propre chemin. */
  return {
    down: (e: PointerEvent): boolean => {
      if (e.pointerType !== 'touch') return false;
      if (s.mode !== 'idle') return true;
      Object.assign(s, { id: e.pointerId, x: e.clientX, y: e.clientY });
      if (on.current.grab(e)) { s.mode = 'drag'; return true; }
      s.mode = 'wait';
      s.timer = window.setTimeout(() => {
        if (s.mode !== 'wait') return;
        s.mode = on.current.hold(e) ? 'drag' : 'idle';
        if (s.mode === 'drag') navigator.vibrate?.(12);
      }, HOLD_MS);
      return true;
    },
    move: (e: PointerEvent): boolean => {
      if (e.pointerType !== 'touch') return false;
      if (e.pointerId !== s.id) return true;
      if (s.mode === 'drag') on.current.drag(e);
      else if (s.mode === 'wait' && Math.hypot(e.clientX - s.x, e.clientY - s.y) > SLOP) rest();
      return true;
    },
    up: (e: PointerEvent): boolean => {
      if (e.pointerType !== 'touch') return false;
      if (e.pointerId !== s.id) return true;
      if (s.mode === 'wait') {
        const double = e.timeStamp - s.tap.at < DOUBLE_MS && Math.hypot(e.clientX - s.tap.x, e.clientY - s.tap.y) < 24;
        s.tap = { at: double ? 0 : e.timeStamp, x: e.clientX, y: e.clientY };
        rest();
        on.current.tap(e, double);
      } else if (s.mode === 'drag') rest();
      return true;
    },
    cancel: (e: PointerEvent): boolean => {
      if (e.pointerType !== 'touch') return false;
      if (e.pointerId === s.id && s.mode !== 'pinch') rest();
      return true;
    },
  };
}
