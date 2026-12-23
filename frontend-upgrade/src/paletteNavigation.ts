export function nextPaletteIndex(index: number, direction: -1 | 1, count: number): number {
  return count ? (index + direction + count) % count : 0;
}

export function filterPalettePages(pages: string[], query: string): string[] {
  const term = query.trim().toLowerCase();
  return pages.filter(page => page.toLowerCase().includes(term));
}
