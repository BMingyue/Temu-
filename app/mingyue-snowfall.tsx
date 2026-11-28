'use client';

import {useEffect, useRef} from 'react';

const depthLayers = [
  {size: 4.5, drift: 8, fall: 15, sway: 5, opacity: .73, spin: 0},
  {size: 8, drift: 14, fall: 24, sway: 8, opacity: .79, spin: 0},
  {size: 16, drift: 21, fall: 34, sway: 11, opacity: .67, spin: .34},
  {size: 9, drift: 13, fall: 23, sway: 13, opacity: .66, spin: .68},
];
const margin = 20;
const breezeRadius = 100;
const turn = Math.PI * 2;

type Particle = {
  depth: number;
  x: number;
  y: number;
  phase: number;
  scale: number;
  angle: number;
};
type BurstParticle = Particle & {vx: number; vy: number; age: number; life: number; blush: boolean};
type SnowBurst = {x: number; y: number; petals: number; flakes: number};
export type SnowDensity = 'light' | 'medium' | 'calm';

function makeSprite(night: boolean, depth: number, blush = false) {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 48;
  const context = sprite.getContext('2d');
  if (!context) return sprite;

  if (depth === 3) {
    const pigment = context.createLinearGradient(14, 9, 33, 38);
    pigment.addColorStop(0, night ? '#fff9e2' : '#fffdf7');
    pigment.addColorStop(.56, night ? '#f4e4ae' : '#efe0a8');
    pigment.addColorStop(1, night ? '#e3c679' : '#cbb26e');
    context.fillStyle = pigment;
    context.beginPath();
    context.moveTo(11, 29);
    context.bezierCurveTo(15, 20, 24, 15, 30, 10);
    context.bezierCurveTo(32, 11, 33, 15, 34, 17);
    context.bezierCurveTo(47, 17, 33, 36, 21, 38);
    context.bezierCurveTo(17, 39, 11, 36, 11, 29);
    context.closePath();
    context.fill();
    context.strokeStyle = 'rgba(100,139,136,.36)';
    context.lineWidth = .9;
    context.stroke();
    context.strokeStyle = 'rgba(255,250,224,.9)';
    context.beginPath();
    context.moveTo(14, 32);
    context.quadraticCurveTo(22, 29, 34, 17);
    context.stroke();
    return sprite;
  }

  const glow = context.createRadialGradient(24, 24, 0, 24, 24, 24);
  glow.addColorStop(0, night ? 'rgba(248,253,255,.99)' : 'rgba(255,255,251,.99)');
  glow.addColorStop(depth === 0 ? .32 : .24, night ? 'rgba(224,241,255,.88)' : 'rgba(253,255,254,.94)');
  glow.addColorStop(.54, blush ? 'rgba(232,208,142,.48)' : night ? 'rgba(181,218,247,.23)' : 'rgba(106,149,157,.39)');
  glow.addColorStop(1, 'rgba(150,180,201,0)');
  context.fillStyle = glow;
  context.globalAlpha = depth === 2 ? .52 : 1;
  context.fillRect(0, 0, 48, 48);

  if (depth === 2) {
    context.translate(24, 24);
    const drawArms = () => {
      context.beginPath();
      for (let arm = 0; arm < 6; arm++) {
        context.moveTo(0, 1);
        context.lineTo(0, -18);
        context.moveTo(-4.5, -14);
        context.lineTo(0, -10);
        context.lineTo(4.5, -14);
        context.rotate(turn / 6);
      }
      context.stroke();
    };
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.globalAlpha = 1;
    context.strokeStyle = night ? 'rgba(184,220,250,.38)' : 'rgba(98,145,153,.42)';
    context.lineWidth = 3.6;
    drawArms();
    context.strokeStyle = night ? 'rgba(248,253,255,.96)' : 'rgba(255,255,251,.98)';
    context.lineWidth = 1.55;
    drawArms();
  }
  return sprite;
}

function particle(depth: number, x: number, y: number): Particle {
  return {depth, x, y, phase: Math.random() * turn, scale: .72 + Math.random() * .6, angle: Math.random() * turn};
}

export default function MingyueSnowfall({paused, density = 'medium'}: {paused: boolean; density?: SnowDensity}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const setDensity = useRef<(value: SnowDensity) => void>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || paused) return;

    const root = document.documentElement;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0;
    let height = 0;
    let frame: number | undefined;
    let lastTime = 0;
    let elapsed = 0;
    let sprites: HTMLCanvasElement[] = [];
    let blushSprite: HTMLCanvasElement;
    let particles: Particle[] = [];
    let retiring: Particle[] = [];
    let densityFade = 1;
    let currentDensity: SnowDensity = 'medium';
    let bursts: BurstParticle[] = [];
    let breeze = {x: 0, y: 0, until: 0, direction: 1};

    function drawParticle(context: CanvasRenderingContext2D, snow: Particle, opacity = 1, sprite = sprites[snow.depth]) {
      const layer = depthLayers[snow.depth];
      const size = layer.size * snow.scale;
      context.globalAlpha = layer.opacity * opacity;
      if (layer.spin) {
        context.save();
        context.translate(snow.x, snow.y);
        context.rotate(snow.angle);
        context.drawImage(sprite, -size / 2, -size / 2, size, size);
        context.restore();
      } else {
        context.drawImage(sprite, snow.x - size / 2, snow.y - size / 2, size, size);
      }
    }

    function draw() {
      if (!context) return;
      context.clearRect(0, 0, width, height);
      for (const snow of retiring) drawParticle(context, snow, 1 - densityFade);
      for (const snow of particles) drawParticle(context, snow, motion.matches ? .72 : densityFade);
      for (const snow of bursts) {
        const visibility = Math.min(1, (snow.life - snow.age) * 1.55);
        drawParticle(context, snow, visibility * (snow.depth === 3 ? 1.28 : 1), snow.blush ? blushSprite : undefined);
      }
    }

    function animate(time: number) {
      frame = undefined;
      if (document.hidden) return;
      if (motion.matches) {
        resize();
        return;
      }
      const delta = lastTime ? Math.min((time - lastTime) / 1000, .05) : 0;
      lastTime = time;
      elapsed += delta;
      densityFade = Math.min(1, densityFade + delta * 2.5);
      if (densityFade === 1 && retiring.length) retiring = [];
      const gust = Math.sin(elapsed * .49) * .48 + Math.sin(elapsed * .19 + 1) * .34;
      const breezeStrength = Math.max(0, (breeze.until - time) / 430);
      for (const snow of particles) {
        const layer = depthLayers[snow.depth];
        snow.x += (Math.sin(elapsed * .92 + snow.phase) * layer.sway - layer.drift * (1 + gust)) * delta;
        snow.y += layer.fall * snow.scale * delta;
        snow.angle += layer.spin * Math.sin(snow.phase + .6) * delta;
        if (breezeStrength > 0) {
          const dx = snow.x - breeze.x;
          const dy = snow.y - breeze.y;
          const squareDistance = dx * dx + dy * dy;
          if (squareDistance < breezeRadius * breezeRadius) {
            const swirl = (1 - Math.sqrt(squareDistance) / breezeRadius) * breezeStrength * breeze.direction * delta;
            snow.x -= dy * swirl;
            snow.y += dx * swirl;
            snow.angle += swirl * 2.8;
          }
        }
        if (snow.y > height + margin) {
          snow.y = -margin;
          snow.x = Math.random() * width;
        }
        if (snow.x < -margin) snow.x = width + margin;
        if (snow.x > width + margin) snow.x = -margin;
      }

      for (const snow of bursts) {
        snow.age += delta;
        snow.x += (snow.vx * Math.exp(-snow.age * 1.7) - 9 * gust + Math.sin(elapsed + snow.phase) * 8) * delta;
        snow.y += (25 + snow.vy * Math.exp(-snow.age) + snow.age * 10) * delta;
        snow.angle += (snow.phase < Math.PI ? 1 : -1) * delta;
      }
      bursts = bursts.filter(snow => snow.age < snow.life);
      draw();
      frame = window.requestAnimationFrame(animate);
    }

    function syncMotion() {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      lastTime = 0;
      if (!document.hidden) {
        draw();
        if (!motion.matches) frame = window.requestAnimationFrame(animate);
      }
    }

    function rebuild(fade: boolean) {
      if (!canvas) return;
      retiring = fade && !motion.matches ? particles : [];
      densityFade = retiring.length ? 0 : 1;
      const count = motion.matches || currentDensity === 'calm' ? 18
        : currentDensity === 'light' ? 65 : Math.round(Math.min(185, Math.max(130, width * height / 9500)));
      const petals = motion.matches || currentDensity === 'calm' ? 0 : currentDensity === 'light' || width < 650 ? 2 : 3;
      particles = Array.from({length: count}, (_, index) => {
        const depth = index >= count - petals ? 3 : currentDensity === 'calm' || index % 12 < 7 ? 0 : index % 12 < 11 ? 1 : 2;
        return particle(depth, Math.random() * width, Math.random() * height);
      });
      canvas.dataset.snowParticles = String(count);
    }

    function resize() {
      if (!canvas || !context) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const resolution = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * resolution);
      canvas.height = Math.round(height * resolution);
      context.setTransform(resolution, 0, 0, resolution, 0, 0);
      rebuild(false);
      bursts = [];
      syncMotion();
    }

    function updatePalette() {
      const night = root.dataset.mingyuePreset === 'ink-night';
      sprites = depthLayers.map((_, depth) => makeSprite(night, depth));
      blushSprite = makeSprite(night, 1, true);
      if (!document.hidden) draw();
    }

    function moveBreeze(event: PointerEvent) {
      if (motion.matches || document.hidden) return;
      breeze = {x: event.clientX, y: event.clientY, until: performance.now() + 430, direction: event.movementX < 0 ? -1 : 1};
    }

    function burst(event: Event) {
      if (motion.matches || document.hidden) return;
      const detail = (event as CustomEvent<Partial<SnowBurst>>).detail;
      if (!detail || typeof detail.x !== 'number' || typeof detail.y !== 'number'
        || !Number.isFinite(detail.x) || !Number.isFinite(detail.y)) return;
      const {x, y} = detail;
      const petals = Math.round(Math.min(14, Math.max(0, Number(detail.petals) || 0)));
      const flakes = Math.round(Math.min(24, Math.max(0, Number(detail.flakes) || 0)));
      breeze = {x: detail.x, y: detail.y, until: performance.now() + 430, direction: 1};
      const additions = Array.from({length: petals + flakes}, (_, index) => ({
        ...particle(index < petals ? 3 : 1, x + (Math.random() - .5) * 28, y + Math.random() * 12),
        blush: petals > 0 && index >= petals,
        vx: index < petals ? Math.random() * 155 - 188 : (Math.random() - .63) * 150,
        vy: Math.random() * 62 - 26,
        age: 0,
        life: 1.8 + Math.random() * 1.35,
      }));
      for (const snow of additions.slice(0, petals)) snow.scale *= 2.65;
      bursts = [...bursts.slice(-72), ...additions];
    }

    const observer = new MutationObserver(updatePalette);
    updatePalette();
    resize();
    setDensity.current = (value) => {
      if (currentDensity === value) return;
      currentDensity = value;
      rebuild(!document.hidden);
      if (!document.hidden) draw();
    };
    observer.observe(root, {attributes: true, attributeFilter: ['data-mingyue-preset']});
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', moveBreeze, {passive: true});
    window.addEventListener('mingyue:snow-burst', burst);
    document.addEventListener('visibilitychange', syncMotion);
    motion.addEventListener('change', resize);

    return () => {
      setDensity.current = null;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', moveBreeze);
      window.removeEventListener('mingyue:snow-burst', burst);
      document.removeEventListener('visibilitychange', syncMotion);
      motion.removeEventListener('change', resize);
    };
  }, [paused]);

  useEffect(() => setDensity.current?.(density), [density, paused]);

  return <canvas ref={canvasRef} className="mingyue-snowfall" aria-hidden="true" hidden={paused} />;
}
