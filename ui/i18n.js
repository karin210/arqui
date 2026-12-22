// reasonBoard page language. The agent says which language it wrote the decision in (`language` in
// request_decision); the server puts it on <html lang>, and in data-ui-lang the catalog this page's own text
// comes from: ui/locales/<code>.json, or English when there is none for that language.
// en.json is the source: each text with a note for whoever translates it. This module waits for the catalogs
// before the page's other modules run (top-level await), so they can use tr() anywhere, constants included.
const root = document.documentElement;

/** The language the agent wrote in: for numbers, whatever the catalog. */
export const pageLang = root.lang || 'en';
/** The language of the page's own text: a catalog in ui/locales. */
export const uiLang = root.dataset.uiLang || 'en';

const load = async (code) => {
  try {
    const r = await fetch(`/assets/locales/${code}.json`);
    return r.ok ? await r.json() : {};
  } catch {
    return {}; // the other catalog, or the keys, stand in
  }
};
const [english, own] = await Promise.all([load('en'), uiLang === 'en' ? {} : load(uiLang)]);

// An entry is a text, { text, note }, or { one, other } (by Intl.PluralRules categories) when it depends on {n}.
function find(key, vars) {
  const [entry, code] = own[key] !== undefined ? [own[key], uiLang] : [english[key], 'en'];
  if (entry === undefined || typeof entry === 'string') return entry ?? key;
  return entry.text ?? entry[new Intl.PluralRules(code).select(vars.n)] ?? entry.other;
}

/** The text for `key` in the page's language, its {placeholders} filled in. */
export const tr = (key, vars = {}) => find(key, vars).replace(/\{(\w+)\}/g, (all, name) => String(vars[name] ?? all));

/** The same with elements for some placeholders: the pieces, for h() to append (text nodes, never HTML). */
export const rich = (key, vars) => find(key, vars).split(/\{(\w+)\}/).map((piece, i) => (i % 2 ? vars[piece] ?? '' : piece));

/** A word of the agent's that means something to the page ("external", "user"): translated when `key` exists, else as it came. */
export const trWord = (key, text) => (english[key] === undefined ? text : tr(key));

/** An error the server sent: translated when the page knows it, else as it came. */
export function serverText(message) {
  const text = String(message);
  const key = `server.${text.replace(/\s*\(.*\)$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return trWord(key, text);
}

// The text written in the HTML itself: data-i18n for the content, data-i18n-<attribute> for an attribute.
// The English stays in the HTML as what it says (scripts/smoke-i18n.mjs checks it matches en.json).
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = tr(el.dataset.i18n);
for (const attr of ['title', 'aria-label'])
  for (const el of document.querySelectorAll(`[data-i18n-${attr}]`)) el.setAttribute(attr, tr(el.getAttribute(`data-i18n-${attr}`)));
