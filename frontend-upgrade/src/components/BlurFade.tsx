import { useRef, type ReactNode } from 'react';
import { motion, useInView, useReducedMotion } from 'motion/react';

export interface BlurFadeProps {
  children: ReactNode;
  className?: string;
  duration?: number;
  delay?: number;
  offset?: number;
  direction?: 'up' | 'down' | 'left' | 'right';
  inView?: boolean;
  blur?: string;
}

/**
 * Adapted from Magic UI `blur-fade` (`@magicuidesign/mcp`).
 * Ultra-minimal entrance reveal tuned for flat matte Bento developer tools.
 */
export function BlurFade({
  children,
  className,
  duration = 0.22,
  delay = 0,
  offset = 5,
  direction = 'up',
  inView = false,
  blur = '2px',
}: BlurFadeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const prefersReduced = useReducedMotion();
  const appReduced = typeof document !== 'undefined' && document.documentElement.getAttribute('data-reduced-motion') === 'true';
  const reduce = Boolean(prefersReduced || appReduced);
  const inViewResult = useInView(ref, { once: true, margin: '-20px' });
  const visible = !inView || inViewResult;

  if (reduce) {
    return <div ref={ref} className={className}>{children}</div>;
  }

  const axis = direction === 'left' || direction === 'right' ? 'x' : 'y';
  const delta = direction === 'right' || direction === 'down' ? -offset : offset;

  return (
    <motion.div
      ref={ref}
      className={className}
      initial={{ opacity: 0, [axis]: delta, filter: `blur(${blur})` }}
      animate={visible ? { opacity: 1, [axis]: 0, filter: 'blur(0px)' } : undefined}
      transition={{ duration, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}
