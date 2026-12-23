import type { CSSProperties } from 'react';

export type WorkIconName =
  | 'home'
  | 'layers'
  | 'sparkle'
  | 'check-square'
  | 'calendar'
  | 'search'
  | 'bell'
  | 'code'
  | 'cube'
  | 'leaf'
  | 'gear'
  | 'user'
  | 'users'
  | 'chevron-down'
  | 'ellipsis'
  | 'board'
  | 'list'
  | 'plus'
  | 'check-circle'
  | 'check'
  | 'message'
  | 'activity'
  | 'database'
  | 'paperclip'
  | 'send'
  | 'play'
  | 'external'
  | 'shield'
  | 'laptop'
  | 'wallet'
  | 'pencil'
  | 'file-text'
  | 'flask'
  | 'thumb'
  | 'close'
  | 'branch'
  | 'folder'
  | 'flag'
  | 'trash'
  | 'sun'
  | 'moon';

type IconProps = {
  name: WorkIconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
};

/**
 * Small line-icon set drawn for the OFFICE-X concept screens.
 * Icons are decorative by default; interactive controls carry their own labels.
 */
export function Icon({ name, size = 20, strokeWidth = 1.8, className, style }: IconProps) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: false,
    className,
    style,
  };

  switch (name) {
    case 'home':
      return (
        <svg {...common}>
          <path d="M3.5 10.6 12 3.8l8.5 6.8" />
          <path d="M5.4 9.4v9.8h13.2V9.4" />
          <path d="M9.7 19.2v-5.6h4.6v5.6" />
        </svg>
      );
    case 'layers':
      return (
        <svg {...common}>
          <path d="m12 3.6 8.6 4.5L12 12.6 3.4 8.1 12 3.6Z" />
          <path d="m3.4 12.3 8.6 4.5 8.6-4.5" />
          <path d="m3.4 16.1 8.6 4.5 8.6-4.5" />
        </svg>
      );
    case 'sparkle':
      return (
        <svg {...common}>
          <path d="M12 2.6c.8 4.9 3.1 7.2 8 8-4.9.8-7.2 3.1-8 8-.8-4.9-3.1-7.2-8-8 4.9-.8 7.2-3.1 8-8Z" />
          <path d="M19.2 16.1c.3 1.6 1.1 2.4 2.7 2.7-1.6.3-2.4 1.1-2.7 2.7-.3-1.6-1.1-2.4-2.7-2.7 1.6-.3 2.4-1.1 2.7-2.7Z" />
        </svg>
      );
    case 'check-square':
      return (
        <svg {...common}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="3.2" />
          <path d="m7.9 12.2 2.9 2.9 5.5-6" />
        </svg>
      );
    case 'calendar':
      return (
        <svg {...common}>
          <rect x="3.5" y="5.2" width="17" height="15.3" rx="3" />
          <path d="M7.8 3.2v4M16.2 3.2v4M3.5 9.7h17" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common}>
          <circle cx="10.8" cy="10.8" r="6.6" />
          <path d="m15.8 15.8 4.7 4.7" />
        </svg>
      );
    case 'bell':
      return (
        <svg {...common}>
          <path d="M18 9.4a6 6 0 0 0-12 0c0 6-2.4 6.7-2.4 6.7h16.8S18 15.4 18 9.4Z" />
          <path d="M10 19.4a2.3 2.3 0 0 0 4 0" />
        </svg>
      );
    case 'code':
      return (
        <svg {...common}>
          <path d="m8.7 7.4-4.9 4.6 4.9 4.6M15.3 7.4l4.9 4.6-4.9 4.6M13.6 4.4l-3.2 15.2" />
        </svg>
      );
    case 'cube':
      return (
        <svg {...common}>
          <path d="m12 2.9 8.2 4.4v9.4L12 21.1l-8.2-4.4V7.3L12 2.9Z" />
          <path d="m3.8 7.3 8.2 4.5 8.2-4.5M12 11.8v9.3" />
        </svg>
      );
    case 'leaf':
      return (
        <svg {...common}>
          <path d="M20.4 3.7C11.2 3.3 5.1 6.5 4.2 12.3c-.6 3.8 2.5 6.8 6.3 6.2 6-.9 9.3-7.9 9.9-14.8Z" />
          <path d="M4.2 20.5c3.2-5.8 7.5-9.6 12.6-12.1" />
        </svg>
      );
    case 'gear':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3.1" />
          <path d="M19.4 13.3a7.6 7.6 0 0 0 0-2.6l2-1.5-1.9-3.3-2.4.9a7.6 7.6 0 0 0-2.3-1.3L14.4 3h-3.8l-.4 2.5a7.6 7.6 0 0 0-2.3 1.3l-2.4-.9-1.9 3.3 2 1.5a7.6 7.6 0 0 0 0 2.6l-2 1.5 1.9 3.3 2.4-.9a7.6 7.6 0 0 0 2.3 1.3l.4 2.5h3.8l.4-2.5a7.6 7.6 0 0 0 2.3-1.3l2.4.9 1.9-3.3-2-1.5Z" />
        </svg>
      );
    case 'user':
      return (
        <svg {...common}>
          <circle cx="12" cy="7.6" r="3.9" />
          <path d="M4.7 20.3c.6-4 3.3-6.2 7.3-6.2s6.7 2.2 7.3 6.2" />
        </svg>
      );
    case 'users':
      return (
        <svg {...common}>
          <circle cx="9.2" cy="8" r="3.4" />
          <path d="M2.8 19.8c.5-3.5 2.8-5.6 6.4-5.6s5.9 2.1 6.4 5.6" />
          <path d="M15.2 5.1a3.2 3.2 0 0 1 0 5.9M16.4 14.5c2.7.4 4.4 2.1 4.8 4.8" />
        </svg>
      );
    case 'chevron-down':
      return (
        <svg {...common}>
          <path d="m6.4 9.2 5.6 5.6 5.6-5.6" />
        </svg>
      );
    case 'ellipsis':
      return (
        <svg {...common} strokeWidth={0} fill="currentColor">
          <circle cx="5" cy="12" r="1.7" />
          <circle cx="12" cy="12" r="1.7" />
          <circle cx="19" cy="12" r="1.7" />
        </svg>
      );
    case 'board':
      return (
        <svg {...common}>
          <rect x="3.3" y="4.2" width="17.4" height="15.6" rx="2.6" />
          <path d="M9.4 4.5v15M14.6 4.5v15" />
        </svg>
      );
    case 'list':
      return (
        <svg {...common}>
          <path d="M8.5 6h12M8.5 12h12M8.5 18h12" />
          <circle cx="4.2" cy="6" r="1" fill="currentColor" stroke="none" />
          <circle cx="4.2" cy="12" r="1" fill="currentColor" stroke="none" />
          <circle cx="4.2" cy="18" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path d="M12 4.5v15M4.5 12h15" />
        </svg>
      );
    case 'check-circle':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.7" />
          <path d="m8.1 12.2 2.7 2.7 5.1-5.6" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="m5.2 12.5 4.4 4.4 9.2-9.8" />
        </svg>
      );
    case 'message':
      return (
        <svg {...common}>
          <path d="M4 5.4h16v11.4H9.4L4 20.6V5.4Z" />
        </svg>
      );
    case 'activity':
      return (
        <svg {...common}>
          <path d="M2.6 12.2h4.2l2.3-6.4 4.6 12.4 2.5-6h5.2" />
        </svg>
      );
    case 'database':
      return (
        <svg {...common}>
          <ellipse cx="12" cy="5.4" rx="7.6" ry="2.8" />
          <path d="M4.4 5.4v6.3c0 1.5 3.4 2.8 7.6 2.8s7.6-1.3 7.6-2.8V5.4" />
          <path d="M4.4 11.7V18c0 1.5 3.4 2.8 7.6 2.8s7.6-1.3 7.6-2.8v-6.3" />
        </svg>
      );
    case 'paperclip':
      return (
        <svg {...common}>
          <path d="m8.8 12.6 6.3-6.3a3.6 3.6 0 0 1 5.1 5.1l-8 8a5.1 5.1 0 0 1-7.2-7.2l8.1-8.1" />
        </svg>
      );
    case 'send':
      return (
        <svg {...common}>
          <path d="m3.4 11.5 17.2-7.3-5.8 15.4-3.3-6.2-8.1-1.9Z" />
          <path d="m11.5 13.4 4.4-4.4" />
        </svg>
      );
    case 'play':
      return (
        <svg {...common}>
          <path d="M7.3 4.7 19.2 12 7.3 19.3V4.7Z" />
        </svg>
      );
    case 'external':
      return (
        <svg {...common}>
          <path d="M13.2 4.2h6.6v6.6M19.4 4.5l-8.7 8.7" />
          <path d="M18.4 13.6v4.8a1.9 1.9 0 0 1-1.9 1.9H5.4a1.9 1.9 0 0 1-1.9-1.9V7.3a1.9 1.9 0 0 1 1.9-1.9h4.7" />
        </svg>
      );
    case 'shield':
      return (
        <svg {...common}>
          <path d="M12 3.2c2.1 1.5 4.4 2.3 7.2 2.5 0 6.6-1.7 11.4-7.2 15.1-5.5-3.7-7.2-8.5-7.2-15.1 2.8-.2 5.1-1 7.2-2.5Z" />
        </svg>
      );
    case 'laptop':
      return (
        <svg {...common}>
          <rect x="4.2" y="5" width="15.6" height="10.4" rx="1.8" />
          <path d="M2.5 18.9h19M9.3 15.4l-.5 3.5M14.7 15.4l.5 3.5" />
        </svg>
      );
    case 'wallet':
      return (
        <svg {...common}>
          <ellipse cx="12" cy="6" rx="7.2" ry="2.7" />
          <path d="M4.8 6v5.9c0 1.5 3.2 2.7 7.2 2.7s7.2-1.2 7.2-2.7V6" />
          <path d="M4.8 11.9v5.9c0 1.5 3.2 2.7 7.2 2.7s7.2-1.2 7.2-2.7v-5.9" />
        </svg>
      );
    case 'pencil':
      return (
        <svg {...common}>
          <path d="m14.5 5.4 4.1 4.1M4.1 19.9l1.1-5.1L15.9 4.1a2.1 2.1 0 0 1 3 0l1 1a2.1 2.1 0 0 1 0 3L9.2 18.8l-5.1 1.1Z" />
        </svg>
      );
    case 'file-text':
      return (
        <svg {...common}>
          <path d="M6.2 3.4h8.1l4.2 4.2v13H6.2v-17.2Z" />
          <path d="M14.1 3.7v4.2h4.2M9.1 11.4h5.8M9.1 15h5.8M9.1 18.2h3.6" />
        </svg>
      );
    case 'flask':
      return (
        <svg {...common}>
          <path d="M9.2 3.6h5.6M10.2 3.8v5.6l-5 8.2a1.7 1.7 0 0 0 1.5 2.6h10.6a1.7 1.7 0 0 0 1.5-2.6l-5-8.2V3.8" />
          <path d="M7.7 14.8h8.6" />
        </svg>
      );
    case 'thumb':
      return (
        <svg {...common}>
          <path d="M7.2 10.1v9.4H4.1v-9.4h3.1ZM7.2 10.1l3.4-6.6c1.8.2 2.8 1.3 2.6 3.1l-.5 3.5h5.2c1.7 0 2.7 1.5 2.2 3.1l-1.7 5.2a2 2 0 0 1-1.9 1.4H7.2" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common}>
          <path d="M5.5 5.5 18.5 18.5M18.5 5.5 5.5 18.5" />
        </svg>
      );
    case 'branch':
      return (
        <svg {...common}>
          <circle cx="6.2" cy="5.4" r="2.2" />
          <circle cx="6.2" cy="18.6" r="2.2" />
          <circle cx="17.8" cy="8.2" r="2.2" />
          <path d="M6.2 7.7v8.7M17.8 10.4c0 4.8-11.6 1.7-11.6 5.9" />
        </svg>
      );
    case 'folder':
      return (
        <svg {...common}>
          <path d="M3.4 6.2h6.1l2.1 2.4h9v9.3a2 2 0 0 1-2 2H5.4a2 2 0 0 1-2-2V6.2Z" />
        </svg>
      );
    case 'flag':
      return (
        <svg {...common}>
          <path d="M5.4 21V3.6M5.4 4.4h12.9l-2.8 4.4 2.8 4.4H5.4" />
        </svg>
      );
    case 'trash':
      return (
        <svg {...common}>
          <path d="M4.2 6.4h15.6M9.2 6.2V3.8h5.6v2.4M6.5 6.5l.9 13.7h9.2l.9-13.7M10 10.2v6.4M14 10.2v6.4" />
        </svg>
      );
    case 'sun':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="4.2" />
          <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7" />
        </svg>
      );
    case 'moon':
      return (
        <svg {...common}>
          <path d="M20.2 14.2A8.3 8.3 0 0 1 9.8 3.8a8.4 8.4 0 1 0 10.4 10.4Z" />
        </svg>
      );
  }
}

/** Blue rounded-square agent mark with the OFFICE-X crossing strokes. */
export function AgentMark({ size = 44, variant = 'x', className }: { size?: number; variant?: 'x' | 'assistant'; className?: string }) {
  return (
    <span className={`ox-mark ${className ?? ''}`} style={{ width: size, height: size }} aria-hidden="true">
      {variant === 'assistant' ? (
        <Icon name="sparkle" size={Math.round(size * 0.56)} strokeWidth={1.9} />
      ) : (
        <svg width={Math.round(size * 0.62)} height={Math.round(size * 0.62)} viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path d="M6.2 5.4 15.9 16 6.8 26.7" stroke="currentColor" strokeWidth="3.9" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M25.8 5.4 16.1 16l9.1 10.7" stroke="currentColor" strokeWidth="3.9" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M10.2 4.8 21.8 16 10.9 27.2M21.8 4.8 10.2 16l10.9 11.2" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  );
}
