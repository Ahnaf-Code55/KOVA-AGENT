import { useEffect, useState } from 'react';
import kovaLogo from '../assets/kova-logo.png';
import './SplashFeather.css';

const HOLD_MS = 1050;
const EXIT_MS = 320;
const REDUCED_MS = 160;

export function SplashFeather({ onDone }: { onDone?: () => void }) {
  const [exiting, setExiting] = useState(false);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.getAttribute('data-reduced-motion') === 'true');

    const hold = prefersReduced ? REDUCED_MS : HOLD_MS;
    const exit = prefersReduced ? 120 : EXIT_MS;

    const t1 = window.setTimeout(() => setExiting(true), hold);
    const t2 = window.setTimeout(() => {
      setGone(true);
      onDone?.();
    }, hold + exit);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [onDone]);

  if (gone) return null;

  return (
    <div
      className="kova-splash"
      data-exiting={exiting ? 'true' : undefined}
      role="status"
      aria-label="Loading KOVA WORK"
    >
      <div className="kova-splash-inner">
        <div className="kova-feather-stage" aria-hidden="true">
          <svg
            className="kova-feather-svg"
            viewBox="0 0 64 64"
            width="56"
            height="56"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {/* Main feather contour */}
            <path
              className="kova-feather-path kova-feather-outline"
              d="M49 11C39 11 26 18 19 31C15.5 37.5 14 43.5 14 47C17.5 47 23.5 45.5 30 42C43 35 50 22 49 11Z"
            />
            {/* Central quill spine */}
            <path
              className="kova-feather-path kova-feather-spine"
              d="M11 53L46 15"
            />
            {/* Subtle vane notches */}
            <path
              className="kova-feather-path kova-feather-barb-1"
              d="M27 33L24 25"
            />
            <path
              className="kova-feather-path kova-feather-barb-2"
              d="M35 26L33 19"
            />
            <path
              className="kova-feather-path kova-feather-barb-3"
              d="M31 35L39 34"
            />
          </svg>
        </div>

        <div className="kova-splash-brand">
          <img src={kovaLogo} alt="" width={20} height={20} className="kova-splash-logo" />
          <span>KOVA WORK</span>
        </div>

        <div className="kova-splash-track" aria-hidden="true">
          <span className="kova-splash-fill" />
        </div>
      </div>
    </div>
  );
}
