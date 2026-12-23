/** Entrée Web MIDI. Accès demandé sur un geste explicite, sans SysEx. */
export interface MidiHandlers {
  noteOn(pitch: number, velocity: number): void;
  noteOff(pitch: number): void;
  onDevices(names: string[]): void;
}

export async function openMidi(h: MidiHandlers): Promise<() => void> {
  if (!navigator.requestMIDIAccess) throw new Error('Ce navigateur ne prend pas en charge Web MIDI.');
  let access: MIDIAccess;
  try { access = await navigator.requestMIDIAccess({ sysex: false }); } catch { throw new Error('Accès MIDI refusé. Autorisez-le dans les réglages du site.'); }
  const onMessage = (e: Event) => {
    const [status = 0, pitch = 0, velocity = 0] = (e as MIDIMessageEvent).data ?? [];
    const kind = status & 0xf0;
    if (kind === 0x90 && velocity > 0) h.noteOn(pitch, velocity);
    else if (kind === 0x80 || kind === 0x90) h.noteOff(pitch);
  };
  const bind = () => {
    const inputs = [...access.inputs.values()];
    for (const i of inputs) i.onmidimessage = onMessage;
    h.onDevices(inputs.map((i) => i.name ?? 'Entrée MIDI'));
  };
  access.onstatechange = bind;
  bind();
  return () => { access.onstatechange = null; for (const i of access.inputs.values()) i.onmidimessage = null; };
}
