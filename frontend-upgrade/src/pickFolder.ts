import { invoke, isTauri } from '@tauri-apps/api/core';

export const TRUSTED_REPOS_CHANGED_EVENT = 'kova:trusted-repos-changed';

export type TrustedReposChangedDetail = {
  selected?: string;
  repos?: string[];
};

export function emitTrustedReposChanged(detail: TrustedReposChangedDetail = {}) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<TrustedReposChangedDetail>(TRUSTED_REPOS_CHANGED_EVENT, { detail }));
}

/**
 * Opens the native OS folder chooser without modifying trusted-repos.json.
 * Returns the canonical directory path, or null when cancelled / in preview.
 */
export async function pickFolderOnly(initial?: string): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await invoke<string | null>('harness_pick_folder', {
    initial: initial?.trim() || null,
  });
  return typeof selected === 'string' && selected.trim() ? selected.trim() : null;
}

/**
 * Opens the native OS folder chooser, trusts the chosen folder in Rust, and
 * broadcasts `kova:trusted-repos-changed` so every view updates immediately.
 */
export async function pickAndTrustFolder(initial?: string): Promise<string | null> {
  const selected = await pickFolderOnly(initial);
  if (!selected) return null;
  const updated = await invoke<string[]>('harness_trusted_repo_add', { path: selected });
  const list = Array.isArray(updated) ? updated : [];
  const canonical = list.includes(selected) ? selected : (list[list.length - 1] ?? selected);
  emitTrustedReposChanged({ selected: canonical, repos: list });
  return canonical;
}
