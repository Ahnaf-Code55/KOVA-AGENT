import { safeGetItem, safeSetItem } from './storage.ts';

export type ToastCategory =
  | 'response_finished'
  | 'question_permission'
  | 'research_complete'
  | 'product_updates';

export type ToastPrefs = Record<ToastCategory, boolean>;

export type ToastInput = {
  category: ToastCategory;
  title: string;
  body?: string;
  actionLabel?: string;
  sticky?: boolean;
  onAction?: () => void;
};

export type ToastItem = ToastInput & {
  id: string;
  createdAtMs: number;
};

export const TOAST_EVENT = 'kova:toast';
export const TOAST_PREFS_KEY = 'kova-toast-prefs';
export const MAX_VISIBLE_TOASTS = 4;

export const TOAST_CATEGORY_META: ReadonlyArray<{
  id: ToastCategory;
  label: string;
  description: string;
}> = [
  {
    id: 'response_finished',
    label: 'Finished responses',
    description: 'Notify when Kova Work completes a response turn',
  },
  {
    id: 'question_permission',
    label: 'Questions & permission requests',
    description: 'Alert immediately when the agent pauses to ask or request tool approval',
  },
  {
    id: 'research_complete',
    label: 'Research complete',
    description: 'Notify when a multi-step tool or research run finishes',
  },
  {
    id: 'product_updates',
    label: 'Product updates',
    description: 'Show subtle notices for new features and local release notes',
  },
];

export function defaultToastPrefs(): ToastPrefs {
  return {
    response_finished: true,
    question_permission: true,
    research_complete: true,
    product_updates: true,
  };
}

export function loadToastPrefs(): ToastPrefs {
  const base = defaultToastPrefs();
  const raw = safeGetItem(TOAST_PREFS_KEY);
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return base;
    const obj = parsed as Record<string, unknown>;
    for (const meta of TOAST_CATEGORY_META) {
      if (typeof obj[meta.id] === 'boolean') base[meta.id] = obj[meta.id] as boolean;
    }
    return base;
  } catch {
    return base;
  }
}

export function saveToastPrefs(prefs: ToastPrefs): void {
  safeSetItem(TOAST_PREFS_KEY, JSON.stringify(prefs));
}

export function shouldShowToast(category: ToastCategory, prefs: ToastPrefs): boolean {
  return prefs[category] !== false;
}

export function enqueueToast(list: ToastItem[], item: ToastItem, max = MAX_VISIBLE_TOASTS): ToastItem[] {
  const deduped = list.filter(t => t.id !== item.id);
  return [...deduped, item].slice(-Math.max(1, max));
}

export function dismissToast(list: ToastItem[], id: string): ToastItem[] {
  return list.filter(t => t.id !== id);
}

let toastSeq = 0;

export function emitToast(input: ToastInput): void {
  if (typeof window === 'undefined') return;
  toastSeq += 1;
  const detail: ToastItem = {
    ...input,
    id: `toast-${Date.now()}-${toastSeq}`,
    createdAtMs: Date.now(),
  };
  window.dispatchEvent(new CustomEvent<ToastItem>(TOAST_EVENT, { detail }));
}
