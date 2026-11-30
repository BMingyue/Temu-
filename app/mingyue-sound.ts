'use client';

type MingyueSound = 'water' | 'chime' | 'jade' | 'zen';
type Voice = {frequency: number; peak: number; duration: number; endFrequency?: number};

const storageKey = 'mingyue.sound.v1';
const D5 = 587.3;
const E5 = 659.3;
const G5 = 784;
const A5 = 880;
const sounds: Record<MingyueSound, Voice[]> = {
  water: [
    {frequency: E5, endFrequency: A5, peak: .028, duration: .18},
    {frequency: 2 * A5, peak: .007, duration: .09},
  ],
  chime: [
    {frequency: A5, peak: .026, duration: .32},
    {frequency: 2 * E5, peak: .012, duration: .24},
  ],
  jade: [
    {frequency: G5, peak: .034, duration: .22},
    {frequency: 2 * D5, peak: .012, duration: .15},
  ],
  zen: [
    {frequency: D5, peak: .026, duration: .52},
    {frequency: A5, peak: .012, duration: .38},
  ],
};
let context: AudioContext | undefined;

export function loadMingyueSoundEnabled(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(storageKey) === 'on';
  } catch {
    return false;
  }
}

export function setMingyueSoundEnabled(enabled: boolean): boolean {
  try {
    window.localStorage.setItem(storageKey, enabled ? 'on' : 'off');
    return enabled;
  } catch {
    return loadMingyueSoundEnabled();
  }
}

export function playMingyueSound(kind: MingyueSound, options?: {force?: boolean}): void {
  if (typeof window === 'undefined' || typeof document === 'undefined' || document.hidden) return;
  const enabled = loadMingyueSoundEnabled();
  if (!enabled && !options?.force) return;

  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const Audio = window.AudioContext
      || (window as Window & {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!Audio) return;
    if (!context || context.state === 'closed') context = new Audio();
    if (context.state === 'suspended') void context.resume().catch(() => {});
    const start = context.currentTime;
    for (const voice of sounds[kind]) {
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      const end = start + voice.duration;
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(voice.frequency, start);
      if (voice.endFrequency) oscillator.frequency.exponentialRampToValueAtTime(voice.endFrequency, start + .08);
      envelope.gain.setValueAtTime(.0001, start);
      envelope.gain.exponentialRampToValueAtTime(voice.peak, start + .012);
      envelope.gain.exponentialRampToValueAtTime(.0001, end);
      oscillator.connect(envelope);
      envelope.connect(context.destination);
      oscillator.onended = () => {
        oscillator.disconnect();
        envelope.disconnect();
      };
      oscillator.start(start);
      oscillator.stop(end);
    }
    window.dispatchEvent(new CustomEvent('mingyue:sound-played', {detail: {kind, enabled}}));
  } catch {
    // Sound is optional, including when the audio device is unavailable.
  }
}
