export type ShortcutKeyEvent = {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  target?: EventTarget | null;
};

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** Ignore keystrokes originating in text fields, selects, or contenteditable regions. */
export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const element = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  if (element.isContentEditable) return true;
  if (element.tagName && EDITABLE_TAGS.has(element.tagName.toUpperCase())) return true;
  if (typeof element.closest === 'function' &&
      element.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
    return true;
  }
  return false;
}

/** `?` outside editable targets, or Cmd/Ctrl+/ anywhere, opens the shortcuts overlay. */
export function isShortcutsHelpTrigger(event: ShortcutKeyEvent): boolean {
  if (event.isComposing || event.altKey) return false;
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === '/') return true;
  if (event.ctrlKey || event.metaKey || event.shiftKey) return false;
  return event.key === '?' && !isEditableTarget(event.target);
}
