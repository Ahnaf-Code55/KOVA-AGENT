export type DemoThought = { working: boolean; steps: string[]; seconds?: number };

export function demoThought(stage: 'prepare' | 'format' | 'done', seconds?: number): DemoThought {
  const steps = ['Preparing local demo reply'];
  if (stage !== 'prepare') steps.push('Formatting demo response');
  return { working: stage !== 'done', steps, ...(stage === 'done' ? { seconds: seconds ?? 0 } : {}) };
}
