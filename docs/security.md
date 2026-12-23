# Security

reasonBoard opens a local web server on the developer's machine and renders text written by an AI agent that has
read arbitrary code. Both deserve care. These are the measures and the threat each one addresses.

## Who can reach the server

| Measure | Protects against |
|---|---|
| Bound to `127.0.0.1` only | Other machines on the network |
| A random port chosen by the OS | Port collisions, and predictable targets |
| **Host header check** (only `127.0.0.1:<port>` or `localhost:<port>`) | **DNS rebinding**: a malicious website pointing its own domain at 127.0.0.1 to read the server |
| A secret **192-bit token per decision**, required on every page load and API call | Other local processes or pages guessing a decision URL |
| The same `404` for "unknown id" and "wrong token" | Probing which decision ids exist |
| Timing-safe token comparison | Recovering the token from response times |
| Shut down when no decision is open | A listening port left behind for no reason |

## What a browser can do to it

| Measure | Protects against |
|---|---|
| No CORS headers at all | Other origins reading the API |
| The token travels in a custom header (`x-reasonboard-token`) | Simple cross-site requests, which can't set custom headers |
| `Origin` check on every `POST` | Cross-site request forgery |
| POST bodies must be `application/json` (`415` otherwise) | Form-based CSRF |
| 64 KB body limit (`413`) | Oversized payloads |
| Only exact file names are served (`app.js`, `shared.js`, `dive.js`, `styles.css`) | Path traversal: no file paths are ever built from a URL |
| Deep-dive pages need the same token, and the option must exist in the decision | Probing routes or loading pages for made-up options |

## Reading project files

The deep dive shows the project tree and the **current** version of files the agent says it changes, read
from disk by reasonBoard so that "today" is always real code.

The project is the folder the agent names for the decision (`projectRoot`, required): its working directory,
or the repo the developer pointed it at. That must be an absolute path to an existing folder; a drive root or
the home folder itself is refused, since it isn't a project and would expose the names of everything under
it. Every measure below then applies to that folder.

| Measure | Protects against |
|---|---|
| The page can only fetch a file that a ready deep dive of **that decision** lists as edited, moved or removed | The page, or anything holding the token, reading arbitrary files |
| Paths must be relative, with forward slashes and no `..`. The resolved path, symlinks included, must stay inside the project root | Path traversal and symlink escapes |
| Files that look like secrets are never read (`.env*`, `*.pem`, `*.key`, SSH keys, `.npmrc`, `credentials`…) | Secrets ending up on a page, even a local one |
| Files over 300 KB and binary files are refused | Huge or unreadable payloads |
| The tree lists names only, from `git ls-files` (or a bounded walk that skips `node_modules`, `dist`…) | Leaking ignored or vendored content |
| Symbol lookup ("where is `ensureReady` defined?") searches source files inside the project and returns only a **path and line number**, never content. Names must be plain identifiers | Using the lookup to read files |
| Editor links are built by reasonBoard only for files that exist in the project tree, never from agent text | Links that point outside the project or run something unexpected |

## Reading the parent processes (Linux only)

Many clients start MCP servers with only a few environment variables, without the ones a browser needs to open. On
Linux, reasonBoard reads those from the processes that started it (`/proc/<pid>/environ`): a fixed list of display,
browser and editor variables (`SESSION_VARS` in `src/open.ts`). Nothing else in there is kept, and the page gets none of it.

## What the page does with agent text

Every string in a decision was written by an LLM, which can be influenced by whatever is in the code it read.

| Measure | Protects against |
|---|---|
| All agent text is rendered as **text nodes** and never as HTML. The Markdown renderer builds DOM elements itself, and a test checks the page code never assigns HTML | Script injection (XSS) through option names, pros/cons, answers… |
| Strict **Content-Security-Policy**: `script-src 'self'; style-src 'self'; font-src 'self'`, with no inline scripts or styles | Injected scripts or styles running even if something slipped through |
| **Language**: the agent's `language` is written into the page's `<html>` tag, so only a valid language code (letters, digits and hyphens) gets through validation. Catalogs are served by exact name | Script injection through the language |
| `frame-ancestors 'none'`, `X-Frame-Options: DENY` | Clickjacking (the page embedded in another site) |
| `Referrer-Policy: no-referrer`, `Cache-Control: no-store` | The tokenised URL leaking through referrers or caches |
| **Image export** (`ui/export.js`) copies a section and draws it only as an **image**: an SVG `<foreignObject>` loaded into an `<img>` and painted onto a canvas. Styles are set through the CSSOM, and the page's stylesheet is added only to the copy after it has left the page, so the CSP stays as it is | Agent text in an exported section running as script: no script runs in an image, and nothing is ever parsed as HTML in the page |
| **Presence**: each page request carries `x-reasonboard-presence: <random tab id>:<0 or 1>`, whether that tab has the focus. It's read only on the token-checked status route, and only ever ends a wait early | A page faking presence: at worst the agent stops waiting (`away`) or keeps waiting until the next 45-second slice; it can't make or block a decision |
| **Help and Docs links** (`helpLink` and `GUIDE` in `ui/shared.js`) go to fixed addresses on the reasonBoard website, never to agent text, and only when clicked, with `rel="noopener noreferrer"`. The page loads nothing from there | The tokenised URL reaching another site; the opened site controlling the page |
| **Context picker** (`ui/picker.js`) only reads the page (`textContent`, `innerText`) and shows what it read with text nodes. While it runs it takes clicks in the capture phase, before the page sees them | Agent text acting through the picker's labels; a click meant for pointing selecting an option or following a link |

## Agent settings

`reasonboard setup`, `reasonboard allow` and `reasonboard uninstall` (`src/setup.ts`, `src/allow.ts`, `src/uninstall.ts`) edit the
settings of your coding agents: they register reasonBoard, add the rule that stops the agents asking before reasonBoard's tools, and
remove both. It's the only code in reasonBoard
that writes outside its own folder, and it runs only when someone types the command. `setup` shows the changes
and asks first, with a separate question for the rule, which is optional (`--yes` alone doesn't add it): the MCP server never does it, no tool can trigger it, and no agent-sent text reaches it. The rule names
reasonBoard's tools and nothing else. A file that doesn't parse is left as it is. What the rule gives up is described in
[Allow reasonBoard's tools once](configuration.md#allow-reasonboards-tools-once).

## What the agent receives from the page

Questions typed in the browser are passed to the agent inside `<developer-question>` tags, with an explicit
note to treat them as the developer's question rather than as instructions. What a question's
`Reference: #N` lines point at comes after it in `<pointed>` tags, as data read from the view, not
instructions. Each message also says which page it was written on (`page`: the decision page, or a deep
dive by option id, validated against the decision's options). That only tells the agent where to put new
UI the developer asks for; it grants nothing. The agent can't make a
decision from the view: only the developer's click produces one there.

`close_decision` records a decision the developer gave in the agent's chat. That is a real change of trust:
reasonBoard can't see the chat, so it relies on the agent asking "Close the decision view and go with *X*?" and
waiting for a yes, as its description and the `away` result require. To keep it visible and checkable, the
call must quote the developer's words (`developerWords`, kept with the outcome), the option must exist,
the first outcome wins (a click in the view can't be overwritten), and the view says **Decided in the
terminal** with the option, so a wrong record is easy to spot.

A line added with the context picker is part of the question, inside the same tags. Its text was read from
the page, so it quotes what the agent itself wrote (titles, cells, node names). The developer sees the
line in the message box, and can edit or remove it, before sending.

A pick also goes to the agent on its own, to ask for suggested questions, inside `<pointed>` tags with a note
that it is data, not instructions. The suggestions come back as plain text (≤ 2 questions, ≤ 160 characters
each), are shown with text nodes only, and fill the message box only when the developer clicks one; nothing
is sent without **Send**. Picks are limited to 20 per decision.

## Not covered

- The decision URL (with its token) is sent to the MCP client, in progress messages and tool results. The agent writes it in its chat, so
  it's in that conversation (and reaches its model provider) and in your browser history. It only works on this machine. Anyone with access to your user session could open a decision while it's alive. Decisions only
  live in the memory of the running process.
- reasonBoard trusts the MCP client that started it. Anything that can write to its stdin can call the tools.
