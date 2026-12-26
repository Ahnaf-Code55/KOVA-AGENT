import { useEffect, useRef } from 'react';
import {
  clearDriftAt,
  createInitialDrift,
  DRIFT_COLS,
  findStackTarget,
  MAX_BALL_R,
  MAX_DRIFT_HEIGHT,
  MIN_BALL_R,
  stackDepthOf,
  type SnowBall,
} from './snowToyLogic.ts';
import './PromptSnowToy.css';

interface Puff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  r: number;
}

const CANVAS_H = 116;

/**
 * Interactive winter snowdrift along the top edge of the idle Home prompt bar.
 * Sweep cursor to clear snow, drag on the drift to roll snowballs, drag & stack to build a snowman.
 * Double-click anywhere on the drift to fluff fresh snow.
 */
export function PromptSnowToy() {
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

    let width = 600;
    let dpr = 1;
    let drift = createInitialDrift(DRIFT_COLS);
    let balls: SnowBall[] = [];
    let puffs: Puff[] = [];
    let nextId = 1;
    let rafId = 0;
    let lastTs = 0;
    let accumTimer = 0;
    let running = !document.hidden;

    // Pointer interaction state
    let pointerDown = false;
    let draggingBallId: number | null = null;
    let rollingBallId: number | null = null;
    let lastPointerX = 0;
    let dragOffsetX = 0;
    let dragOffsetY = 0;
    let pointerMoved = 0;

    const spawnPuff = (x: number, y: number, count: number) => {
      if (isReduced()) return;
      for (let i = 0; i < count; i += 1) {
        puffs.push({
          x,
          y,
          vx: (Math.random() - 0.5) * 62,
          vy: -18 - Math.random() * 44,
          life: 0,
          maxLife: 0.45 + Math.random() * 0.35,
          r: 1.2 + Math.random() * 1.8,
        });
      }
      if (puffs.length > 90) puffs.splice(0, puffs.length - 90);
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(120, Math.round(rect.width));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(CANVAS_H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const b of balls) {
        b.x = Math.max(b.r + 8, Math.min(width - b.r - 8, b.x));
      }
    };

    const localPos = (e: PointerEvent | MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const hitBall = (x: number, y: number): SnowBall | null => {
      for (let i = balls.length - 1; i >= 0; i -= 1) {
        const b = balls[i];
        const dx = x - b.x;
        const dy = y - b.y;
        if (dx * dx + dy * dy <= (b.r + 6) * (b.r + 6)) return b;
      }
      return null;
    };

    const driftHeightAt = (x: number): number => {
      const norm = Math.max(0, Math.min(1, x / Math.max(1, width)));
      const idx = Math.round(norm * (drift.length - 1));
      return drift[idx] ?? 0;
    };

    const detachSubtree = (id: number) => {
      const ball = balls.find(b => b.id === id);
      if (ball) ball.parentId = null;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const { x, y } = localPos(e);
      const hit = hitBall(x, y);
      if (hit) {
        // Only allow grabbing unstacked or top ball so stacks break cleanly from top
        const hasChild = balls.some(b => b.parentId === hit.id);
        if (!hasChild) {
          pointerDown = true;
          draggingBallId = hit.id;
          detachSubtree(hit.id);
          dragOffsetX = hit.x - x;
          dragOffsetY = hit.y - y;
          lastPointerX = x;
          pointerMoved = 0;
          canvas.setPointerCapture?.(e.pointerId);
          e.preventDefault();
          return;
        }
      }

      const h = driftHeightAt(x);
      if (y >= CANVAS_H - Math.max(26, h + 18) && y <= CANVAS_H) {
        pointerDown = true;
        rollingBallId = null;
        lastPointerX = x;
        pointerMoved = 0;
        canvas.setPointerCapture?.(e.pointerId);
        e.preventDefault();
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const { x, y } = localPos(e);
      const normX = Math.max(0, Math.min(1, x / Math.max(1, width)));

      if (!pointerDown) {
        // Gentle brush clearing when sweeping pointer through piled snow
        const h = driftHeightAt(x);
        if (y >= CANVAS_H - Math.max(12, h + 10) && y <= CANVAS_H && h > 1.5) {
          const cleared = clearDriftAt(drift, normX, 0.04, 1.4);
          if (cleared > 0.6) spawnPuff(x, CANVAS_H - h * 0.65, 2);
        }
        canvas.style.cursor = hitBall(x, y)
          ? 'grab'
          : y >= CANVAS_H - Math.max(22, h + 14) && h > 2
            ? 'crosshair'
            : 'default';
        return;
      }

      const dx = x - lastPointerX;
      pointerMoved += Math.abs(dx);
      lastPointerX = x;

      if (draggingBallId !== null) {
        const ball = balls.find(b => b.id === draggingBallId);
        if (ball) {
          ball.x = Math.max(ball.r * 1.65 + 4, Math.min(width - ball.r * 1.65 - 4, x + dragOffsetX));
          ball.y = Math.max(ball.r + 4, Math.min(CANVAS_H - ball.r, y + dragOffsetY));
          ball.vy = 0;
          canvas.style.cursor = 'grabbing';
        }
        return;
      }

      // Click-hold-drag along the drift to roll up a new snowball
      if (rollingBallId === null && pointerMoved > 6 && balls.length < 9) {
        const newBall: SnowBall = {
          id: nextId++,
          x: Math.max(MIN_BALL_R + 4, Math.min(width - MIN_BALL_R - 4, x)),
          y: CANVAS_H - MIN_BALL_R,
          r: MIN_BALL_R,
          vy: 0,
          parentId: null,
        };
        balls.push(newBall);
        rollingBallId = newBall.id;
        spawnPuff(x, CANVAS_H - 6, 4);
      }

      if (rollingBallId !== null) {
        const ball = balls.find(b => b.id === rollingBallId);
        if (ball) {
          ball.x = Math.max(ball.r + 4, Math.min(width - ball.r - 4, x));
          const scooped = clearDriftAt(drift, normX, 0.05, Math.min(2.4, Math.abs(dx) * 0.22 + 0.35));
          const grow = Math.abs(dx) * 0.095 + scooped * 0.14;
          ball.r = Math.min(MAX_BALL_R, ball.r + grow);
          ball.y = CANVAS_H - ball.r + 1;
          if (Math.abs(dx) > 2) spawnPuff(ball.x, CANVAS_H - 4, 1);
          canvas.style.cursor = 'grabbing';
        }
      }
    };

    const releasePointer = (e: PointerEvent) => {
      if (!pointerDown) return;
      pointerDown = false;
      canvas.releasePointerCapture?.(e.pointerId);
      canvas.style.cursor = 'default';

      if (draggingBallId !== null) {
        const dragged = balls.find(b => b.id === draggingBallId);
        if (dragged) {
          const target = findStackTarget(dragged, balls, CANVAS_H, width);
          if (target) {
            dragged.parentId = target.id;
            dragged.x = target.x;
            dragged.y = target.y - target.r - dragged.r * 0.72;
            dragged.vy = 0;
            spawnPuff(dragged.x, dragged.y + dragged.r * 0.6, 8);
          }
        }
      }
      draggingBallId = null;
      rollingBallId = null;
    };

    const onDoubleClick = (e: MouseEvent) => {
      const { x, y } = localPos(e);
      if (y < CANVAS_H - 36) return;
      drift = createInitialDrift(DRIFT_COLS);
      balls = [];
      spawnPuff(x, CANVAS_H - 12, 12);
    };

    const stepPhysics = (dt: number) => {
      accumTimer += dt;
      // Gently accumulate more snowdrift over time while idle on Home
      if (accumTimer >= 0.45 && !isReduced()) {
        accumTimer = 0;
        const i = Math.floor(Math.random() * drift.length);
        const t = i / Math.max(1, drift.length - 1);
        const edge = Math.sin(t * Math.PI);
        if (drift[i] < MAX_DRIFT_HEIGHT * Math.max(0.25, edge)) {
          drift[i] = Math.min(MAX_DRIFT_HEIGHT, drift[i] + 0.55);
          if (i > 0) drift[i - 1] = Math.min(MAX_DRIFT_HEIGHT, drift[i - 1] + 0.25);
          if (i + 1 < drift.length) drift[i + 1] = Math.min(MAX_DRIFT_HEIGHT, drift[i + 1] + 0.25);
        }
      }

      // Gravity for free balls
      for (const b of balls) {
        if (b.id === draggingBallId || b.id === rollingBallId || b.parentId !== null) continue;
        const groundY = CANVAS_H - b.r + 1;
        if (b.y < groundY || b.vy !== 0) {
          b.vy += 420 * dt;
          b.y += b.vy * dt;
          if (b.y >= groundY) {
            b.y = groundY;
            if (Math.abs(b.vy) > 60) {
              b.vy = -b.vy * 0.28;
            } else {
              b.vy = 0;
            }
          }
        }
      }

      // Keep stacked balls cleanly seated on their parents
      for (let pass = 0; pass < 3; pass += 1) {
        for (const b of balls) {
          if (b.parentId === null || b.id === draggingBallId) continue;
          const parent = balls.find(p => p.id === b.parentId);
          if (!parent) {
            b.parentId = null;
            continue;
          }
          b.x = parent.x;
          b.y = parent.y - parent.r - b.r * 0.72;
        }
      }

      // Update puff particles
      for (let i = puffs.length - 1; i >= 0; i -= 1) {
        const p = puffs[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          puffs.splice(i, 1);
          continue;
        }
        p.vy += 120 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
    };

    const drawSnowmanDecor = (
      b: SnowBall,
      depth: number,
      maxDepthInStack: number,
      isLight: boolean,
    ) => {
      const isHead = depth === maxDepthInStack && maxDepthInStack >= 2;
      const isTorso = maxDepthInStack >= 3 && depth === maxDepthInStack - 1;

      if (isTorso) {
        // Cozy knitted scarf around top of torso
        ctx.strokeStyle = isLight ? '#b44c3c' : '#d66853';
        ctx.lineWidth = Math.max(3, b.r * 0.24);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(b.x - b.r * 0.62, b.y - b.r * 0.74);
        ctx.quadraticCurveTo(b.x, b.y - b.r * 0.56, b.x + b.r * 0.62, b.y - b.r * 0.74);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(b.x + b.r * 0.3, b.y - b.r * 0.66);
        ctx.lineTo(b.x + b.r * 0.42, b.y - b.r * 0.08);
        ctx.stroke();

        // Twig arms
        ctx.strokeStyle = isLight ? '#5c4636' : '#8a6d56';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(b.x - b.r * 0.85, b.y - b.r * 0.1);
        ctx.lineTo(b.x - b.r * 1.65, b.y - b.r * 0.55);
        ctx.moveTo(b.x + b.r * 0.85, b.y - b.r * 0.1);
        ctx.lineTo(b.x + b.r * 1.65, b.y - b.r * 0.55);
        ctx.stroke();

        // Coal buttons
        ctx.fillStyle = isLight ? '#2c313c' : '#1b1d24';
        for (const offset of [-0.15, 0.28]) {
          ctx.beginPath();
          ctx.arc(b.x, b.y + b.r * offset, Math.max(1.4, b.r * 0.1), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (isHead) {
        // Coal eyes
        ctx.fillStyle = isLight ? '#23262e' : '#181a20';
        const eyeY = b.y - b.r * 0.18;
        const eyeX = b.r * 0.3;
        const eyeR = Math.max(1.2, b.r * 0.1);
        ctx.beginPath();
        ctx.arc(b.x - eyeX, eyeY, eyeR, 0, Math.PI * 2);
        ctx.arc(b.x + eyeX, eyeY, eyeR, 0, Math.PI * 2);
        ctx.fill();

        // Carrot nose
        ctx.fillStyle = '#e07a3b';
        ctx.beginPath();
        ctx.moveTo(b.x, b.y - b.r * 0.02);
        ctx.lineTo(b.x + b.r * 0.62, b.y + b.r * 0.06);
        ctx.lineTo(b.x, b.y + b.r * 0.16);
        ctx.closePath();
        ctx.fill();

        // Minimal top hat when 3+ stacked
        if (maxDepthInStack >= 3) {
          ctx.fillStyle = isLight ? '#1f232a' : '#121318';
          const brimW = b.r * 1.48;
          const brimY = b.y - b.r * 0.86;
          ctx.fillRect(b.x - brimW / 2, brimY, brimW, 3);
          const crownW = b.r * 0.92;
          const crownH = Math.max(7, b.r * 0.72);
          ctx.fillRect(b.x - crownW / 2, brimY - crownH, crownW, crownH);
          ctx.fillStyle = isLight ? '#b44c3c' : '#d66853';
          ctx.fillRect(b.x - crownW / 2, brimY - 2.5, crownW, 2.2);
        }
      }
    };

    const drawFrame = (ts: number) => {
      if (!running) return;
      const minGap = pointerDown ? 16 : 42;
      if (lastTs && ts - lastTs < minGap) {
        rafId = window.requestAnimationFrame(drawFrame);
        return;
      }
      const dt = lastTs ? Math.min(0.08, (ts - lastTs) / 1000) : 0.04;
      lastTs = ts;
      stepPhysics(dt);

      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      const snowFill = isLight ? '#f4f6fa' : '#eaedf3';
      const snowEdge = isLight ? 'rgba(92, 104, 124, 0.35)' : 'rgba(255, 255, 255, 0.25)';

      ctx.clearRect(0, 0, width, CANVAS_H);

      // Draw smooth accumulated snowdrift along prompt top edge
      ctx.beginPath();
      ctx.moveTo(0, CANVAS_H);
      for (let i = 0; i < drift.length; i += 1) {
        const px = (i / Math.max(1, drift.length - 1)) * width;
        const py = CANVAS_H - drift[i];
        if (i === 0) ctx.lineTo(px, py);
        else {
          const prevX = ((i - 1) / Math.max(1, drift.length - 1)) * width;
          const prevY = CANVAS_H - drift[i - 1];
          const midX = (prevX + px) / 2;
          const midY = (prevY + py) / 2;
          ctx.quadraticCurveTo(prevX, prevY, midX, midY);
        }
      }
      ctx.lineTo(width, CANVAS_H - drift[drift.length - 1]);
      ctx.lineTo(width, CANVAS_H);
      ctx.closePath();
      ctx.fillStyle = snowFill;
      ctx.fill();
      ctx.strokeStyle = snowEdge;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Compute stack depth per ball so head & torso know their role
      const sorted = [...balls].sort((a, b) => stackDepthOf(a, balls) - stackDepthOf(b, balls));
      const rootMaxDepth = new Map<number, number>();
      for (const b of sorted) {
        let root = b;
        const seen = new Set<number>([b.id]);
        while (root.parentId !== null && !seen.has(root.parentId)) {
          seen.add(root.parentId);
          const p = balls.find(x => x.id === root.parentId);
          if (!p) break;
          root = p;
        }
        const d = stackDepthOf(b, balls);
        if (d > (rootMaxDepth.get(root.id) ?? 0)) rootMaxDepth.set(root.id, d);
      }

      for (const b of sorted) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fillStyle = snowFill;
        ctx.fill();
        ctx.strokeStyle = snowEdge;
        ctx.lineWidth = 1;
        ctx.stroke();

        let root = b;
        const seen = new Set<number>([b.id]);
        while (root.parentId !== null && !seen.has(root.parentId)) {
          seen.add(root.parentId);
          const p = balls.find(x => x.id === root.parentId);
          if (!p) break;
          root = p;
        }
        drawSnowmanDecor(b, stackDepthOf(b, balls), rootMaxDepth.get(root.id) ?? 1, isLight);
      }

      // Draw crisp snow puffs
      for (const p of puffs) {
        const a = Math.max(0, 1 - p.life / p.maxLife) * 0.7;
        ctx.beginPath();
        ctx.fillStyle = isLight ? `rgba(120, 134, 156, ${a.toFixed(2)})` : `rgba(240, 244, 250, ${a.toFixed(2)})`;
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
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

    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', releasePointer);
    window.addEventListener('pointercancel', releasePointer);
    canvas.addEventListener('dblclick', onDoubleClick);
    document.addEventListener('visibilitychange', onVisibility);
    if (running) rafId = window.requestAnimationFrame(drawFrame);

    return () => {
      running = false;
      window.cancelAnimationFrame(rafId);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', releasePointer);
      window.removeEventListener('pointercancel', releasePointer);
      canvas.removeEventListener('dblclick', onDoubleClick);
      document.removeEventListener('visibilitychange', onVisibility);
      ro?.disconnect();
    };
  }, []);

  return (
    <div className="kova-snow-toy-anchor" aria-hidden="true">
      <canvas
        ref={canvasRef}
        className="kova-snow-toy-canvas"
        height={CANVAS_H}
        title="Sweep to clear snow, drag to roll snowballs, stack them into a snowman"
      />
    </div>
  );
}
