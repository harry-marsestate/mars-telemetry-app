// The mockup's access screen, driven through the engine's own sign-in flows:
// the static markup in index.html carries the engine's element IDs, so every
// Supabase call is the engine's. Amber only switches the mockup's modes
// (sign in / create account / reset / mailing list) and adds the six-box code.
// Reset password: classic asks with window.prompt/alert; Amber uses the
// mockup's reset form and makes the identical call, resetPasswordForEmail(email).
import { $, $$ } from './util.js';
import { markFreshSignIn } from './startup.js';
import { bindSignupConsent } from './consent.js';

const show = (el, on) => { if (el) el.hidden = !on; };
// The mockup's command line: "> <text>" then the cursor; only the text node changes.
function setCmd(text) { const row = $('#amb-access-cmd'), t = [...row.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()); if (t) t.textContent = ' ' + text; }
let mode = 'signin';
function applyMode(m) {
  mode = m;
  const signin = m === 'signin', signup = m === 'signup', reset = m === 'reset', mailing = m === 'mailing';
  setCmd(signup ? 'create account' : reset ? 'reset password' : mailing ? 'mailing list access' : 'sign in');
  show($('#amb-access-back'), signup || reset);
  show($('#auth-form'), signin || signup);
  show($('#amb-names'), signup);
  show($('#amb-pw2'), signup);
  show($('#amb-forgot'), signin);
  show($('#amb-reset-form'), reset);
  show($('#auth-divider'), signin); show($('#amb-providers'), signin); show($('#amb-register'), signin);
  show($('#amb-consent'), signup);
  if (!signup && $('#auth-consent')) $('#auth-consent').checked = false; // unchecked by default, every time the form opens
  window.AMBER_CONSENT_SYNC?.();
  if (!reset) show($('#amb-reset-status'), false);
}

function submitLabel() {
  const b = $('#auth-submit'); if (!b) return;
  // The engine writes "Sign in" / "Sign up"; the mockup's copy is "Create account" and a trailing arrow.
  const raw = b.firstChild?.nodeType === 3 ? b.firstChild.textContent : b.textContent;
  const label = raw.replace('→', '').trim() === 'Sign up' ? 'Create account' : raw.replace('→', '').trim();
  if (b.querySelector('span') && b.firstChild?.textContent === label) return;
  b.innerHTML = `${label}<span aria-hidden="true">→</span>`;
}

export function bindSignin() {
  new MutationObserver(submitLabel).observe($('#auth-submit'), { childList: true, characterData: true, subtree: true });
  submitLabel();
  $('#amb-create').addEventListener('click', () => { $('#auth-tab-signup').click(); applyMode('signup'); $('#auth-first-name').focus(); });
  $('#amb-access-back').addEventListener('click', () => { $('#auth-tab-signin').click(); applyMode('signin'); $('#auth-email').focus(); });
  $('#amb-forgot').addEventListener('click', () => { const typed = $('#auth-email').value.trim(); applyMode('reset'); if (typed) $('#amb-reset-email').value = typed; $('#amb-reset-email').focus(); });
  $('#amb-reset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#amb-reset-email').value.trim(), status = $('#amb-reset-status');
    if (!email) { $('#amb-reset-email').focus(); return; }
    clearAuthError();
    try {
      const { error } = await sb.auth.resetPasswordForEmail(email); // the same call as classic
      if (error) throw error;
      status.textContent = `Password reset link sent to ${email}.`;
    } catch (err) { status.textContent = friendlyAuthError(err); }
    status.hidden = false;
  });
  // Mailing list: the engine shows/hides its own parts; Amber follows for its extras.
  new MutationObserver(() => { const open = $('#auth-ml').style.display !== 'none'; if (open && mode !== 'mailing') applyMode('mailing'); else if (!open && mode === 'mailing') applyMode('signin'); }).observe($('#auth-ml'), { attributes: true, attributeFilter: ['style'] });
  // The engine resets to sign-in mode whenever the sign-in screen opens.
  new MutationObserver(() => { if ($('#auth-view').classList.contains('on') && $('#auth-tab-signin').classList.contains('on') && mode === 'signup') applyMode('signin'); }).observe($('#auth-tab-signin'), { attributes: true, attributeFilter: ['class'] });
  // Show / hide password (the mockup's control).
  $$('.access-reveal').forEach((b) => b.addEventListener('click', () => { const i = document.getElementById(b.dataset.reveal), s = i.type === 'password'; i.type = s ? 'text' : 'password'; b.textContent = s ? 'Hide' : 'Show'; b.setAttribute('aria-label', s ? 'Hide password' : 'Show password'); b.setAttribute('aria-pressed', String(s)); }));
  // A sign-in started here is "fresh" (the startup screen may play); a restore is not.
  $('#auth-form').addEventListener('submit', () => { if (mode === 'signin') markFreshSignIn(); }, true);
  $('#auth-ml-code-form').addEventListener('submit', markFreshSignIn, true);
  $('#auth-google').addEventListener('click', markFreshSignIn, true);
  $$('input[data-amb-otp]').forEach(otp);
  bindSignupConsent(() => mode === 'signup');
  applyMode('signin');
}

/* Six-box one-time code bound to the engine's real input (#auth-ml-code,
   #setpw-nonce): paste or autofill into any box fills all six; the engine
   reads, clears and submits the real input exactly as before. */
function otp(input) {
  const wrap = document.createElement('div');
  wrap.className = 'amb-otp'; wrap.setAttribute('role', 'group'); wrap.setAttribute('aria-label', input.getAttribute('aria-label') || 'Code');
  const boxes = Array.from({ length: 6 }, (_, i) => { const b = document.createElement('input'); b.type = 'text'; b.inputMode = 'numeric'; b.maxLength = 6; b.className = 'amb-otp-box'; b.autocomplete = i === 0 ? 'one-time-code' : 'off'; b.setAttribute('aria-label', `Digit ${i + 1} of 6`); wrap.appendChild(b); return b; });
  input.classList.add('amb-otp-real'); input.tabIndex = -1; input.setAttribute('aria-hidden', 'true');
  input.after(wrap);
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const paint = (v) => boxes.forEach((b, i) => { b.value = v[i] || ''; });
  Object.defineProperty(input, 'value', { get() { return proto.get.call(this); }, set(v) { proto.set.call(this, v); paint(String(v ?? '')); } });
  const commit = () => { proto.set.call(input, boxes.map((b) => b.value).join('').replace(/\D/g, '').slice(0, 6)); input.dispatchEvent(new Event('input', { bubbles: true })); };
  const fill = (from, digits) => { digits.split('').forEach((d, k) => { if (boxes[from + k]) boxes[from + k].value = d; }); commit(); boxes[Math.min(from + digits.length, 5)].focus(); };
  boxes.forEach((b, i) => {
    b.addEventListener('input', () => { const d = b.value.replace(/\D/g, ''); if (d.length > 1) { b.value = ''; fill(i, d.slice(0, 6 - i)); return; } b.value = d; commit(); if (d && i < 5) boxes[i + 1].focus(); });
    b.addEventListener('keydown', (e) => { if (e.key === 'Backspace' && !b.value && i > 0) { boxes[i - 1].focus(); boxes[i - 1].value = ''; commit(); e.preventDefault(); } else if (e.key === 'ArrowLeft' && i > 0) boxes[i - 1].focus(); else if (e.key === 'ArrowRight' && i < 5) boxes[i + 1].focus(); else if (e.key === 'Enter') input.form?.requestSubmit(); });
    b.addEventListener('paste', (e) => { const d = (e.clipboardData?.getData('text') || '').replace(/\D/g, ''); if (!d) return; e.preventDefault(); fill(i, d.slice(0, 6 - i)); });
  });
  const field = input.closest('.access-field');
  const vis = () => { const off = input.style.display === 'none'; wrap.style.display = off ? 'none' : ''; if (field && field.id === 'amb-nonce-field') field.hidden = off; };
  new MutationObserver(vis).observe(input, { attributes: true, attributeFilter: ['style'] });
  vis();
  input.addEventListener('focus', () => boxes[Math.min(input.value.length, 5)].focus());
  paint(input.value);
}
