'use client';

import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {playMingyueSound} from './mingyue-sound';

const TEMPLE_ASSETS = {
  base: '/assets/mingyue/milestones/temple-01-base.webp',
  scaffolding: '/assets/mingyue/milestones/temple-02-scaffolding.webp',
  rising: '/assets/mingyue/milestones/temple-03-rising.webp',
  complete: '/assets/mingyue/milestones/temple-04-complete.webp',
  incense: '/assets/mingyue/milestones/temple-05-incense.webp',
  radiant: '/assets/mingyue/milestones/temple-06-radiant.webp',
  destroyed: '/assets/mingyue/milestones/temple-07-destroyed.webp',
  moss: '/assets/mingyue/milestones/temple-08-moss.webp',
  phoenix: '/assets/mingyue/milestones/temple-09-phoenix.webp',
  dragon_phoenix: '/assets/mingyue/milestones/temple-10-dragon-phoenix.webp',
} as const;

export type TempleKey = keyof typeof TEMPLE_ASSETS;
export type GlowLevel = 'none' | 'soft' | 'warm' | 'radiant' | 'phoenix' | 'dragon_phoenix' | 'rebirth' | 'danger';

const layerPrefixes: Partial<Record<TempleKey, string>> = {
  base: 't01', incense: 't05', radiant: 't06', destroyed: 't07', phoenix: 't09', dragon_phoenix: 't10',
};
type Wave = 'smoke' | 'dragon' | 'red-tail' | 'gold-tail';
const turn = 2 * Math.PI;
const frameInterval = 1000 / 60;

// Draw one physical pixel per strip. Only sample the occupied band, retaining the
// full transparent margins along the direction of displacement.
function drawWave(context: CanvasRenderingContext2D, image: HTMLImageElement, wave: Wave, seconds: number) {
  const {width, height} = context.canvas;
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  context.clearRect(0, 0, width, height);

  if (wave === 'smoke') {
    // Crossfade two ascending plumes half a cycle apart. Both converge on the
    // same source row with zero lateral displacement at the burner lip.
    const phase = seconds / 5.6 % 1;
    for (const progress of [phase, (phase + .5) % 1]) {
      const weight = .5 - .5 * Math.cos(turn * progress);
      for (let row = Math.floor(.28 * height); row < .79 * height; row++) {
        const y = row / height;
        const rise = Math.max(0, .76 - y);
        const offset = width * rise * .055 * Math.sin(18 * rise - seconds * 1.55);
        context.globalAlpha = weight * Math.min(1, Math.max(0, (y - .28) / .16));
        const sample = y + .18 * progress * rise;
        context.drawImage(image, 0, sample * sourceHeight, sourceWidth, sourceHeight / height,
          offset, row, width, 1);
      }
    }
    context.globalAlpha = 1;
    return;
  }

  if (wave === 'dragon') {
    const phase = turn * seconds / 4.8;
    for (let row = Math.floor(.07 * height); row < .58 * height; row++) {
      const y = row / height;
      const offset = width * (.014 * Math.sin(14 * y - phase) + .005 * Math.sin(25 * y - 2 * phase));
      context.drawImage(image, 0, y * sourceHeight, sourceWidth, sourceHeight / height,
        offset, row, width, 1);
    }
    return;
  }

  // The two tails trail in opposite directions. Leave the joint and the
  // overlapping feathers rigid, then increase the wave towards the tips.
  const red = wave === 'red-tail';
  const root = red ? .53 : .71;
  const span = red ? -.39 : .25;
  const start = Math.floor((red ? .13 : .67) * width);
  const end = (red ? .58 : .97) * width;
  for (let column = start; column < end; column++) {
    const x = column / width;
    const distance = Math.max(0, (x - root) / span);
    const offset = height * .033 * distance * distance * Math.sin(6 * distance - seconds * 2);
    context.drawImage(image, x * sourceWidth, 0, sourceWidth / width, sourceHeight,
      column, offset, 1, height);
  }
}

function WaveLayerCanvas({src, wave, playing}: {src: string; wave: Wave; playing: boolean}) {
  const imageRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const image = imageRef.current;
    const canvas = canvasRef.current;
    if (!playing || !canvas || !image) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    let stopped = false;
    let frame = 0;
    let nextPaint = 0;
    let width = 0;
    let height = 0;
    const resize = new ResizeObserver(([entry]) => {
      width = entry.contentRect.width;
      height = entry.contentRect.height;
    });
    resize.observe(canvas);

    const paint = (now: number) => {
      if (stopped) return;
      // Keep a stable 60 Hz cadence on 90/120/144 Hz displays without catch-up bursts.
      if (width && height && now + .5 >= nextPaint) {
        nextPaint = (now - nextPaint >= frameInterval ? now : nextPaint) + frameInterval;
        const scale = Math.max(1.5, window.devicePixelRatio);
        const pixelsX = Math.min(image.naturalWidth, Math.round(width * scale));
        const pixelsY = Math.min(image.naturalHeight, Math.round(height * scale));
        if (canvas.width !== pixelsX || canvas.height !== pixelsY) {
          canvas.width = pixelsX;
          canvas.height = pixelsY;
        }
        drawWave(context, image, wave, now / 1000);
        if (!canvas.hasAttribute('data-ready')) canvas.setAttribute('data-ready', '');
      }
      frame = requestAnimationFrame(paint);
    };
    image.decode().then(() => {
      if (!stopped) frame = requestAnimationFrame(paint);
    }, () => { /* Keep the image visible when decoding is unavailable. */ });
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [playing, src, wave]);

  return <span className={`temple-part temple-${wave}`}>
    {playing && <canvas ref={canvasRef} width={0} height={0} data-wave={wave} />}
    <img ref={imageRef} src={src} alt="" decoding="async" />
  </span>;
}

function TempleArtwork({temple, playing}: {temple: TempleKey; playing: boolean}) {
  const [failed, setFailed] = useState(false);
  const prefix = layerPrefixes[temple];
  const file = (part: string) => `/assets/mingyue/milestones/layers/${prefix}-${part}.webp`;
  const part = (name: string) => <img className={`temple-part temple-${name}`} src={file(name)} alt="" decoding="async" />;
  const building = <img className="tracking-milestone-temple" alt="" width={108} height={106}
    src={prefix && !failed ? file('temple') : TEMPLE_ASSETS[temple]} decoding="async" />;
  const legendary = temple === 'phoenix' || temple === 'dragon_phoenix';

  if (!prefix || failed) return <>{building}{temple === 'complete' && <span className="temple-candle" />}</>;

  return <span className="temple-art" onError={() => setFailed(true)}>
    {(legendary || temple === 'radiant') && part('sun')}
    {(legendary || temple === 'radiant' || temple === 'base') && <>
      {part('clouds-left')}
      {part('clouds-right')}
    </>}
    {temple === 'radiant' && <>
      {part('crane-left')}
      {part('crane-right')}
    </>}
    {temple === 'destroyed' && part('storm')}
    {temple === 'dragon_phoenix' && <WaveLayerCanvas src={file('dragon')} wave="dragon" playing={playing} />}
    {legendary && <span className="temple-part temple-flight">
      <WaveLayerCanvas src={file('phoenix-tail')} wave={temple === 'phoenix' ? 'red-tail' : 'gold-tail'} playing={playing} />
      {temple === 'phoenix' && part('phoenix-wing-left')}
      {part('phoenix-body')}
      {part(temple === 'phoenix' ? 'phoenix-wing-right' : 'phoenix-wing')}
    </span>}
    {building}
    {legendary && <span className="temple-candle" />}
    {temple === 'incense' && <>
      {part('lantern-1')}
      {part('lantern-2')}
      {part('lantern-3')}
      {part('lantern-4')}
      {part('burner')}
      <WaveLayerCanvas src={file('smoke')} wave="smoke" playing={playing} />
    </>}
    {temple === 'destroyed' && part('bolt')}
  </span>;
}

type StageProps = {temple: TempleKey; glow: GlowLevel; stageLabel: string; seal: string};

export function MilestoneTempleStage({temple, glow, stageLabel, seal}: StageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [pulse, setPulse] = useState(0);
  const sparkle = glow !== 'none' && glow !== 'danger' && glow !== 'soft';
  const sparkCount = glow === 'dragon_phoenix' || glow === 'phoenix' ? 7 : 5;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let visible = false;
    const update = () => {
      const active = visible && !document.hidden && !reduced.matches;
      setPlaying(active);
      if (!active) setPulse(0);
    };
    const observer = new IntersectionObserver(entries => {
      const latest = entries[entries.length - 1];
      visible = latest.isIntersecting && latest.intersectionRatio > 0;
      update();
    }, {threshold: [0, .001]});
    observer.observe(stage);
    document.addEventListener('visibilitychange', update);
    reduced.addEventListener('change', update);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
      reduced.removeEventListener('change', update);
    };
  }, []);

  function celebrate() {
    playMingyueSound('chime');
    if (playing) setPulse(previous => previous + 1);
  }

  return <div ref={stageRef} className="tracking-milestone-stage" title={stageLabel} data-playing={playing}>
    {glow !== 'none' && <span className="tracking-milestone-aura" aria-hidden="true" />}
    {sparkle && <span className="tracking-milestone-sparks" aria-hidden="true">
      {Array.from({length: sparkCount}, (_, index) => <i key={index} />)}
    </span>}
    <TempleArtwork temple={temple} playing={playing} />
    <span className="tracking-milestone-seal" aria-hidden="true">{seal}</span>
    <button type="button" className="temple-blessing" aria-label={`${stageLabel}，点亮瑞光`} onClick={celebrate}>
      {pulse > 0 && playing && <span key={pulse} className="temple-pulse" aria-hidden="true" onAnimationEnd={() => setPulse(0)} />}
    </button>
  </div>;
}
