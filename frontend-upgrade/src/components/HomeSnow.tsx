import { useEffect, useRef } from 'react';

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  driftAmp: number;
  driftFreq: number;
  phase: number;
  alpha: number;
}

function makeFlake(w: number, h: number, randomY: boolean): Flake {
  return {
    x: Math.random() * w,
    y: randomY ? Math.random() * h : -6 - Math.random() * 24,
    r: 0.9 + Math.random() * 1.8,
    vy: 14 + Math.random() * 22,
    driftAmp: 8 + Math.random() * 14,
    driftFreq: 0.35 + Math.random() * 0.55,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.1 + Math.random() * 0.24,
  };
}

/**
 * Calm, monochrome falling snow rendered strictly inside the Home canvas.
 * Compositor-friendly canvas loop; pauses when hidden and honours reduced motion.
 */
export function HomeSnow({ dimmed = false }: { dimmed?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const isReduced = () =>
      Boolean(
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
          document.documentElement.getAttribute('data-reduced-motion') === 'true',
      );

    if (isReduced()) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let flakes: Flake[] = [];
    let rafId = 0;
    let lastTs = 0;
    let elapsed = 0;
    let running = !document.hidden;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(24, Math.min(54, Math.round((width * height) / 22_000)));
      if (flakes.length === 0) {
        flakes = Array.from({ length: count }, () => makeFlake(width, height, true));
      } else if (flakes.length < count) {
        for (let i = flakes.length; i < count; i += 1) {
          flakes.push(makeFlake(width, height, true));
        }
      } else if (flakes.length > count) {
        flakes.length = count;
      }
    };

    const drawFrame = (ts: number) => {
      if (!running) return;
      if (isReduced()) {
        ctx.clearRect(0, 0, width, height);
        return;
      }
      if (lastTs && ts - lastTs < 40) {
        rafId = window.requestAnimationFrame(drawFrame);
        return;
      }
      const dt = lastTs ? Math.min(0.08, (ts - lastTs) / 1000) : 0.04;
      lastTs = ts;
      elapsed += dt;

      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      const rgb = isLight ? '96, 106, 122' : '240, 242, 246';

      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < flakes.length; i += 1) {
        const f = flakes[i];
        f.y += f.vy * dt;
        const drawX = f.x + Math.sin(elapsed * f.driftFreq + f.phase) * f.driftAmp;
        if (f.y > height + 8) {
          flakes[i] = makeFlake(width, height, false);
          continue;
        }
        ctx.beginPath();
        ctx.fillStyle = `rgba(${rgb}, ${f.alpha.toFixed(3)})`;
        ctx.arc(drawX, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      rafId = window.requestAnimationFrame(drawFrame);
    };

    const onVisibility = () => {
      if (document.hidden) {
        running = false;
        window.cancelAnimationFrame(rafId);
      } else if (!running) {
        running = true;
        lastTs = 0;
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);
    resize();
    document.addEventListener('visibilitychange', onVisibility);
    if (running) rafId = window.requestAnimationFrame(drawFrame);

    return () => {
      running = false;
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
      ro?.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="kova-home-snow"
      data-dimmed={dimmed ? 'true' : undefined}
      aria-hidden="true"
    />
  );
}
