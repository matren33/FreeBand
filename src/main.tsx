import '@fontsource-variable/archivo/wdth.css';
import { render } from 'preact';
import { renderMix } from './audio/render';
import { createEffect } from './model/factory';
import { EFFECT_SPECS } from './model/params';
import { studio } from './state/studio';
import { App } from './ui/App';
import './ui/styles.css';

render(<App />, document.getElementById('app')!);
studio.boot().catch((e: unknown) => studio.notify('error', `Démarrage impossible : ${e instanceof Error ? e.message : String(e)}`));

// Accès réservé aux tests de bout en bout, absent de la version publiée.
if (import.meta.env.DEV || import.meta.env.MODE === 'e2e') Object.assign(window, { studio, renderMix, createEffect, EFFECT_SPECS });
