'use client';

import {useEffect, useId, useRef, useState} from 'react';

type Figure = {id: number; x: number; y: number};

const foreground = [
  'button, a, input, textarea, select, label, summary, [contenteditable], [tabindex]',
  'dialog, [role="dialog"], [role="alertdialog"], article, table, header, nav',
  'h1, h2, h3, h4, p, span, strong, small, dl',
  '.sidebar, .workspace-context-card, .panel:not(.patrol-overview), .panel-interactive, .batch-selection, .banner, .patrol-zen-banner',
].join(', ');

function openSceneryAt(event: MouseEvent) {
  const {clientX, clientY, target} = event;
  const root = document.documentElement;
  return target instanceof Element && !target.closest(foreground)
    && clientX >= 0 && clientX < root.clientWidth && clientY >= 0 && clientY < root.clientHeight;
}

function hits(figure: Element | null, x: number, y: number, padding: number) {
  const box = figure?.getBoundingClientRect();
  return !!box && box.width > 0 && box.height > 0
    && x >= box.left - padding && x <= box.right + padding
    && y >= box.top - padding && y <= box.bottom + padding;
}

function snowBurst(x: number, y: number, petals: number, flakes: number) {
  window.dispatchEvent(new CustomEvent('mingyue:snow-burst', {detail: {x, y, petals, flakes}}));
}

function SnowBoat({lit}: {lit: boolean}) {
  const id = useId();
  return <svg className="scenery-boat-art" viewBox="0 0 177 56" fill="none">
    <defs>
      <linearGradient id={id + '-canopy'} x1="0" x2="0" y1="10" y2="41" gradientUnits="userSpaceOnUse">
        <stop stopColor="#7d8179" /><stop offset="1" stopColor="#323a39" />
      </linearGradient>
      <radialGradient id={id + '-light'}>
        <stop stopColor="#ffebb2" /><stop offset=".33" stopColor="#f6c76c" stopOpacity=".86" />
        <stop offset="1" stopColor="#f1a84a" stopOpacity="0" />
      </radialGradient>
    </defs>
    <path className="scenery-hull-reflection" d="M37 48q49 4 103-3-9 7-47 9z" fill="var(--scenery-water-ink)" />
    <g className="scenery-boat-reflection" stroke="#526d73" strokeLinecap="round">
      <path d="M16 49q49 6 121-1M35 52q35 4 84-1M62 55h37" strokeWidth="1.2" />
      <path d="M5 45q20 4 46 3m78-2q23-1 41-6" strokeWidth=".8" />
    </g>
    <path d="M20 37q53 10 118-1l23-5q-9 10-30 14-58 9-93 0z" fill="#343e3e" />
    <path d="M30 40q56 10 115-3" stroke="#a1a292" strokeWidth="1.2" />
    <path d="M51 40c0-15 11-26 26-27l30-1c12 0 19 9 22 26q-40 6-78 2z" fill={'url(#' + id + '-canopy)'} stroke="#4b5350" />
    <path d="M65 40c1-16 9-26 22-27m-9 28c1-16 8-27 21-28m-8 28c0-15 6-25 16-28" stroke="#a6a28a" strokeOpacity=".64" />
    <path d="M50 33c3-12 13-21 26-22l25-2q16-1 23 12l-7-2-9-5-14 2-9-1-13 3-8 6-7 9z" fill="#e7eeeb" />
    <path d="M103 39q-1-16 7-17 9-1 12 15z" fill={lit ? '#8f633b' : '#313938'} />
    <path d="M36 40 50 29m94 13 21-29" stroke="#69726a" strokeWidth="1.4" strokeLinecap="round" />
    <path d="m35 41-8 8 4-1 8-10" fill="#69726a" />
    <g className="scenery-lantern-rays">
      <ellipse cx="113" cy="33" rx="24" ry="21" fill={'url(#' + id + '-light)'} />
      <rect x="110" y="28" width="6" height="8" rx="1.8" fill="#ffe8a5" stroke="#bf893d" strokeWidth=".7" />
      <path d="M105 47q8 1 20-1m-17 4 14-1m-12 4h8" stroke="#e8ab4c" strokeLinecap="round" />
    </g>
  </svg>;
}

export default function MingyueScenery({paused}: {paused: boolean}) {
  const boat = useRef<HTMLDivElement>(null);
  const branch = useRef<HTMLImageElement>(null);
  const nextId = useRef(0);
  const press = useRef<{x: number; y: number} | null>(null);
  const [night, setNight] = useState(false);
  const [lantern, setLantern] = useState<boolean>();
  const [hover, setHover] = useState<'boat' | 'branch' | null>(null);
  const [journey, setJourney] = useState({offset: 0, heading: 1});
  const [shake, setShake] = useState(0);
  const [ripples, setRipples] = useState<Figure[]>([]);
  const [cranes, setCranes] = useState<Figure[]>([]);
  const lit = lantern ?? night;

  useEffect(() => {
    const root = document.documentElement;
    const update = () => setNight(root.dataset.mingyuePreset === 'ink-night');
    const observer = new MutationObserver(update);
    update();
    observer.observe(root, {attributes: true, attributeFilter: ['data-mingyue-preset']});
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (paused) {
      setHover(null);
      setRipples([]);
      setCranes([]);
      return;
    }

    function rememberPress(event: PointerEvent) {
      press.current = openSceneryAt(event) && document.getSelection()?.type !== 'Range'
        ? {x: event.clientX, y: event.clientY}
        : null;
    }

    function pointAt(event: PointerEvent) {
      const {clientX: x, clientY: y} = event;
      const target = openSceneryAt(event) && document.getSelection()?.type !== 'Range'
        ? hits(boat.current, x, y, 7) ? 'boat' : hits(branch.current, x, y, 0) ? 'branch' : null
        : null;
      setHover(previous => previous === target ? previous : target);
    }

    function clearHover() {
      setHover(null);
    }

    function click(event: MouseEvent) {
      const origin = press.current;
      press.current = null;
      const {clientX: x, clientY: y} = event;
      if (event.button !== 0 || event.detail === 0 || event.defaultPrevented || document.hidden
        || document.getSelection()?.type === 'Range' || !openSceneryAt(event)
        || !origin || Math.hypot(x - origin.x, y - origin.y) > 8) return;

      const id = ++nextId.current;
      const height = document.documentElement.clientHeight;
      if (boat.current && hits(boat.current, x, y, 7)) {
        const hull = boat.current.getBoundingClientRect();
        setLantern(previous => !(previous ?? night));
        setJourney(previous => {
          const heading = previous.offset >= 3 ? -1 : previous.offset <= -2 ? 1 : previous.heading;
          return {offset: previous.offset + heading, heading};
        });
        setRipples(previous => [...previous.slice(-5), {id, x: hull.x + hull.width * .52, y: hull.bottom - 4}]);
      } else if (hits(branch.current, x, y, 0)) {
        setShake(id);
        snowBurst(x, y, 12, 22);
      } else if (y >= height * .76) {
        setRipples(previous => [...previous.slice(-5), {id, x, y}]);
      } else if (y <= height * .56) {
        setCranes(previous => previous.length < 2 ? [...previous, {id, x, y: Math.max(height * .13, y)}] : previous);
        snowBurst(x, y, 0, 9);
      }
    }

    window.addEventListener('pointerdown', rememberPress, {passive: true});
    window.addEventListener('pointermove', pointAt, {passive: true});
    window.addEventListener('click', click, {passive: true});
    window.addEventListener('blur', clearHover);
    document.documentElement.addEventListener('pointerleave', clearHover);
    return () => {
      window.removeEventListener('pointerdown', rememberPress);
      window.removeEventListener('pointermove', pointAt);
      window.removeEventListener('click', click);
      window.removeEventListener('blur', clearHover);
      document.documentElement.removeEventListener('pointerleave', clearHover);
    };
  }, [paused, night]);

  useEffect(() => {
    document.body.classList.toggle('scenery-hover', !paused && hover !== null);
    return () => document.body.classList.remove('scenery-hover');
  }, [hover, paused]);

  return <div className="mingyue-scenery" data-scenery-paused={paused} aria-hidden="true">
    <div className="scenery-branch-sway">
      <img key={shake} ref={branch} src="/assets/mingyue/ornament-moon-branch.png" alt="" decoding="async" draggable={false}
        className="ambient-ornament-moon" data-scenery-branch="" data-branch-shaken={shake > 0}
        onAnimationEnd={() => setShake(0)} />
    </div>
    <div className="scenery-boat-course" hidden={paused} style={{'--scenery-journey': journey.offset} as React.CSSProperties}>
      <div className="scenery-boat-drift">
        <div ref={boat} className="scenery-boat" data-scenery-boat="" data-boat-lantern={lit ? 'on' : 'off'}
          data-boat-journey={journey.offset} data-boat-hover={hover === 'boat'}>
          <SnowBoat lit={lit} />
        </div>
      </div>
    </div>
    {!paused && <div data-scenery-ripples="">
      {ripples.map(({id, x, y}) => <div key={id} className="scenery-ripple" data-scenery-ripple=""
        style={{left: x, top: y}} onAnimationEnd={() => setRipples(previous => previous.filter(item => item.id !== id))}>
        <i /><i /><i />
      </div>)}
    </div>}
    {!paused && <div data-scenery-cranes="">
      {cranes.map(({id, x, y}) => <div key={id} className="scenery-crane" data-scenery-crane=""
        data-crane-direction={x < window.innerWidth / 2 ? 'east' : 'west'}
        style={{left: x, top: y}} onAnimationEnd={event => {
          if (event.target === event.currentTarget) setCranes(previous => previous.filter(item => item.id !== id));
        }}>
        <svg viewBox="0 0 128 56" fill="currentColor">
          <path d="M24 35 2 38l25-1L9 43l34-7q15 4 32-2c11-4 17-12 28-12l10 3 13-1-14-4q-4-6-12-4c-12 2-19 11-30 12-17 1-26-5-43 3z" />
          <path className="scenery-crane-wing" d="M53 31C42 23 38 8 15 4c14 11 15 27 41 31l11-5z" />
          <path className="scenery-crane-far-wing" d="M56 31C53 19 54 13 41 4c21 6 21 16 29 26z" opacity=".48" />
          <path d="m102 17 6 2-4 1z" fill="var(--cinnabar)" />
        </svg>
      </div>)}
    </div>}
  </div>;
}
