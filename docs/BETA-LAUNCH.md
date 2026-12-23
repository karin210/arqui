# Beta launch checklist

What's left before reasonBoard can ship as a public beta. It must work on Linux, macOS and Windows, and for
projects in any programming language or tooling (reasonBoard is TypeScript, but only Node is needed to run it).

**Minimum for the beta:** steps 1, 2, 6, and a quick pass of step 3 on a Mac and a Linux machine (or in CI).
Steps 4, 5 and 7 can follow during the beta.

## 1. Installable with one command (the main blocker)

- [ ] **Publish to npm**, so every client starts it with `npx -y reasonboard`: nobody clones or builds anything.
      Publish with `npm publish --tag latest`: npm asks for a tag on a prerelease version, and `npx reasonboard`
      installs whatever `latest` points to.
- [x] **Fix `package.json`:**
  - [x] add `"files": ["dist", "ui"]` (the page files must ship with the package);
  - [x] add `"engines": { "node": ">=20" }`;
  - [x] add a `prepublishOnly` script that runs the build;
  - [x] add the `repository` and `author` fields;
  - [x] remove `"main": "index.js"` (it points to a file that doesn't exist);
  - [x] set `"version": "0.1.0-beta.1"`.
  - The shebang in `src/index.ts` is already there.
- [x] **Check the package name** on npm: `reasonboard` is free (checked December 2026). The product is written reasonBoard;
  the package, command, MCP server id and settings use `reasonboard` (npm names are lowercase).
- **Node 20+ is the only requirement for users**, whatever language their project is in: it's just the
  runtime for the server, and most developers have it. Later, if needed: single-file binaries per OS
  (Node SEA or `bun build --compile`) on GitHub Releases, for users without Node. Not needed for the beta.

## 2. Install docs per client, using `npx`

- [x] Make `npx reasonboard setup` the main instruction (`docs/README.md`, `docs/configuration.md`). Run from npx, it
      registers `npx -y <package name>`. It works only once the package is published (step 1).
- [x] Snippets for Claude Code, Codex, OpenCode and Antigravity.
- [x] Snippets for Cursor, VS Code and Windsurf. Written from their documentation, not tried in the clients yet.
- [x] A root `README.md`, which GitHub and npm show; `docs/README.md` stays as the full overview.

## 3. Works on macOS and Linux

- [ ] **CI** (`.github/workflows/test.yml`): the tests and an install of the packed package, on Ubuntu, macOS and Windows with
      Node 20 and 22, and on Alpine, Debian and Fedora. Written; check that its first run passes.
- [x] **WSL:** the tests pass on Ubuntu with Node 20 and 22, and the page opens in the Windows browser.
- [x] **Clients that pass few environment variables** (the MCP SDK's default): on Linux, the display and the editor are
      read from the parent processes.
- [x] `projectRoot`: the home folder check ignores case only on Windows and macOS.
- [x] Remote and headless machines: documented in `docs/configuration.md`.
- [ ] **By hand, on a Mac and on a Linux desktop** (after the launch; the README lists it as a known limitation):
  - [ ] the browser opens;
  - [ ] a project file link opens the editor at the right line;
  - [ ] the editor is detected when the agent runs in its terminal.
- [ ] Later: editor links from WSL to an editor on Windows.

## 4. Language-neutral checks

- [ ] Folders skipped when listing a project: add common build and tool folders from other ecosystems
      (`bin/` and `obj/` for .NET, `.gradle`, `Pods`, `.dart_tool`, `vendor/bundle`).
- [ ] Symbol lookup already covers about 20 languages: test it on a Python, a Go and a Java repo.
- [ ] Add one or two examples outside JavaScript (e.g. a Postgres vs Mongo choice, or a Go service split).
      The current examples are JS-only; they're only used in the docs and the preview, but they show reasonBoard
      is language-neutral.

## 5. Test with real agents

- [ ] Run one real decision end to end in Claude Code, Codex, OpenCode and Antigravity.
- [ ] Check that the agent:
  - [ ] opens the view by itself when its answer compares engineering paths;
  - [ ] passes `projectRoot`;
  - [ ] sends deep dives in parts;
  - [ ] puts UI on demand on the right page.
- [ ] Run `reasonboard setup` and check in each agent that the view opens and no permission prompt appears. So far only
      Antigravity CLI's rule has been checked in the agent itself; the others follow each agent's documentation.
- [ ] Codex: check the 60-second tool timeout. Antigravity: check the `"eager": true` setting.

## 6. Clean up before release

- [x] Remove the "(ADR generation arrives in the next step.)" line from the tool result. ADRs came
      later: the agent writes them (`src/record.ts`).
- [x] Delete the stray `request_decision_args.json` at the root.
- [x] Add a `LICENSE` file (ISC).
- [x] Add a `CHANGELOG`. Set the date of 0.1.0-beta.1 when it is released.
- [x] Add a "known limitations" section (root `README.md`).
- [ ] `dev` is ahead of `main`: merge, tag `v0.1.0-beta.1`, create a GitHub release, publish
      to npm.

## 7. Feedback

- [ ] GitHub issue templates: bug report, harness compatibility.
- [x] A short "how to report" note in the README.
