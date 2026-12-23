import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ParamSpec } from '../model/params';
import { studio, type State } from '../state/studio';
import { useSelect } from '../state/store';
import { Icon, type IconName } from './icons';
import { openMenu } from './menu';

export const useStudio = <T,>(select: (s: State) => T): T => useSelect(studio.store, select);

export function useFrame(callback: () => void): void {
  const latest = useRef(callback);
  latest.current = callback;
  // Posé et retiré avec les éléments : quand la disposition change, aucune image ne s'exécute sans eux.
  useLayoutEffect(() => {
    let id = 0;
    const loop = () => { latest.current(); id = requestAnimationFrame(loop); };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
}

export function IconButton({ icon, label, onClick, active, disabled, danger }: { icon: IconName; label: string; onClick: () => void; active?: boolean; disabled?: boolean; danger?: boolean }) {
  return (
    <button type="button" class={`icon${danger ? ' danger' : ''}`} title={label} aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

const decimal = (v: number, digits: number): string => v.toFixed(digits).replace('.', ',').replace(/^-(0(?:,0+)?)$/, '$1');

export function formatParam(v: number, s: ParamSpec): string {
  if (s.options) return s.options[Math.round(v)] ?? '';
  switch (s.unit) {
    case '%': return `${Math.round(v * 100)} %`;
    case 'Hz': return v >= 1000 ? `${decimal(v / 1000, 1)} kHz` : `${s.min < 10 && v < 20 ? decimal(v, 2) : Math.round(v)} Hz`;
    case 'dt': return `${v > 0 ? '+' : ''}${Math.round(v)}`;
    case 's': return v < 1 ? `${Math.round(v * 1000)} ms` : `${decimal(v, 2)} s`;
    case 'dB': return v <= -60 && s.min === -60 ? 'coupé' : `${decimal(v, 1)} dB`;
    case 'ct': return `${Math.round(v)} ct`;
    case ':1': return `${decimal(v, 1)}:1`;
    case 'Q': return `Q ${decimal(v, 1)}`;
    default: return decimal(v, s.step === 1 ? 0 : 2);
  }
}
export const formatPan = (v: number): string => (Math.abs(v) < 0.005 ? 'centre' : `${Math.round(Math.abs(v) * 100)} ${v < 0 ? 'G' : 'D'}`);

/** Position 0..1 d'une valeur sur le curseur, et l'inverse. */
export const toUnit = (v: number, s: ParamSpec): number => (s.scale === 'log' ? Math.log(v / s.min) / Math.log(s.max / s.min) : (v - s.min) / (s.max - s.min));
export const fromUnit = (u: number, s: ParamSpec): number => {
  const x = Math.min(1, Math.max(0, u));
  return s.scale === 'log' ? s.min * (s.max / s.min) ** x : s.min + (s.max - s.min) * x;
};

export function Param({ spec, value, onChange, format }: { spec: ParamSpec; value: number; onChange: (v: number) => void; format?: (v: number) => string }) {
  if (spec.options) {
    return (
      <label class="param">
        <span>{spec.label}</span>
        <select value={String(Math.round(value))} onChange={(e) => onChange(Number(e.currentTarget.value))}>
          {spec.options.map((o, i) => <option key={o} value={String(i)}>{o}</option>)}
        </select>
      </label>
    );
  }
  const text = (format ?? ((v: number) => formatParam(v, spec)))(value);
  return (
    <label class="param" title="Double-clic : valeur par défaut" onDblClick={() => onChange(spec.default)}
      onContextMenu={(e) => openMenu(e, { title: spec.label, detail: text, items: [{ label: `Valeur par défaut : ${(format ?? ((v: number) => formatParam(v, spec)))(spec.default)}`, hint: 'Double-clic', disabled: value === spec.default, run: () => onChange(spec.default) }] })}>
      <span>{spec.label}</span>
      <input type="range" min="0" max="1" step="0.001" value={toUnit(value, spec)} aria-valuetext={text}
        onInput={(e) => onChange(fromUnit(Number(e.currentTarget.value), spec))} />
      <output>{text}</output>
    </label>
  );
}

/** Champ qui ne valide qu'à la fin de la saisie. */
export function Field({ value, onCommit, label, type = 'text', ...rest }: { value: string; onCommit: (v: string) => void; label: string; type?: 'text' | 'number'; class?: string; step?: string; min?: string; max?: string; maxLength?: number; placeholder?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); };
  return (
    <input {...rest} {...({ type } as { type: 'text' })} aria-label={label} title={label} value={draft ?? value} onInput={(e) => setDraft(e.currentTarget.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(null); } e.stopPropagation(); }} />
  );
}

export function Meter({ id }: { id: string }) {
  const bar = useRef<HTMLSpanElement>(null);
  const level = useRef(0);
  useFrame(() => {
    const peak = studio.engine.level(id);
    const u = peak <= 0.001 ? 0 : Math.min(1, 1 + (20 * Math.log10(peak)) / 60);
    const next = Math.max(u, level.current - 0.018);
    if (next === level.current || !bar.current) return;
    level.current = next < 0.002 ? 0 : next;
    bar.current.style.setProperty('--level', String(level.current));
    bar.current.classList.toggle('hot', peak >= 0.98);
  });
  return <span class="meter" aria-hidden="true"><span ref={bar} /></span>;
}

export function Dialog({ title, onClose, children, class: name }: { title: string; onClose: () => void; children: ComponentChildren; class?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} class={name} onClose={onClose} onKeyDown={(e) => e.stopPropagation()} aria-label={title}>
      <header><h2>{title}</h2><IconButton icon="close" label="Fermer" onClick={() => ref.current?.close()} /></header>
      {children}
    </dialog>
  );
}
