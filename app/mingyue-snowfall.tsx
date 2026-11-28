'use client';

import {useEffect, useRef} from 'react';

const depthLayers = [
  {size: 4.5, drift: 8, fall: 15, sway: 5, opacity: .73, spin: 0},
  {size: 8, drift: 14, fall: 24, sway: 8, opacity: .79, spin: 0},
  {size: 16, drift: 21, fall: 34, sway: 11, opacity: .67, spin: .34},
  {size: 13.5, drift: 12, fall: 19, sway: 18, opacity: .82, spin: .42},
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
  variant: number;
  tumble: number;
  tumbleSpeed: number;
};
type BurstParticle = Particle & {vx: number; vy: number; age: number; life: number; blush: boolean};
type SnowBurst = {x: number; y: number; petals: number; flakes: number};
export type SnowDensity = 'light' | 'medium' | 'calm';

function makePetalSprite(night: boolean, variant: number) {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 96;
  const context = sprite.getContext('2d');
  if (!context) return sprite;

  const whiteTip = night ? '#fff9e2' : '#fffdf7';
  const warmCream = night ? '#f4e4ae' : '#efe0a8';
  const goldenHeart = night ? '#e3c679' : '#cbb26e';
  const rimStroke = night ? 'rgba(255,251,238,.38)' : 'rgba(164,154,132,.26)';
  const veinStroke = night ? 'rgba(227,198,121,.34)' : 'rgba(196,174,120,.30)';

  if (variant === 2) {
    // Delicate intact miniature 5-petal white plum blossom with pale-gold stamen heart
    context.save();
    context.translate(48, 48);
    for (let i = 0; i < 5; i++) {
      context.save();
      context.rotate((i * turn) / 5 - Math.PI / 2);
      const grad = context.createRadialGradient(0, -14, 2, 0, -20, 22);
      grad.addColorStop(0, whiteTip);
      grad.addColorStop(.68, whiteTip);
      grad.addColorStop(1, warmCream);
      context.globalAlpha = night ? .86 : .9;
      context.fillStyle = grad;
      context.beginPath();
      context.moveTo(0, -5);
      context.bezierCurveTo(-13, -10, -16, -28, -5, -34);
      context.bezierCurveTo(-1.5, -36, 1.5, -36, 5, -34);
      context.bezierCurveTo(16, -28, 13, -10, 0, -5);
      context.closePath();
      context.fill();
      context.strokeStyle = rimStroke;
      context.lineWidth = 1;
      context.stroke();
      context.restore();
    }
    // Delicate pale-gold center stamens
    const core = context.createRadialGradient(0, 0, 0, 0, 0, 10);
    core.addColorStop(0, goldenHeart);
    core.addColorStop(.65, warmCream);
    core.addColorStop(1, 'rgba(255,253,247,0)');
    context.globalAlpha = .9;
    context.fillStyle = core;
    context.beginPath();
    context.arc(0, 0, 10, 0, turn);
    context.fill();
    context.fillStyle = goldenHeart;
    for (let i = 0; i < 7; i++) {
      const a = (i * turn) / 7 + .3;
      context.beginPath();
      context.arc(Math.cos(a) * 6.5, Math.sin(a) * 6.5, 1.5, 0, turn);
      context.fill();
    }
    context.restore();
    return sprite;
  }

  if (variant === 1) {
    // Graceful curled side-profile single plum petal catching the winter breeze
    const grad = context.createLinearGradient(22, 74, 70, 20);
    grad.addColorStop(0, goldenHeart);
    grad.addColorStop(.26, warmCream);
    grad.addColorStop(.62, whiteTip);
    grad.addColorStop(1, whiteTip);
    context.globalAlpha = night ? .86 : .9;
    context.fillStyle = grad;
    context.beginPath();
    context.moveTo(22, 74);
    context.bezierCurveTo(28, 52, 42, 28, 66, 18);
    context.bezierCurveTo(75, 15, 79, 24, 74, 34);
    context.bezierCurveTo(64, 54, 46, 68, 22, 74);
    context.closePath();
    context.fill();
    context.strokeStyle = rimStroke;
    context.lineWidth = 1.1;
    context.stroke();
    context.strokeStyle = veinStroke;
    context.lineWidth = .9;
    context.beginPath();
    context.moveTo(25, 71);
    context.quadraticCurveTo(47, 51, 69, 24);
    context.stroke();
    return sprite;
  }

  // Variant 0: Classic Song-dynasty rounded obovate single plum petal (pure porcelain white + subtle ivory-gold base)
  const grad = context.createRadialGradient(48, 74, 4, 48, 46, 44);
  grad.addColorStop(0, goldenHeart);
  grad.addColorStop(.24, warmCream);
  grad.addColorStop(.52, whiteTip);
  grad.addColorStop(1, whiteTip);
  context.globalAlpha = night ? .88 : .92;
  context.fillStyle = grad;
  context.beginPath();
  context.moveTo(48, 82);
  context.bezierCurveTo(34, 72, 20, 52, 22, 34);
  context.bezierCurveTo(23, 21, 35, 14, 45, 16);
  context.bezierCurveTo(47, 16.5, 49, 16.5, 51, 16);
  context.bezierCurveTo(61, 14, 73, 21, 74, 34);
  context.bezierCurveTo(76, 52, 62, 72, 48, 82);
  context.closePath();
  context.fill();
  context.strokeStyle = rimStroke;
  context.lineWidth = 1.1;
  context.stroke();
  // Whisper-fine translucent petal veins fanning from base
  context.strokeStyle = veinStroke;
  context.lineWidth = .85;
  context.beginPath();
  context.moveTo(48, 78);
  context.quadraticCurveTo(47, 52, 48, 28);
  context.moveTo(48, 75);
  context.quadraticCurveTo(37, 54, 33, 33);
  context.moveTo(48, 75);
  context.quadraticCurveTo(59, 54, 63, 33);
  context.stroke();
  return sprite;
}

function makeSprite(night: boolean, depth: number, blush = false) {
  if (depth === 3) return makePetalSprite(night, 0);
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 48;
  const context = sprite.getContext('2d');
  if (!context) return sprite;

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
  const variant = depth === 3 ? (Math.random() < .18 ? 2 : Math.random() < .5 ? 1 : 0) : 0;
  return {
    depth,
    x,
    y,
    phase: Math.random() * turn,
    scale: depth === 3 ? .78 + Math.random() * .42 : .72 + Math.random() * .6,
    angle: Math.random() * turn,
    variant,
    tumble: Math.random() * turn,
    tumbleSpeed: 1.3 + Math.random() * 1.5,
  };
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
    let petalSprites: HTMLCanvasElement[] = [];
    let blushSprite: HTMLCanvasElement;
    let particles: Particle[] = [];
    let retiring: Particle[] = [];
    let densityFade = 1;
    let currentDensity: SnowDensity = 'medium';
    let bursts: BurstParticle[] = [];
    let breeze = {x: 0, y: 0, until: 0, direction: 1};

    function drawParticle(context: CanvasRenderingContext2D, snow: Particle, opacity = 1, sprite?: HTMLCanvasElement) {
      const layer = depthLayers[snow.depth];
      const img = sprite ?? (snow.depth === 3 ? petalSprites[snow.variant] ?? sprites[3] : sprites[snow.depth]);
      const size = layer.size * snow.scale;
      context.globalAlpha = Math.min(1, layer.opacity * opacity);
      if (snow.depth === 3) {
        const flutter = snow.variant === 2 ? .72 + .28 * Math.abs(Math.cos(snow.tumble * .7)) : .34 + .66 * Math.abs(Math.cos(snow.tumble));
        context.save();
        context.translate(snow.x, snow.y);
        context.rotate(snow.angle);
        context.scale(1, flutter);
        context.drawImage(img, -size / 2, -size / 2, size, size);
        context.restore();
      } else if (layer.spin) {
        context.save();
        context.translate(snow.x, snow.y);
        context.rotate(snow.angle);
        context.drawImage(img, -size / 2, -size / 2, size, size);
        context.restore();
      } else {
        context.drawImage(img, snow.x - size / 2, snow.y - size / 2, size, size);
      }
    }

    function draw() {
      if (!context) return;
      context.clearRect(0, 0, width, height);
      for (const snow of retiring) drawParticle(context, snow, 1 - densityFade);
      for (const snow of particles) drawParticle(context, snow, motion.matches ? .72 : densityFade);
      for (const snow of bursts) {
        const fadeIn = Math.min(1, snow.age * 4.5);
        const fadeOut = Math.min(1, (snow.life - snow.age) * 1.1);
        const visibility = fadeIn * fadeOut;
        drawParticle(context, snow, visibility * (snow.depth === 3 ? 1.05 : .78), snow.blush ? blushSprite : undefined);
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
        if (snow.depth === 3) snow.tumble += snow.tumbleSpeed * delta;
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
        if (snow.depth === 3) {
          // Graceful S-wave fluttering descent like real plum petals drifting off a branch
          const sway = Math.sin(elapsed * 2.1 + snow.phase) * 24;
          snow.x += (snow.vx * Math.exp(-snow.age * 1.15) - 14 * (1 + gust * .6) + sway) * delta;
          snow.y += (17 + snow.vy * Math.exp(-snow.age * 1.4) + Math.cos(elapsed * 1.8 + snow.phase) * 5 + snow.age * 4.5) * delta;
          snow.angle += Math.sin(elapsed * 1.6 + snow.phase) * 1.15 * delta;
          snow.tumble += snow.tumbleSpeed * delta;
        } else {
          snow.x += (snow.vx * Math.exp(-snow.age * 1.8) - 10 * gust + Math.sin(elapsed + snow.phase) * 8) * delta;
          snow.y += (22 + snow.vy * Math.exp(-snow.age) + snow.age * 9) * delta;
          snow.angle += (snow.phase < Math.PI ? 1 : -1) * delta;
        }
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
      petalSprites = [0, 1, 2].map(variant => makePetalSprite(night, variant));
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
      const additions = Array.from({length: petals + flakes}, (_, index) => {
        const isPetal = index < petals;
        const spreadX = isPetal ? (Math.random() - .52) * 116 : (Math.random() - .5) * 90;
        const spreadY = isPetal ? (Math.random() - .45) * 44 : (Math.random() - .5) * 32;
        const base = particle(isPetal ? 3 : 0, x + spreadX, y + spreadY);
        if (isPetal) {
          // Spread out 1-2 intact 5-petal mini-blossoms alongside graceful single petals
          base.variant = index === 1 || index === 7 ? 2 : index % 2;
          base.scale = base.variant === 2 ? 1.18 + Math.random() * .26 : .92 + Math.random() * .34;
        } else {
          base.scale = .75 + Math.random() * .55;
        }
        return {
          ...base,
          blush: petals > 0 && !isPetal,
          vx: isPetal ? -(16 + Math.random() * 68) : (Math.random() - .62) * 110,
          vy: isPetal ? Math.random() * 24 - 14 : Math.random() * 48 - 18,
          age: 0,
          life: isPetal ? 3.2 + Math.random() * 1.9 : 1.7 + Math.random() * 1.2,
        };
      });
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
