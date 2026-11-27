export type MingyuePresetId = 'celadon-soft' | 'parchment-warm' | 'ink-night' | 'moon-ivory';

export interface MingyueThemeConfig {
  preset: MingyuePresetId;
  brightness: number;      // 75..105 (100 = baseline, lower = softer dimmer veil)
  warmth: number;          // 0..100 (higher = warmer eye-care amber tint)
  ornamentOpacity: number; // 0..100 (ornament art visibility)
}

export const DEFAULT_MINGYUE_THEME: MingyueThemeConfig = {
  preset: 'celadon-soft',
  brightness: 98,
  warmth: 10,
  ornamentOpacity: 85,
};

export const MINGYUE_THEME_STORAGE_KEY = 'mingyue.theme.v1';

const VALID_PRESETS = new Set<MingyuePresetId>([
  'celadon-soft',
  'parchment-warm',
  'ink-night',
  'moon-ivory',
]);

export function normalizeMingyueTheme(raw: unknown): MingyueThemeConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const preset = VALID_PRESETS.has(obj.preset as MingyuePresetId)
    ? (obj.preset as MingyuePresetId)
    : DEFAULT_MINGYUE_THEME.preset;
  const clamp = (val: unknown, min: number, max: number, fallback: number) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
  };
  return {
    preset,
    brightness: clamp(obj.brightness, 75, 105, DEFAULT_MINGYUE_THEME.brightness),
    warmth: clamp(obj.warmth, 0, 100, DEFAULT_MINGYUE_THEME.warmth),
    ornamentOpacity: clamp(obj.ornamentOpacity, 0, 100, DEFAULT_MINGYUE_THEME.ornamentOpacity),
  };
}

export function applyMingyueTheme(raw: unknown): MingyueThemeConfig {
  const cfg = normalizeMingyueTheme(raw);
  if (typeof document === 'undefined') return cfg;
  const root = document.documentElement;
  root.dataset.mingyuePreset = cfg.preset;
  // Dimming veil when brightness < 100 (never uses CSS filter on body so fixed layout never breaks)
  const dimAlpha = cfg.brightness < 100 ? Number(((100 - cfg.brightness) * 0.0115).toFixed(4)) : 0;
  const liftAlpha = cfg.brightness > 100 ? Number(((cfg.brightness - 100) * 0.016).toFixed(4)) : 0;
  const warmAlpha = Number((cfg.warmth * 0.0022).toFixed(4));
  const ornOpacity = Number((cfg.ornamentOpacity / 100).toFixed(3));
  root.style.setProperty('--mingyue-dim-alpha', String(dimAlpha));
  root.style.setProperty('--mingyue-lift-alpha', String(liftAlpha));
  root.style.setProperty('--mingyue-warm-alpha', String(warmAlpha));
  root.style.setProperty('--mingyue-ornament-opacity', String(ornOpacity));
  try {
    localStorage.setItem(MINGYUE_THEME_STORAGE_KEY, JSON.stringify(cfg));
  } catch {}
  return cfg;
}

export function loadSavedMingyueTheme(): MingyueThemeConfig {
  try {
    const raw = localStorage.getItem(MINGYUE_THEME_STORAGE_KEY);
    if (raw) return normalizeMingyueTheme(JSON.parse(raw));
  } catch {}
  return { ...DEFAULT_MINGYUE_THEME };
}
