/**
 * Hash router. Routes: `#/` (gallery) and `#/<demo-id>?<params>&s=<seed>`.
 * Navigation within the same demo+seed uses replaceState (param edits);
 * back/forward fires onChange and the shell remounts cleanly.
 */

export type Route = { kind: 'gallery' } | { kind: 'demo'; id: string };

export interface ParsedHash {
  route: Route;
  query: string;
  seed: number | null;
}

export function parseHash(hash: string): ParsedHash {
  let h = hash.startsWith('#') ? hash.slice(1) : hash;
  if (h.startsWith('/')) h = h.slice(1);
  const qIdx = h.indexOf('?');
  const path = qIdx >= 0 ? h.slice(0, qIdx) : h;
  const query = qIdx >= 0 ? h.slice(qIdx + 1) : '';

  let seed: number | null = null;
  for (const pair of query.split('&')) {
    if (pair.startsWith('s=')) {
      const n = Number(pair.slice(2));
      if (Number.isFinite(n)) seed = n >>> 0;
    }
  }

  if (!path) return { route: { kind: 'gallery' }, query, seed };
  const id = decodeURIComponent(path);
  return { route: { kind: 'demo', id }, query, seed };
}

export function buildHash(id: string | null, query: string, seed: number | null): string {
  if (id === null) return '#/';
  const parts: string[] = [];
  if (query) parts.push(query);
  if (seed !== null) parts.push(`s=${seed}`);
  return `#/${encodeURIComponent(id)}${parts.length ? `?${parts.join('&')}` : ''}`;
}

export class Router {
  private onChange: (parsed: ParsedHash) => void;
  private listener: () => void;

  constructor(onChange: (parsed: ParsedHash) => void) {
    this.onChange = onChange;
    this.listener = () => this.onChange(parseHash(location.hash));
    window.addEventListener('hashchange', this.listener);
  }

  current(): ParsedHash {
    return parseHash(location.hash);
  }

  /** pushState navigation (user intent: gallery <-> demo, reseed) */
  navigate(hash: string): void {
    if (location.hash === hash) {
      this.onChange(parseHash(hash));
      return;
    }
    location.hash = hash; // fires hashchange
  }

  /** replaceState — param edits must not pollute history */
  replace(hash: string): void {
    history.replaceState(null, '', hash);
  }

  dispose(): void {
    window.removeEventListener('hashchange', this.listener);
  }
}
