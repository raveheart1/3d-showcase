/**
 * Drag-and-drop of local audio files onto the canvas. Shows an overlay while
 * dragging; the dropped file goes to the shared AudioService (never fetched).
 */
import type { AudioService } from '../core/audio';
import { showToast } from './toast';

export function installAudioDrop(
  target: HTMLElement,
  audio: AudioService,
  signal: AbortSignal,
): void {
  let depth = 0;
  let overlay: HTMLDivElement | null = null;

  const showOverlay = () => {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'dropzone';
    overlay.textContent = 'drop audio file';
    target.append(overlay);
  };
  const hideOverlay = () => {
    overlay?.remove();
    overlay = null;
  };

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

  window.addEventListener(
    'dragenter',
    (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      showOverlay();
    },
    { signal },
  );
  window.addEventListener(
    'dragover',
    (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    },
    { signal },
  );
  window.addEventListener(
    'dragleave',
    (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) hideOverlay();
    },
    { signal },
  );
  window.addEventListener(
    'drop',
    (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      hideOverlay();
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      if (!/^audio\//.test(file.type) && !/\.(mp3|wav|ogg|flac|m4a)$/i.test(file.name)) {
        showToast('not an audio file');
        return;
      }
      void audio.playFile(file).then((ok) => {
        showToast(ok ? `playing ${file.name}` : 'could not play that file');
      });
    },
    { signal },
  );
}
