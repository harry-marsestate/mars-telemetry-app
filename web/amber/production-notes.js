// Owner-stated production facts (public.vintage_production_notes, migration
// 20261130120000): the note for a vintage in which a wine was NOT made, e.g. 2025:
// "We did not produce a 2025 Estate Cabernet Sauvignon because of the Pickett Fire."
// (A 2025 Chardonnay was made: never "no 2025 vintage".)
// Read once after sign-in through the engine's client (RLS: operators and customers).
// The note never disappears: until the read lands, if it fails, or if it has no row for
// a vintage, the built-in sentence (content.js HARVEST_GAP_NOTES) is shown instead.
import { HARVEST_GAP_NOTES } from './content.js';
import { esc } from './util.js';

let fromDb = null, loading = false;
export function loadProductionNotes(onLoad) {
  if (fromDb || loading || typeof sb === 'undefined') return;
  loading = true;
  Promise.resolve(sb.from('vintage_production_notes').select('vintage,varietal,produced,note').eq('produced', false).order('vintage').order('varietal'))
    .then(({ data, error }) => {
      if (error) throw error;
      const m = new Map();
      for (const r of data || []) if (r.note) m.set(r.vintage, [...(m.get(r.vintage) || []), r.note]);
      fromDb = m; onLoad?.();
    })
    .catch((e) => console.warn('vintage production notes (showing the built-in text)', e?.message || e))
    .finally(() => { loading = false; });
}
// [{ vintage, text, source: 'db' | 'builtin' }] for the given vintages, oldest first.
export function productionNotes(vintages) {
  return [...new Set(vintages.map(Number))].sort((a, b) => a - b).flatMap((v) => {
    const db = fromDb?.get(v);
    if (db?.length) return db.map((text) => ({ vintage: v, text, source: 'db' }));
    return HARVEST_GAP_NOTES[v] ? [{ vintage: v, text: HARVEST_GAP_NOTES[v], source: 'builtin' }] : [];
  });
}
export const productionNoteHtml = (vintages, cls) => productionNotes(vintages).map((n) => `<p class="${cls}" role="note" data-vintage-gap="${n.vintage}" data-note-source="${n.source}">${esc(n.text)}</p>`).join('');
