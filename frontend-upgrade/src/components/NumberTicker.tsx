import { useEffect, useRef, type ComponentPropsWithoutRef } from 'react';
import { useInView, useMotionValue, useReducedMotion, useSpring } from 'motion/react';

export interface NumberTickerProps extends ComponentPropsWithoutRef<'span'> {
  value: number;
  startValue?: number;
  delay?: number;
  decimalPlaces?: number;
}

function formatNumber(value: number, decimalPlaces: number) {
  return Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimalPlaces,
    maximumFractionDigits: decimalPlaces,
  }).format(Number(value.toFixed(decimalPlaces)));
}

/**
 * Adapted from Magic UI `number-ticker` (`@magicuidesign/mcp`).
 * Crisp tabular-nums counter that respects reduced-motion preferences.
 */
export function NumberTicker({
  value,
  startValue = 0,
  delay = 0,
  decimalPlaces = 0,
  style,
  ...props
}: NumberTickerProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const prefersReduced = useReducedMotion();
  const appReduced = typeof document !== 'undefined' && document.documentElement.getAttribute('data-reduced-motion') === 'true';
  const reduce = Boolean(prefersReduced || appReduced);
  const motionValue = useMotionValue(reduce ? value : startValue);
  const springValue = useSpring(motionValue, { damping: 42, stiffness: 220 });
  const isInView = useInView(ref, { once: true, margin: '0px' });

  useEffect(() => {
    if (reduce) {
      if (ref.current) ref.current.textContent = formatNumber(value, decimalPlaces);
      return;
    }
    if (!isInView) return;
    const timer = window.setTimeout(() => motionValue.set(value), delay * 1000);
    return () => window.clearTimeout(timer);
  }, [reduce, motionValue, isInView, delay, value, decimalPlaces]);

  useEffect(() => {
    if (reduce) return;
    return springValue.on('change', latest => {
      if (ref.current) ref.current.textContent = formatNumber(latest, decimalPlaces);
    });
  }, [reduce, springValue, decimalPlaces]);

  return (
    <span
      ref={ref}
      style={{ fontVariantNumeric: 'tabular-nums', display: 'inline-block', ...style }}
      {...props}
    >
      {formatNumber(reduce ? value : startValue, decimalPlaces)}
    </span>
  );
}
