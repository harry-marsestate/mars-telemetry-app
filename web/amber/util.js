// Small shared helpers for the Amber modules.
export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Browser storage can be missing or throw (private windows, blocked site data).
export function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
export function safeSet(k, v) { try { localStorage.setItem(k, v); } catch { /* per-viewer convenience only */ } }
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// An Amber section: number + title + optional badge, then a body. Numbers are
// filled in by numberSections() from the visible order (owner rule 1.3).
export function section(id, title, { badge = '', cls = '' } = {}) {
  const s = document.createElement('section');
  s.className = `amb-sect ${cls}`.trim();
  s.id = id;
  s.setAttribute('aria-labelledby', id + '-ttl');
  s.innerHTML = `<div class="amb-sect-hd"><h2 id="${id}-ttl"><span class="amb-sect-n"></span><span class="amb-sect-t">${esc(title)}</span></h2><div class="amb-sect-tools">${badge}</div></div><div class="amb-sect-body"></div>`;
  return s;
}
export const sectionBody = (s) => s.querySelector('.amb-sect-body');
export function numberSections(root) {
  let n = 0;
  $$('.amb-sect', root).forEach((s) => {
    const visible = s.isConnected && !s.closest('[hidden]') && getComputedStyle(s).display !== 'none';
    const slot = s.querySelector('.amb-sect-n');
    if (!slot) return;
    if (visible) slot.textContent = String(++n).padStart(2, '0') + ' / ';
    else slot.textContent = '';
  });
}
// Pacific calendar date parts for "today" on the engine's clock (appNow honours ?test_now).
export function pacificYMD(d) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const g = (t) => Number(p.find((x) => x.type === t).value);
  return [g('year'), g('month'), g('day')];
}
export const utcDay = (y, m, d) => Date.UTC(y, m - 1, d);
export const DAY = 864e5;
export const fmtDate = (ms, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...opts }).format(ms);
