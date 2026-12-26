interface LogoDef {
  bg: string;
  fg: string;
  glyph: string;
}

/**
 * Crisp inline SVG brand marks — zero network requests, works offline under `img-src 'self' data: blob:`.
 */
const BRAND_LOGOS: Record<string, LogoDef> = {
  anythingmcp: {
    bg: '#141c2e',
    fg: '#7fb2ff',
    glyph: 'M4 8.5h4.5l2.5 7 3-7H20M7 15.5l2-5 3 5m3-7h5',
  },
  'anythingmcp-local': {
    bg: '#1b2420',
    fg: '#7bdca4',
    glyph: 'M4 7.5h16v9H4zM8 12h8M12 9v6',
  },
  github: {
    bg: '#181717',
    fg: '#ffffff',
    glyph: 'M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.15-1.11-1.46-1.11-1.46-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.56-1.11-4.56-4.95 0-1.09.39-1.99 1.03-2.69-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.6 1.03 2.69 0 3.85-2.34 4.7-4.57 4.95.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2z',
  },
  gitlab: {
    bg: '#fc6d26',
    fg: '#ffffff',
    glyph: 'M12 21 8.5 10.5h7L12 21zm0 0L4 10.5h4.5L12 21zm0 0 8-10.5h-4.5L12 21zM4 10.5 6.2 3.8c.15-.45.8-.45.95 0L8.5 10.5H4zm16 0-2.2-6.7c-.15-.45-.8-.45-.95 0L15.5 10.5H20z',
  },
  linear: {
    bg: '#5e6ad2',
    fg: '#ffffff',
    glyph: 'M4.2 13.8a8.6 8.6 0 0 0 6 6l-6-6zm-.9-2.8 9.7 9.7a8.5 8.5 0 0 0 2.3-.9L4.2 8.7a8.5 8.5 0 0 0-.9 2.3zm2.1-4.3L17.3 18.6c.5-.4 1-.9 1.4-1.4L6.8 5.3c-.5.4-1 .9-1.4 1.4zm3.2-2.3 11 11A8.6 8.6 0 0 0 8.6 4.4z',
  },
  notion: {
    bg: '#191919',
    fg: '#ffffff',
    glyph: 'M6 5.5 14.5 5l3.5 2.5v11L8.5 19 6 16.5v-11zm3 3v7h1.6v-4.2l3.1 4.2H15v-7h-1.6v4.1L10.3 8.5H9z',
  },
  atlassian: {
    bg: '#0052cc',
    fg: '#ffffff',
    glyph: 'M7.4 11.4c-.3-.4-.9-.4-1.1.1L2.2 19.6c-.2.4.1.9.6.9h5.6c.3 0 .5-.2.6-.4 1.2-2.4.5-6.1-1.6-8.7zM11.6 3.5c-1.4 2.3-1.5 5.1-.3 7.7l4.2 8.9c.1.2.3.4.6.4h5.1c.5 0 .8-.5.6-.9L12.7 3.5c-.2-.4-.8-.4-1.1 0z',
  },
  sentry: {
    bg: '#362d59',
    fg: '#ffffff',
    glyph: 'M13.3 4.1a1.5 1.5 0 0 0-2.6 0L7.2 10a10 10 0 0 1 6.7 8.4H12A8.1 8.1 0 0 0 6.2 12L4.9 14.2a5.8 5.8 0 0 1 4.2 4.2H6.4a3.5 3.5 0 0 0-2.4-2.1L2.6 18.7A1.5 1.5 0 0 0 3.9 21h16.2a1.5 1.5 0 0 0 1.3-2.3L13.3 4.1z',
  },
  figma: {
    bg: '#1e1e1e',
    fg: '#ffffff',
    glyph: 'M9 3h3v6H9a3 3 0 0 1 0-6zm3 0h3a3 3 0 0 1 0 6h-3V3zM9 9h3v6H9a3 3 0 0 1 0-6zm6 0a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM9 15h3v3a3 3 0 1 1-3-3z',
  },
  slack: {
    bg: '#4a154b',
    fg: '#ffffff',
    glyph: 'M6 15a2 2 0 1 1-2-2h2v2zm1 0a2 2 0 1 1 4 0v5a2 2 0 1 1-4 0v-5zM9 6a2 2 0 1 1 2-2v2H9zm0 1a2 2 0 1 1 0 4H4a2 2 0 1 1 0-4h5zm9 2a2 2 0 1 1 2 2h-2V9zm-1 0a2 2 0 1 1-4 0V4a2 2 0 1 1 4 0v5zm-2 9a2 2 0 1 1-2 2v-2h2zm0-1a2 2 0 1 1 0-4h5a2 2 0 1 1 0 4h-5z',
  },
  discord: {
    bg: '#5865f2',
    fg: '#ffffff',
    glyph: 'M18.9 6.6A14.5 14.5 0 0 0 15.2 5.4l-.2.4a13 13 0 0 0-6 0l-.2-.4a14.5 14.5 0 0 0-3.7 1.2C2.8 10 2.2 13.4 2.5 16.7a14.6 14.6 0 0 0 4.5 2.3l1-1.6a9.5 9.5 0 0 1-1.5-.7l.4-.3a10.4 10.4 0 0 0 10.2 0l.4.3a9.5 9.5 0 0 1-1.5.7l1 1.6a14.6 14.6 0 0 0 4.5-2.3c.4-3.8-.6-7.2-2.6-10.1zM9.2 14.7c-.8 0-1.5-.8-1.5-1.7s.7-1.7 1.5-1.7 1.5.8 1.5 1.7-.7 1.7-1.5 1.7zm5.6 0c-.8 0-1.5-.8-1.5-1.7s.7-1.7 1.5-1.7 1.5.8 1.5 1.7-.7 1.7-1.5 1.7z',
  },
  context7: {
    bg: '#00c896',
    fg: '#0b1412',
    glyph: 'M6 6h12v3H9.5v6H18v3H6V6zm8 4h4v4h-4v-4z',
  },
  supabase: {
    bg: '#1c1c1c',
    fg: '#3ecf8e',
    glyph: 'M13.5 2.5a.8.8 0 0 1 1.4.5v7.5h6a.8.8 0 0 1 .6 1.3L10.5 21.5a.8.8 0 0 1-1.4-.5v-7.5h-6a.8.8 0 0 1-.6-1.3L13.5 2.5z',
  },
  postgres: {
    bg: '#336791',
    fg: '#ffffff',
    glyph: 'M12 3c4.4 0 8 1.8 8 4v10c0 2.2-3.6 4-8 4s-8-1.8-8-4V7c0-2.2 3.6-4 8-4zm0 2c-3.3 0-6 1.1-6 2s2.7 2 6 2 6-1.1 6-2-2.7-2-6-2zm-6 5v2.2c1.4.8 3.6 1.3 6 1.3s4.6-.5 6-1.3V10c-1.4.8-3.6 1.3-6 1.3S7.4 10.8 6 10z',
  },
  sqlite: {
    bg: '#003b57',
    fg: '#7fd1ff',
    glyph: 'M12 3c4.4 0 8 1.6 8 3.5S16.4 10 12 10 4 8.4 4 6.5 7.6 3 12 3zM4 11c0 1.9 3.6 3.5 8 3.5s8-1.6 8-3.5v2.5c0 1.9-3.6 3.5-8 3.5S4 15.4 4 13.5V11zm0 5c0 1.9 3.6 3.5 8 3.5s8-1.6 8-3.5v2.5C20 20.4 16.4 22 12 22s-8-1.6-8-3.5V16z',
  },
  redis: {
    bg: '#d82c20',
    fg: '#ffffff',
    glyph: 'M12 4 3 8.5 12 13l9-4.5L12 4zm-9 8 9 4.5 9-4.5v2.5L12 19l-9-4.5V12zm0 4.5L12 21l9-4.5V19l-9 4.5L3 19v-2.5z',
  },
  mongodb: {
    bg: '#116149',
    fg: '#00ed64',
    glyph: 'M12 2c-.6 2.8-5 5.4-5 11.2 0 4.2 3.1 6.8 4.4 7.8l.6 1 .6-1c1.3-1 4.4-3.6 4.4-7.8C17 7.4 12.6 4.8 12 2zm0 16.6V6.8c1.5 2 2.9 4 2.9 6.4 0 2.5-1.5 4.4-2.9 5.4z',
  },
  stripe: {
    bg: '#635bff',
    fg: '#ffffff',
    glyph: 'M11.3 8.7c0-.7.6-1 1.6-1 1.4 0 3.2.4 4.6 1.2V4.5c-1.5-.6-3-.9-4.6-.9-3.8 0-6.3 2-6.3 5.2 0 5.1 7 4.3 7 6.5 0 .8-.7 1.1-1.8 1.1-1.6 0-3.6-.6-5.2-1.5v4.5c1.7.8 3.5 1.1 5.2 1.1 3.9 0 6.6-1.9 6.6-5.2 0-5.5-7.1-4.5-7.1-6.6z',
  },
  vercel: {
    bg: '#000000',
    fg: '#ffffff',
    glyph: 'M12 4 22 20H2L12 4z',
  },
  netlify: {
    bg: '#0e1e25',
    fg: '#00c7b7',
    glyph: 'M12 3 21 12l-9 9-9-9L12 3zm0 4.2L7.2 12 12 16.8 16.8 12 12 7.2z',
  },
  cloudflare: {
    bg: '#f38020',
    fg: '#ffffff',
    glyph: 'M17.5 17H6.8a3.8 3.8 0 0 1-.4-7.6A5.2 5.2 0 0 1 16.4 8a4.2 4.2 0 0 1 1.1 9z',
  },
  docker: {
    bg: '#2496ed',
    fg: '#ffffff',
    glyph: 'M4 11h3v2.5H4V11zm3.5 0h3v2.5h-3V11zm3.5 0h3v2.5h-3V11zm-3.5-3h3v2.5h-3V8zm3.5 0h3v2.5h-3V8zm9 4c-.7-.5-1.7-.6-2.5-.3-.3-.9-.9-1.6-1.6-2.1l-.5.7c.4.6.6 1.5.5 2.4H3c0 3.7 2.5 6.8 7 6.8 4.6 0 7.9-2.2 9.1-6.1.9 0 1.8-.4 2.1-1.2l-1.2-.2z',
  },
  kubernetes: {
    bg: '#326ce5',
    fg: '#ffffff',
    glyph: 'M12 2.5 20.5 7v10L12 21.5 3.5 17V7L12 2.5zm0 4a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zm0 2.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  },
  aws: {
    bg: '#232f3e',
    fg: '#ff9900',
    glyph: 'M4 15.8c4.4 3.1 11.4 3.1 15.8.2.4-.3.8.2.4.6-4.7 3.6-12.5 3.6-17 .1-.4-.3.2-1.2.8-.9zm14.3-1.6c.6-.8 2.9-.9 3.6-.3.3.3.2 2.4-.5 3.2-.2.2-.5.1-.4-.2.3-.7.7-2.2.4-2.4-.3-.3-1.7-.1-2.8.2-.3.1-.5-.2-.3-.5zM8 13h2l2-7h-2l-1 4-1-4H6l2 7z',
  },
  'google-drive': {
    bg: '#1f2937',
    fg: '#34a853',
    glyph: 'M8.5 3.5h7l6 10.5-3.5 6H6l-3.5-6 6-10.5zm3.5 3.2L7.5 14h9L12 6.7z',
  },
  gmail: {
    bg: '#ea4335',
    fg: '#ffffff',
    glyph: 'M3.5 6.5A1.5 1.5 0 0 1 5 5h14a1.5 1.5 0 0 1 1.5 1.5v11A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-11zm2.3 1.2L12 12.2l6.2-4.5v9.1H5.8V7.7z',
  },
  'google-calendar': {
    bg: '#4285f4',
    fg: '#ffffff',
    glyph: 'M6 4h2v2h8V4h2v2h1a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h1V4zm-1 6v9h14v-9H5zm4 2h6v2H9v-2z',
  },
  hubspot: {
    bg: '#ff7a59',
    fg: '#ffffff',
    glyph: 'M16.5 8.2V5.8a1.8 1.8 0 1 0-1.6 0v2.4a4.5 4.5 0 0 0-2.6 1.2L7.5 5.9a1.8 1.8 0 1 0-.9 1.3l4.7 3.4a4.5 4.5 0 1 0 5.2-2.4zm-.8 7.6a2.6 2.6 0 1 1 0-5.2 2.6 2.6 0 0 1 0 5.2z',
  },
  intercom: {
    bg: '#1f8ded',
    fg: '#ffffff',
    glyph: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-4 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm2 3.5v6h1.5v-6H7zm3.2 0v6h1.5v-6h-1.5zm3.3 0v6H15v-6h-1.5zm3.2 0v6H18v-6h-1.3z',
  },
  airtable: {
    bg: '#18bfff',
    fg: '#0b1926',
    glyph: 'M12 3 3 6.8 12 10.6l9-3.8L12 3zm-9 6.2V19l8 3.2v-9.8L3 9.2zm18 0-8 3.2v9.8l8-3.2V9.2z',
  },
  zapier: {
    bg: '#ff4f00',
    fg: '#ffffff',
    glyph: 'M11 3h2v6l4.2-4.2 1.4 1.4L14.4 10.4H21v2h-6.6l4.2 4.2-1.4 1.4L13 13.8V21h-2v-7.2L6.8 18l-1.4-1.4 4.2-4.2H3v-2h6.6L5.4 6.2l1.4-1.4L11 9V3z',
  },
  firecrawl: {
    bg: '#ff5c00',
    fg: '#ffffff',
    glyph: 'M12.5 2.5C14.8 6 18 8.3 18 13a6 6 0 1 1-12 0c0-2.5 1.3-4.8 3-6.4-.2 1.9.5 3.1 1.6 3.5-.3-2.9.6-5.6 1.9-7.6z',
  },
  brave: {
    bg: '#fb542b',
    fg: '#ffffff',
    glyph: 'M12 2.5 5 5.2l-.8 7.3L12 21.5l7.8-9L19 5.2 12 2.5zm0 3.2 4.5 1.7-.5 4.7L12 17l-4-4.9-.5-4.7L12 5.7z',
  },
  exa: {
    bg: '#1f40ff',
    fg: '#ffffff',
    glyph: 'M5 5h14v3H8v2.5h9v3H8V16h11v3H5V5z',
  },
  tavily: {
    bg: '#111827',
    fg: '#60a5fa',
    glyph: 'M10.5 4a6.5 6.5 0 1 0 4 11.6l4.4 4.4 1.4-1.4-4.4-4.4A6.5 6.5 0 0 0 10.5 4zm0 2.5a4 4 0 1 1 0 8 4 4 0 0 1 0-8z',
  },
  playwright: {
    bg: '#2ead33',
    fg: '#ffffff',
    glyph: 'M6 5h12l-1 9a5 5 0 0 1-10 0L6 5zm3 4.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm6 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm-5 4a2.5 2.5 0 0 0 4 0h-4z',
  },
  puppeteer: {
    bg: '#00d8a2',
    fg: '#0b1815',
    glyph: 'M12 3 4 7.5v9L12 21l8-4.5v-9L12 3zm0 3.2 5 2.8v5.8L12 17.6 7 14.8V9l5-2.8z',
  },
  magicui: {
    bg: '#111111',
    fg: '#f5f5f5',
    glyph: 'M12 2.5 14.4 9 21 11.4 14.4 13.8 12 20.5 9.6 13.8 3 11.4 9.6 9 12 2.5z',
  },
  huggingface: {
    bg: '#ffd21e',
    fg: '#1a1a1a',
    glyph: 'M12 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM9 9.5a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4zm6 0a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4zm-6.5 4.2h7a3.6 3.6 0 0 1-7 0z',
  },
  datadog: {
    bg: '#632ca6',
    fg: '#ffffff',
    glyph: 'M4 17h4v-5H4v5zm6 0h4V7h-4v10zm6 0h4v-8h-4v8z',
  },
  twilio: {
    bg: '#f22f46',
    fg: '#ffffff',
    glyph: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm-2.5 5.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zm5 0a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zm-5 5a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zm5 0a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6z',
  },
  memory: {
    bg: '#27272a',
    fg: '#e4e4e7',
    glyph: 'M6 6a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zm12 0a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zm-6 8a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM8.2 9.5l3 5m4.6-5-3 5M8.5 8.5h7',
  },
  'sequential-thinking': {
    bg: '#27272a',
    fg: '#e4e4e7',
    glyph: 'M5 6h4v4H5V6zm10 0h4v4h-4V6zm-5 8h4v4h-4v-4zM9 8h6m-3 2v4',
  },
};

function fallbackInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

export function ConnectorLogo({ id, name }: { id: string; name: string }) {
  const def = BRAND_LOGOS[id];
  if (!def) {
    return (
      <span className="conn-monogram" aria-hidden="true">
        {fallbackInitials(name)}
      </span>
    );
  }
  const isStroke = id === 'memory' || id === 'sequential-thinking' || id === 'anythingmcp' || id === 'anythingmcp-local';
  return (
    <span
      className="conn-logo"
      style={{ background: def.bg, color: def.fg }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width={18} height={18}>
        <path
          d={def.glyph}
          fill={isStroke ? 'none' : 'currentColor'}
          stroke={isStroke ? 'currentColor' : 'none'}
          strokeWidth={isStroke ? 1.8 : 0}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
