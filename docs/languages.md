# Languages

Write to your agent in Spanish and the whole view is in Spanish: what the agent wrote, and the page's own buttons,
labels and messages. This page explains how that works, and how to add a language.

| You write in | The agent's text | The page's own text |
|---|---|---|
| English | English | English |
| Spanish (`es`, or a region such as `es-MX`) | Spanish | Spanish |
| Any other language | That language | English, until someone [adds it](#adding-a-language) |

There is nothing to configure: the language belongs to each decision, not to your machine or browser.

## How it works

The text on a page comes from two places. The **agent** writes the content: title, context, options, answers, deep
dives. The **page** has its own text: "Confirm decision", "Your choice", "Agent connected". One field keeps both in the
same language:

1. The agent calls `request_decision` with [`language`](tools.md#request_decision), the code of the language the
   developer writes in, and writes the view in it. It's optional; without it, the page is in English.
2. The schema (`src/schema.ts`) only accepts a language code, and puts it in its standard form (`es-mx` becomes
   `es-MX`). A name such as "Spanish" is rejected, with a message that tells the agent what to send.
3. The server (`pageHtml` in `src/http.ts`) writes it into the page: `<html lang="es-MX" data-ui-lang="es">`. The first
   is the agent's language; the second is the catalog for the page's own text, picked by `uiLocale`: the exact code,
   then a more general one (`es-MX` → `es`), then English.
4. `ui/i18n.js` loads that catalog, and the English one behind it, before any other module of the page runs. A text
   missing from a translation shows in English.

Numbers follow the agent's language too ("2,5 MB" or "2.5 MB"). Times follow the browser.

### What stays the same in every language

- **`Reference: #3` lines** in the discussion: the server reads them as they are.
- **Rare technical errors** from the server. The ones you're likely to see are translated.
- **The terminal**: `reasonboard setup` and the logs are in English.
- **What the tools tell the agent** is in English; it answers you in your language.

### Words the page knows

A few words in the agent's data mean something to the page. Levels and changes (`low`, `added`) are fixed values, so the
agent can only send those, and the page shows them translated. Two fields are free text with special words: a diagram
box of kind `external` gets rounded corners, and a step by `user` a solid border (the others are dashed). The page translates those words
(and `module` and `system`), so the agent is told to send them in English. If it translates them itself, the
text is right but the style is lost.

## Why catalogs, and not the agent

The agent could translate the page's text for each decision. It doesn't, because:

- it would write thousands of extra tokens each time, and the page would open later;
- the wording would change from one decision to the next;
- a poor translation of **Confirm decision** or **Stop task** could make someone click the wrong one.

A catalog is translated once, can be reviewed, and costs nothing to show.

## The catalogs

`ui/locales/` has one JSON file per language. `en.json` is the source: each entry has its text and, where it helps, a
`note` for the translator, saying what it's for and how long it may be. The other files only have the texts.

```jsonc
// en.json
"bar.stop": { "text": "Stop task", "note": "Button: the agent stops the whole task, without a choice. Max ~20 characters" },
"bar.sent": { "text": "Decision sent: {option}" },
"files.count": { "one": "{n} file", "other": "{n} files" },

// es.json
"bar.stop": "Detener tarea",
"bar.sent": "Decisión enviada: {option}",
"files.count": { "one": "{n} archivo", "other": "{n} archivos" },
```

- **`{placeholders}`** are filled in by the page. Keep their names; move them wherever the sentence needs them.
- **Texts that count** have one form per plural category of the language
  ([`Intl.PluralRules`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules)),
  chosen by `{n}`. `other` is always needed. A translation may have forms where English has a single text.

## Adding a language

1. Create `ui/locales/<code>.json` (`pt.json`, or `pt-BR.json` for one region) with every key of `en.json`, as
   `"key": "text"`, without the notes.
2. Run `npm run build` and `npm test`. `scripts/smoke-i18n.mjs` lists missing or extra keys and placeholders that
   don't match.
3. Look at it with `npm run preview -- --lang=<code>`. The buttons that finish a decision matter most: check
   they're clear, and that they fit.
4. Add the language to the table at the top of this page and to the [README](../README.md#known-limitations).

There is nothing to register in the code: the server serves the catalogs it finds when it starts. Right-to-left languages
would also need work on the layout, which hasn't been done.

To have the preview's example and simulated answers in that language too, add `scripts/preview.<code>.json`, like
`scripts/preview.es.json`. It's optional: without it only the page's own text changes.

## Text in the code

New text in the UI goes in `en.json` **and in every other catalog**; the test fails otherwise. Ask for it with:

| Use | For |
|---|---|
| `tr('bar.sent', { option: name })` | A text |
| `rich('bar.paused', { continue: h('kbd', {}, …) })` | A text with elements in it: returns pieces for `h()`, always text nodes |
| `data-i18n="options.title"`, `data-i18n-title`, `data-i18n-aria-label` | Text and attributes in the HTML. The English stays there, and must match `en.json` |
| `trWord('kind.external', word)` | A word the agent sent that the page may know |
| `serverText(error)` | An error from the server. Its key is `server.` and the message with hyphens: `server.not-a-file` |

- Don't join pieces of a sentence in the code: their order changes between languages. Use one text with placeholders.
- Reuse a key only when the meaning is the same. "low" is *bajo* for a risk and *baja* for a likelihood, so they are two keys.

## Troubleshooting

| What you see | Why |
|---|---|
| The agent's text is in your language, the buttons are in English | There is no catalog for it yet, or the agent didn't send `language`. Ask it to "open it again with language es" |
| Everything is in English | The agent wrote in English. Ask for it in your language |
| The page didn't change after updating | The server loads its files when it starts: reconnect it (in Claude Code, `/mcp`) |
| A key such as `bar.stop` instead of a text | The key is missing from `en.json`: run `node scripts/smoke-i18n.mjs` |
