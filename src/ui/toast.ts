/** Minimal transient toast (quality step-downs, permission denials, etc.). */

let active: HTMLDivElement | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

export function showToast(message: string, ms = 2600): void {
  if (active) {
    active.remove();
    active = null;
  }
  if (timer !== null) clearTimeout(timer);
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  document.body.append(el);
  active = el;
  timer = setTimeout(() => {
    el.remove();
    if (active === el) active = null;
    timer = null;
  }, ms);
}
