import { useEffect, useId, useRef } from 'react';
import { TASK_STATUSES, type TaskStatus } from '../tasks';
import { reportLabels } from '../reportTasks';
import './task-particles.css';

function grainNoise(seed: number) {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return value - Math.floor(value);
}

export default function TaskParticleChart({ counts, selected, onSelect }: {
  counts: number[]; selected: TaskStatus | null; onSelect: (status: TaskStatus | null) => void;
}) {
  const id = useId().replace(/:/g, '');
  const previous = useRef(counts);
  const before = previous.current;
  useEffect(() => { previous.current = counts; }, [counts]);
  const max = Math.max(1, ...counts);
  const sources = counts.map((count, i) => count < before[i] ? i : -1).filter(i => i >= 0);
  const targets = counts.map((count, i) => count > before[i] ? i : -1).filter(i => i >= 0);
  const flows = sources.flatMap(from => targets.map(to => ({ from, to })));
  const pour = flows.length ? flows : counts === before
    ? counts.slice(0, -1).flatMap((count, i) => count && counts[i + 1] ? [{ from: i, to: i + 1 }] : [])
    : [];
  const signature = counts.join('-');

  return <div className="particle-chart">
    <svg className="particle-plot" viewBox="0 0 720 226" aria-hidden="true">
      <defs>
        <linearGradient id={id + 'glass'} x1="0" x2="1">
          <stop stopColor="#9fb5dc" stopOpacity=".24" />
          <stop offset=".24" stopColor="#fff" stopOpacity=".12" />
          <stop offset=".8" stopColor="#fff" stopOpacity=".03" />
          <stop offset="1" stopColor="#8aa3cc" stopOpacity=".24" />
        </linearGradient>
      </defs>
      <path className="plot-grid" d="M20 50H700 M20 94H700 M20 138H700 M20 182H700" />
      {TASK_STATUSES.map((status, i) => {
        const x = 90 + i * 180;
        const height = counts[i] / max * 152;
        const clip = id + status;
        const grains = Math.round(counts[i] / max * 480);
        return <g key={status} className={'sand-' + status}>
          <defs><clipPath id={clip}><rect x={x - 32} y="24" width="64" height="178" rx="9" /></clipPath></defs>
          <rect className="glass-body" x={x - 34} y="22" width="68" height="182" rx="11" fill={`url(#${id}glass)`} />
          <g clipPath={`url(#${clip})`}>
            <g key={signature} className="sand-fill">
              {height > 0 && <path d={`M${x - 32} 202 V${202 - height + 5} Q${x} ${202 - height - 7} ${x + 32} ${202 - height + 5} V202Z`} fill="currentColor" opacity=".35" />}
              {Array.from({ length: grains }, (_, n) => {
                const col = n % 12, row = Math.floor(n / 12);
                const gx = x - 30 + col * 5 + grainNoise(n + i * 601) * 4;
                const gy = 200 - row * (152 / 40) - grainNoise(n + 49) * 3;
                return <circle key={n} cx={gx} cy={gy} r={1 + grainNoise(n + 82) * .85} fill="currentColor" opacity={.45 + grainNoise(n + 17) * .55} />;
              })}
            </g>
          </g>
          <path d={`M${x - 26} 35V186`} stroke="white" strokeOpacity=".48" strokeWidth="2" strokeLinecap="round" />
          <rect className="glass-rim" x={x - 36} y="20" width="72" height="6" rx="3" />
        </g>;
      })}
      <g key={'flow-' + signature} className="sand-flow">
        {pour.map(({ from, to }) => {
          const start = 90 + from * 180, end = 90 + to * 180;
          const path = `M${start} 21 Q${(start + end) / 2} -12 ${end} 21`;
          return <g key={from + '-' + to} className={'sand-' + to}>
            <path className="sand-flow-trail" d={path} fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray="2 5" opacity=".65" />
          </g>;
        })}
        {TASK_STATUSES.map((status, i) => counts[i] > before[i] || (counts[i] > 0 && before === counts)
          ? <path key={status} className={'sand-stream sand-' + status} d={`M${90 + i * 180} 2V19`} stroke="currentColor" strokeWidth="3" strokeDasharray="1 4" fill="none" /> : null)}
      </g>
      <path className="plot-base" d="M20 205H700" />
    </svg>
    <div className="particle-labels" role="group" aria-label="Filter tasks by status">
      {TASK_STATUSES.map((status, i) => <button key={status} type="button"
        className={'particle-label sand-' + status} aria-pressed={selected === status}
        onClick={() => onSelect(selected === status ? null : status)}>
        <span className="particle-dot" /><span>{reportLabels[status]}</span><strong>{counts[i]}</strong>
      </button>)}
    </div>
  </div>;
}
