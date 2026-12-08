// Terms of Use and Privacy Policy consent (request from Operator B; owner
// decision 2026-11-22; docs/SECURITY.md "Terms and Privacy consent").
//
// 1. Sign-up form: a required checkbox, unchecked by default, directly above
//    Create account: "I agree to the Terms of Use and the Privacy Policy." The
//    button stays disabled until it is ticked. The accepted versions and hashes
//    (public.legal_documents) go in the sign-up metadata; the database records
//    them with its own time (record_signup_consent trigger) only if they match
//    the current documents.
// 2. Acceptance step: after ANY sign-in (email, code, Google), before the
//    profile, role or any data is read (engine patch consent-gate), a user who
//    has not accepted every current document sees a full-screen step with the
//    same checkbox. Accept -> record_consent() (server stamps user, time and
//    method); decline -> signed out. The server enforces the same rule:
//    without consent current_role_name() is 'pending', so no data is readable.
// Links open in a new tab so nothing typed is lost.
import { esc } from './util.js';

export const LABEL_HTML = 'I agree to the <a href="/terms" target="_blank" rel="noopener">Terms of Use</a> and the <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.';
let current = null; // [{document, version, sha256}] from /legal/current.json
export async function loadCurrent() {
  if (current) return current;
  const r = await fetch('/legal/current.json', { cache: 'no-cache', credentials: 'omit' });
  if (!r.ok) throw new Error(`/legal/current.json: HTTP ${r.status}`);
  const docs = await r.json();
  if (!Array.isArray(docs) || !docs.length || !docs.every((d) => d && typeof d.document === 'string' && typeof d.version === 'string' && /^[0-9a-f]{64}$/.test(d.sha256 || ''))) throw new Error('/legal/current.json: unexpected content');
  current = docs;
  return current;
}
// Sign-up metadata: consent_<document>_version / _sha256 for each current document.
export function consentMetadata(docs) {
  return Object.fromEntries((docs || []).flatMap((d) => [[`consent_${d.document}_version`, d.version], [`consent_${d.document}_sha256`, d.sha256]]));
}

/* ---- 1. sign-up form --------------------------------------------------------- */
export function bindSignupConsent(isSignup) {
  const box = document.querySelector('#auth-consent'), btn = document.querySelector('#auth-submit');
  if (!box || !btn) return;
  loadCurrent().catch((e) => console.warn('legal versions', e?.message));
  const sync = () => {
    const hold = isSignup() && !box.checked;
    if (hold) { btn.dataset.ambConsentHeld = '1'; if (!btn.disabled) btn.disabled = true; }
    else if (btn.dataset.ambConsentHeld === '1') { btn.dataset.ambConsentHeld = ''; btn.disabled = false; }
  };
  box.addEventListener('change', sync);
  // The engine re-enables the button after each attempt: keep it disabled while the box is unticked.
  new MutationObserver(sync).observe(btn, { attributes: true, attributeFilter: ['disabled'] });
  // And refuse a submit without the box, whatever the button state.
  document.querySelector('#auth-form').addEventListener('submit', (e) => {
    if (isSignup() && !box.checked) { e.preventDefault(); e.stopImmediatePropagation(); box.focus(); }
  }, true);
  // The engine's own signUp call, with the accepted versions added to its metadata.
  const signUp = sb.auth.signUp.bind(sb.auth);
  sb.auth.signUp = async (args) => {
    if (!box.checked) return { data: {}, error: new Error('Tick “I agree to the Terms of Use and the Privacy Policy.” to create an account.') };
    let docs;
    try { docs = await loadCurrent(); } catch { return { data: {}, error: new Error('Could not load the Terms of Use and Privacy Policy. Please try again.') }; }
    return signUp({ ...args, options: { ...(args?.options || {}), data: { ...(args?.options?.data || {}), ...consentMetadata(docs) } } });
  };
  window.AMBER_CONSENT_SYNC = sync;
  sync();
}

/* ---- 2. the acceptance step ------------------------------------------------------- */
let open = null; // one step at a time, whatever calls runSessionGate
function stepMarkup(previously, google) {
  const why = previously ? 'The Terms of Use or the Privacy Policy have changed since you last accepted them. Please read and accept the current versions to continue.'
    : google ? 'To finish signing in with Google, please read and accept the Terms of Use and the Privacy Policy.'
    : 'Please read and accept the Terms of Use and the Privacy Policy to continue.';
  return `<main class="access-screen amb-consent-step" role="dialog" aria-modal="true" aria-labelledby="amb-consent-title"><section class="access-panel"><span class="eyebrow">MARS TELEMETRY</span><h1 id="amb-consent-title">Terms of Use and Privacy Policy</h1><p class="amb-consent-why">${esc(why)}</p><p class="amb-consent-links"><a href="/terms" target="_blank" rel="noopener">Terms of Use ↗</a><a href="/privacy" target="_blank" rel="noopener">Privacy Policy ↗</a></p><label class="amb-consent-box"><input type="checkbox" id="amb-gate-consent"><span>${LABEL_HTML}</span></label><p class="access-status amb-err" id="amb-gate-err" role="alert"></p><div class="amb-consent-actions"><button type="button" class="access-submit" id="amb-gate-accept" disabled>Continue<span aria-hidden="true">→</span></button><button type="button" class="access-back" id="amb-gate-decline">Decline and sign out</button></div></section></main>`;
}
// consent_status(), or null when it fails (error, missing function, network): the caller then fails closed.
async function status() {
  try { const { data, error } = await sb.rpc('consent_status'); if (error || !data || typeof data.current !== 'boolean') return null; return data; } catch { return null; }
}
// Fails closed: when the acceptance state cannot be read, a full-screen "couldn't check" step with
// Retry and Sign out; never a blank screen, never the dashboard, never data.
function retryStep() {
  const root = document.createElement('div');
  root.innerHTML = `<main class="access-screen amb-consent-step amb-consent-retry" role="alertdialog" aria-modal="true" aria-labelledby="amb-consent-title" aria-describedby="amb-retry-msg"><section class="access-panel"><span class="eyebrow">MARS TELEMETRY</span><h1 id="amb-consent-title">Terms of Use and Privacy Policy</h1><p class="amb-consent-why" id="amb-retry-msg" role="alert">We couldn’t check whether you have accepted the Terms of Use and the Privacy Policy. Please retry.</p><div class="amb-consent-actions"><button type="button" class="access-submit" id="amb-gate-retry">Retry<span aria-hidden="true">→</span></button><button type="button" class="access-back" id="amb-gate-retry-signout">Sign out</button></div></section></main>`;
  const el = root.firstElementChild; document.body.appendChild(el); document.body.classList.add('amb-consent-on');
  el.querySelector('#amb-gate-retry').focus();
  return new Promise((resolve) => {
    const finish = (v) => { el.remove(); document.body.classList.remove('amb-consent-on'); resolve(v); };
    el.querySelector('#amb-gate-retry-signout').onclick = async () => { finish('signout'); await sb.auth.signOut(); };
    el.querySelector('#amb-gate-retry').onclick = async (e) => {
      e.target.disabled = true; const st = await status(); e.target.disabled = false;
      if (st) finish(st); else el.querySelector('#amb-retry-msg').textContent = 'Still couldn’t check. Please retry in a moment, or sign out.';
    };
  });
}
async function gate(session) {
  let st = await status();
  while (!st) { const r = await retryStep(); if (r === 'signout') return false; st = r; }
  if (st.current) return true;
  const google = (session?.user?.app_metadata?.provider || '') === 'google';
  const root = document.createElement('div'); root.innerHTML = stepMarkup(!!st?.previously, google);
  const el = root.firstElementChild; document.body.appendChild(el); document.body.classList.add('amb-consent-on');
  const box = el.querySelector('#amb-gate-consent'), accept = el.querySelector('#amb-gate-accept'), err = el.querySelector('#amb-gate-err');
  box.onchange = () => { accept.disabled = !box.checked; };
  box.focus();
  return new Promise((resolve) => {
    const done = (ok) => { el.remove(); document.body.classList.remove('amb-consent-on'); resolve(ok); };
    el.querySelector('#amb-gate-decline').onclick = async () => { done(false); await sb.auth.signOut(); };
    accept.onclick = async () => {
      if (!box.checked) return;
      accept.disabled = true; err.textContent = '';
      try {
        const docs = st?.documents?.length ? st.documents : await loadCurrent();
        const v = Object.fromEntries(docs.map((d) => [d.document, d.version]));
        const { data, error } = await sb.rpc('record_consent', { p_terms_version: v.terms, p_privacy_version: v.privacy });
        if (error) throw error;
        if (!data?.current) throw new Error('not recorded');
        done(true);
      } catch (e) {
        current = null;
        err.textContent = /current version/.test(e?.message || '') ? 'The documents were just updated. Reload the page to read the current versions.' : 'Could not record your acceptance. Please try again.';
        accept.disabled = !box.checked;
      }
    };
  });
}
export function installConsentGate() {
  window.AMBER_CONSENT_GATE = (session) => {
    if (!open) open = gate(session).finally(() => { open = null; });
    return open;
  };
}
