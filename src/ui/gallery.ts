/**
 * Gallery landing page: responsive grid of cards with live animated posters
 * (cached still; hover plays the cached 2s WebM loop when present).
 */
import type { Demo } from '../core/contract';
import { loadOrCreatePoster } from './posters';

export class Gallery {
  private root: HTMLDivElement;
  private posters = new Map<string, Promise<{ stillUrl: string; clipUrl: string | null } | null>>();

  constructor(parent: HTMLElement, demos: readonly Demo[], onOpen: (id: string) => void) {
    this.root = document.createElement('div');
    this.root.className = 'gallery chrome';
    this.root.style.display = 'none';

    const lede = document.createElement('div');
    lede.className = 'lede';
    lede.innerHTML =
      '<b>3d showcase</b> — ten real-time graphics demos, zero external assets. ' +
      'Every mesh is generated in code, every texture drawn by a shader. ' +
      'Press <b>?</b> for keys.';

    const grid = document.createElement('div');
    grid.className = 'grid';

    demos.forEach((demo, index) => {
      const card = document.createElement('button');
      card.className = 'card';
      card.type = 'button';

      const posterHolder = document.createElement('span');
      posterHolder.className = 'poster';
      posterHolder.style.display = 'flex';
      posterHolder.style.alignItems = 'flex-end';
      posterHolder.style.justifyContent = 'flex-end';
      posterHolder.style.padding = '8px';
      posterHolder.style.boxSizing = 'border-box';

      const keyHint = document.createElement('span');
      keyHint.textContent = `${(index + 1) % 10}`;
      keyHint.style.color = 'var(--fg-dim)';
      keyHint.style.fontSize = '11px';
      posterHolder.append(keyHint);

      const meta = document.createElement('span');
      meta.className = 'meta';
      const title = document.createElement('div');
      title.className = 't';
      title.textContent = demo.title;
      const blurb = document.createElement('div');
      blurb.className = 'b';
      blurb.textContent = demo.blurb;
      const tags = document.createElement('div');
      tags.className = 'tags';
      for (const tag of demo.tags) {
        const chip = document.createElement('span');
        chip.textContent = tag;
        tags.append(chip);
      }
      meta.append(title, blurb, tags);
      card.append(posterHolder, meta);
      card.addEventListener('click', () => onOpen(demo.id));

      // poster: cached still + hover clip
      let posterPromise = this.posters.get(demo.id);
      if (!posterPromise) {
        posterPromise = loadOrCreatePoster(demo);
        this.posters.set(demo.id, posterPromise);
      }
      void posterPromise.then((poster) => {
        if (!poster) return;
        const media = document.createElement(poster.clipUrl ? 'video' : 'img') as
          | HTMLImageElement
          | HTMLVideoElement;
        media.className = 'poster';
        if (media instanceof HTMLVideoElement) {
          media.muted = true;
          media.loop = true;
          media.playsInline = true;
          media.poster = poster.stillUrl;
          media.preload = 'none';
          if (poster.clipUrl) {
            const source = document.createElement('source');
            source.src = poster.clipUrl;
            media.append(source);
          }
          card.addEventListener('pointerenter', () => void media.play().catch(() => undefined));
          card.addEventListener('pointerleave', () => media.pause());
        } else {
          media.src = poster.stillUrl;
          media.alt = demo.title;
        }
        posterHolder.replaceChildren(media);
      });

      grid.append(card);
    });

    this.root.append(lede, grid);
    parent.append(this.root);
  }

  show(): void {
    this.root.style.display = 'block';
  }

  hide(): void {
    this.root.style.display = 'none';
  }

  get isVisible(): boolean {
    return this.root.style.display !== 'none';
  }

  dispose(): void {
    this.root.remove();
  }
}
