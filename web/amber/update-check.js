// A tab left open keeps running the code it loaded, however the server caches it (every
// asset is revalidated on load: max-age=0, must-revalidate). After a deploy such a tab
// looks live (the 5-minute data refresh keeps going) but draws with old code. This notices
// a deploy and offers a reload: it compares the ETags of the page's own Amber files
// (HEAD, no-store) with those first seen, when the tab comes back into view and every 30
// minutes. Nothing reloads by itself (a half-typed question is never lost).
const files = () => [...new Set(['/', ...performance.getEntriesByType('resource').map((e) => new URL(e.name)).filter((u) => u.origin === location.origin && u.pathname.startsWith('/amber/') && /\.(js|css)$/.test(u.pathname)).map((u) => u.pathname)])];
async function tags() {
  const out = {};
  await Promise.all(files().map(async (p) => { try { const r = await fetch(p, { method: 'HEAD', cache: 'no-store' }); const t = r.ok && r.headers.get('etag'); if (t) out[p] = t; } catch { /* offline: try later */ } }));
  return out;
}
let base = null, shown = false, busy = false;
export const changedFiles = (a, b) => Object.keys(b).filter((p) => a[p] && a[p] !== b[p]);
// Shown only to a signed-in user looking at the page: never on the sign-in screen (a reload
// there loses nothing, and the next sign-in loads the new code anyway).
export const shouldShow = ({ changed, signInShown, hidden }) => changed.length > 0 && !signInShown && !hidden;
const signInShown = () => { const f = document.querySelector('#auth-email'); return !!f && f.getClientRects().length > 0; };
async function check() {
  if (shown || busy || document.hidden || signInShown()) return;
  busy = true;
  try {
    const now = await tags();
    if (!base) { base = now; return; }
    if (shouldShow({ changed: changedFiles(base, now), signInShown: signInShown(), hidden: document.hidden })) show();
  } finally { busy = false; }
}
function show() {
  shown = true;
  const bar = document.createElement('div');
  bar.className = 'amb-update'; bar.setAttribute('role', 'status');
  bar.innerHTML = '<span>Mars Telemetry has been updated.</span><button type="button">Reload</button>';
  bar.querySelector('button').onclick = () => location.reload();
  document.body.appendChild(bar);
  // Signed out later (sign-out, expired session): the banner goes with the dashboard.
  new MutationObserver(() => { if (signInShown()) bar.remove(); }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
}
export function startUpdateCheck() {
  setTimeout(check, 20_000); // the baseline, once the page has loaded its files
  setInterval(check, 30 * 60_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  window.__amberUpdate = { check, base: () => base };
}
