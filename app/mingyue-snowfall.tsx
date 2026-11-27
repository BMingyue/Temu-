'use client';

import { useEffect, useRef } from 'react';

const depthLayers = [
  { size: 4.4, drift: 8, fall: 13, sway: 5, opacity: 0.68 },
  { size: 7.8, drift: 14, fall: 22, sway: 8, opacity: 0.72 },
  { size: 14, drift: 21, fall: 32, sway: 11, opacity: 0.53 },
];

const fallingMargin = 16;

function makeSnowSprite(night: boolean, near: boolean) {
  const sprite = document.createElement('canvas');
  const context = sprite.getContext('2d')!;
  sprite.width = sprite.height = 48;
  const glow = context.createRadialGradient(24, 24, 0, 24, 24, 24);
  glow.addColorStop(0, night ? 'rgba(245,251,255,.97)' : 'rgba(255,255,251,.99)');
  glow.addColorStop(near ? 0.23 : 0.27, night ? 'rgba(224,242,255,.8)' : 'rgba(253,255,254,.92)');
  glow.addColorStop(near ? 0.51 : 0.48, night ? 'rgba(185,220,248,.23)' : 'rgba(112,150,162,.36)');
  glow.addColorStop(1, 'rgba(150,180,201,0)');
  context.fillStyle = glow;
  context.fillRect(0, 0, 48, 48);
  return sprite;
}

export default function MingyueSnowfall({ paused }: { paused: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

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
    let particles: ReturnType<typeof createParticles> = [];

    function createParticles() {
      const count = motion.matches ? 8 : Math.round(Math.min(70, Math.max(45, width * height / 24_000)));
      return Array.from({ length: count }, (_, index) => {
        const depth = index % 9 < 5 ? 0 : index % 9 < 8 ? 1 : 2;
        return {
          depth,
          x: Math.random() * width,
          y: Math.random() * height,
          phase: Math.random() * Math.PI * 2,
          scale: 0.7 + Math.random() * 0.6,
        };
      });
    }

    function draw() {
      if (!context) return;
      context.clearRect(0, 0, width, height);
      for (const snow of particles) {
        const layer = depthLayers[snow.depth];
        const size = layer.size * snow.scale;
        context.globalAlpha = layer.opacity * (motion.matches ? 0.62 : 1);
        if (snow.depth === 2) {
          context.save();
          context.translate(snow.x, snow.y);
          context.rotate(snow.phase + elapsed * 0.42);
          context.drawImage(sprites[snow.depth], -size / 2, -size * 0.34, size, size * 0.68);
          context.restore();
        } else {
          context.drawImage(sprites[snow.depth], snow.x - size / 2, snow.y - size / 2, size, size);
        }
      }
    }

    function animate(time: number) {
      frame = undefined;
      if (document.hidden || motion.matches) return;
      const delta = lastTime ? Math.min((time - lastTime) / 1000, 0.05) : 0;
      lastTime = time;
      elapsed += delta;
      for (const snow of particles) {
        const layer = depthLayers[snow.depth];
        snow.x += (Math.sin(elapsed * 1.2 + snow.phase) * layer.sway - layer.drift) * delta;
        snow.y += layer.fall * snow.scale * delta;
        if (snow.y > height + fallingMargin) {
          snow.y = -fallingMargin;
          snow.x = Math.random() * width;
        }
        if (snow.x < -fallingMargin) snow.x = width + fallingMargin;
      }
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

    function resize() {
      if (!canvas || !context) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const resolution = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * resolution);
      canvas.height = Math.round(height * resolution);
      context.setTransform(resolution, 0, 0, resolution, 0, 0);
      particles = createParticles();
      syncMotion();
    }

    function updatePalette() {
      const night = root.dataset.mingyuePreset === 'ink-night';
      sprites = depthLayers.map((_, depth) => makeSnowSprite(night, depth === 2));
      if (!document.hidden) draw();
    }

    const observer = new MutationObserver(updatePalette);
    updatePalette();
    resize();
    observer.observe(root, { attributes: true, attributeFilter: ['data-mingyue-preset'] });
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', syncMotion);
    motion.addEventListener('change', resize);

    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', syncMotion);
      motion.removeEventListener('change', resize);
    };
  }, [paused]);

  return <canvas ref={canvasRef} className="mingyue-snowfall" aria-hidden="true" hidden={paused} />;
}
