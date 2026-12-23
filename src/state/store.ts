import { useEffect, useState } from 'preact/hooks';

/** Magasin observable minimal. Les composants ne se redessinent que si leur sélection change. */
export class Store<S extends object> {
  private readonly listeners = new Set<() => void>();
  constructor(private value: S) {}
  get(): S { return this.value; }
  set(patch: Partial<S>): void {
    this.value = { ...this.value, ...patch };
    for (const l of [...this.listeners]) l();
  }
  subscribe(l: () => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
}

export function useSelect<S extends object, T>(store: Store<S>, select: (s: S) => T): T {
  const [, refresh] = useState(0);
  const value = select(store.get());
  useEffect(() => {
    let last = select(store.get());
    if (last !== value) refresh((n) => n + 1);
    return store.subscribe(() => {
      const next = select(store.get());
      if (next !== last) { last = next; refresh((n) => n + 1); }
    });
    // La fonction de sélection est relue à chaque rendu.
  }, [store]);
  return value;
}
