/**
 * Help overlay ('?'): keybindings, one paragraph on the algorithm behind the
 * current demo, and a pointer to the relevant source file.
 */
import type { Demo } from '../core/contract';

const KEYBINDINGS: [string, string][] = [
  ['1–9, 0', 'jump to demo N'],
  ['H', 'hide all UI'],
  ['F', 'fullscreen'],
  ['P', 'pause simulation (render continues)'],
  ['R', 'reset demo to defaults (seed preserved)'],
  ['Shift+R', 'new random seed'],
  ['S', 'screenshot PNG at 2×'],
  ['V', 'start/stop WebM recording'],
  [',', 'toggle perf HUD'],
  ['?', 'this help'],
  ['Esc', 'back to gallery'],
];

export class HelpOverlay {
  private root: HTMLDivElement | null = null;

  get isOpen(): boolean {
    return this.root !== null;
  }

  toggle(demo: Demo | null): void {
    if (this.root) {
      this.close();
      return;
    }
    const root = document.createElement('div');
    root.className = 'overlay';
    const sheet = document.createElement('div');
    sheet.className = 'sheet';

    const h = document.createElement('h2');
    h.textContent = 'help';
    sheet.append(h);

    const table = document.createElement('table');
    for (const [key, desc] of KEYBINDINGS) {
      const tr = document.createElement('tr');
      const tdK = document.createElement('td');
      tdK.textContent = key;
      const tdD = document.createElement('td');
      tdD.textContent = desc;
      tr.append(tdK, tdD);
      table.append(tr);
    }
    sheet.append(table);

    if (demo?.help) {
      const p = document.createElement('p');
      p.textContent = demo.help.description;
      sheet.append(p);
      const src = document.createElement('div');
      src.className = 'src';
      src.textContent = `source: ${demo.help.source}`;
      sheet.append(src);
    } else {
      const p = document.createElement('p');
      p.textContent =
        'Ten self-contained real-time graphics demos behind one shell. Every texture and mesh is generated in code; nothing is fetched.';
      sheet.append(p);
    }

    const close = document.createElement('p');
    close.textContent = 'esc / ? to close';
    close.style.color = 'var(--fg-dim)';
    sheet.append(close);

    root.append(sheet);
    root.addEventListener('pointerdown', (e) => {
      if (e.target === root) this.close();
    });
    document.body.append(root);
    this.root = root;
  }

  close(): void {
    this.root?.remove();
    this.root = null;
  }
}
