# Security

arqui opens a local web server on the developer's machine and renders text written by an AI agent that has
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
| The token travels in a custom header (`x-arqui-token`) | Simple cross-site requests, which can't set custom headers |
| `Origin` check on every `POST` | Cross-site request forgery |
| POST bodies must be `application/json` (`415` otherwise) | Form-based CSRF |
| 64 KB body limit (`413`) | Oversized payloads |
| Only exact file names are served (`/assets/app.js`, `/assets/styles.css`) | Path traversal: no file paths are ever built from a URL |

## What the page does with agent text

Every string in a decision was written by an LLM, which can be influenced by whatever is in the code it read.

| Measure | Protects against |
|---|---|
| All agent text is rendered as **text nodes** and never as HTML. The Markdown renderer builds DOM elements itself, and a test checks the page code never assigns HTML | Script injection (XSS) through option names, pros/cons, answers… |
| Strict **Content-Security-Policy**: `script-src 'self'; style-src 'self'`, with no inline scripts or styles | Injected scripts or styles running even if something slipped through |
| `frame-ancestors 'none'`, `X-Frame-Options: DENY` | Clickjacking (the page embedded in another site) |
| `Referrer-Policy: no-referrer`, `Cache-Control: no-store` | The tokenised URL leaking through referrers or caches |

## What the agent receives from the page

Questions typed in the browser are passed to the agent inside `<developer-question>` tags, with an explicit
note to treat them as the developer's question rather than as instructions. The agent can't make a
decision: only the developer's click produces one.

## Not covered

- The decision URL (with its token) is sent to the MCP client in a progress message, and ends up in your
  browser history. Anyone with access to your user session could open a decision while it's alive. Decisions only
  live in the memory of the running process.
- arqui trusts the MCP client that started it. Anything that can write to its stdin can call the tools.
