// Smoke test for the page's languages (run after `npm run build`): the catalogs in ui/locales, the texts the UI
// asks for, and how a decision's language reaches the page.
// Usage: node scripts/smoke-i18n.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { createPending } from '../dist/store.js';
import { getOrigin, stopServer, uiLocale } from '../dist/http.js';
import { DecisionRequest } from '../dist/schema.js';

let failed = 0;
const check = (name, wrong) => {
  const list = Array.isArray(wrong) ? wrong : wrong ? [] : ['no'];
  console.log(`${list.length ? 'FAIL' : 'PASS'}  ${name}${list.length ? `  ${list.slice(0, 10).join(', ')}` : ''}`);
  if (list.length) failed++;
};
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const ls = (path) => readdirSync(new URL(`../${path}`, import.meta.url));

const en = JSON.parse(read('ui/locales/en.json'));
const keys = Object.keys(en);
const forms = (e) => (typeof e === 'string' ? [e] : Object.entries(e).flatMap(([k, v]) => (k === 'note' ? [] : [v])));
const holes = (text) => [...new Set(text.match(/\{\w+\}/g))].sort().join();

// ---------- the UI and en.json ----------
const code = ls('ui').filter((f) => f.endsWith('.js') && f !== 'i18n.js').map((f) => read(`ui/${f}`)).join('\n');
const html = ['index.html', 'dive.html'].map((f) => read(`ui/${f}`)).join('\n');
// Every quoted text that looks like a key of a known group, and the start of each key built with a ${value}.
const groups = new Set(keys.map((k) => k.split('.')[0]));
const literal = [
  ...[...code.matchAll(/'([a-z][\w-]*(?:\.[\w-]+)+)'/g)].map((m) => m[1]).filter((k) => groups.has(k.split('.')[0])),
  ...[...code.matchAll(/\btr\('([\w-]+)'/g)].map((m) => m[1]), // a key without a group: tr('today')
  ...[...code.matchAll(/\btr\([^()']*\? '([\w-]+)' :/g)].map((m) => m[1]),
];
const inHtml = [...html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map((m) => m[1]);
const used = new Set([...literal, ...inHtml]);
const built = [...new Set([...code.matchAll(/`([a-z][\w-]*(?:\.[\w-]+)*\.)\$\{/g)].map((m) => m[1])), 'server.'];
const i18nFns = [...read('ui/i18n.js').matchAll(/^export (?:const|(?:async )?function) (\w+) ?(?:= \(|\()/gm)].map((m) => m[1]);
check('every module imports the i18n functions it calls', ls('ui').filter((f) => f.endsWith('.js') && f !== 'i18n.js').flatMap((f) => {
  const text = read(`ui/${f}`);
  const imported = text.match(/import \{([^}]*)\} from '\.\/i18n\.js'/)?.[1].match(/\w+/g) ?? [];
  return i18nFns.filter((fn) => new RegExp(`(?<![\\w.])${fn}\\(`).test(text) && !imported.includes(fn)).map((fn) => `${f}: ${fn}`);
}));
check('every text the UI asks for is in en.json', [...used].filter((k) => !en[k]));
check('every text in en.json is used', keys.filter((k) => !used.has(k) && !built.some((b) => k.startsWith(b))));
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
check('the English in the HTML is the one in en.json', [
  ...[...html.matchAll(/<[^>]*\sdata-i18n="([^"]+)"[^>]*>([^<]*)</g)].filter(([, k, text]) => text !== en[k]?.text).map((m) => m[1]),
  ...[...html.matchAll(/<[^>]*\sdata-i18n-[^>]*>/g)].flatMap(([tag]) =>
    ['title', 'aria-label'].filter((a) => attr(tag, `data-i18n-${a}`) && attr(tag, a) !== en[attr(tag, `data-i18n-${a}`)]?.text).map((a) => attr(tag, `data-i18n-${a}`))
  ),
]);
const topics = [...code.match(/const HELP = \{([^}]*)\}/)[1].matchAll(/(\w+):/g)].map((m) => m[1]);
check('every help link has its text', topics.filter((k) => !en[`help.${k}`]));
check('every help link in use exists', [...code.matchAll(/helpLink\('(\w+)'\)/g)].map((m) => m[1]).filter((k) => !topics.includes(k)));
const server = ['store.ts', 'files.ts', 'http.ts'].map((f) => read(`src/${f}`)).join('\n');
check('server.* are errors the server sends', keys.filter((k) => k.startsWith('server.') && !server.includes(en[k].text)));

// ---------- each translation ----------
for (const file of ls('ui/locales').filter((f) => f !== 'en.json')) {
  const own = JSON.parse(read(`ui/locales/${file}`));
  check(`${file}: every text, and no others`, [...keys.filter((k) => !(k in own)), ...Object.keys(own).filter((k) => !(k in en))]);
  // {n} may be left out of a plural form ("one file")
  const all = (e) => holes(forms(e).join(' '));
  check(`${file}: the same {placeholders} as in English`, keys.filter((k) => k in own && all(own[k]) !== all(en[k])));
  check(`${file}: plural forms end in "other"`, Object.keys(own).filter((k) => typeof own[k] !== 'string' && !own[k].other));
  check(`${file}: no empty text`, Object.keys(own).filter((k) => forms(own[k]).some((t) => !t.trim())));
}

// ---------- a decision's language ----------
const payload = { projectRoot: process.cwd(), ...JSON.parse(read('examples/zustand-to-jotai.json')) };
const parse = (language) => DecisionRequest.safeParse({ ...payload, language });
check('a language code is accepted, in its canonical form', parse('ES-mx').data?.language === 'es-MX');
check('no language is fine', parse(undefined).success);
check('anything else is rejected', ['Spanish', 'es"><script>', '', 'e', 'es_MX'].filter((v) => parse(v).success));
check('es-MX uses es, an unknown language English', uiLocale('es-MX') === 'es' && uiLocale('xx-YY') === 'en' && uiLocale('en-GB') === 'en');

const origin = await getOrigin();
const page = async (language, path = '') => {
  const d = createPending(language ? parse(language).data : payload);
  return (await fetch(`${origin}/d/${d.id}${path}?t=${d.token}`)).text();
};
check('the page says its language and its catalog', (await page('es-MX')).includes('<html lang="es-MX" data-ui-lang="es">'));
check('a deep dive too', (await page('es', '/options/jotai')).includes('<html lang="es" data-ui-lang="es">'));
check('a language without a catalog: its code, with the page in English', (await page('fr')).includes('<html lang="fr" data-ui-lang="en">'));
check('no language: English', (await page()).includes('<html lang="en" data-ui-lang="en">'));
const catalog = await fetch(`${origin}/assets/locales/es.json`);
check('catalogs are served as JSON', catalog.ok && catalog.headers.get('content-type').startsWith('application/json') && !!(await catalog.json())['bar.confirm']);
check('only the catalogs that exist', (await fetch(`${origin}/assets/locales/xx.json`)).status === 404 && (await fetch(`${origin}/assets/constructor`)).status === 404);

stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exitCode = failed ? 1 : 0; // not exit(): fetch still holds its connections
