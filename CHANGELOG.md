# Changelog

## Unreleased

- **Why, if you like:** the decision bar has an optional text box for your reason, to the left of your choice.
- **Decision records (ADRs):** once you choose, the agent documents the decision in your project, following its conventions, or as a
  Markdown file in `docs/` if it has none. It builds the reasoning on what you wrote, without quoting you, and sums up the other criteria that weighed most.
- **Record decision:** a switch in the decision bar turns the record off for that decision, and folds the reason's box away.
- **Asks before building:** if your choice changes what the project has today, the agent asks in its chat before it starts.
- **Recommendation:** the agent's recommendation stands out in blue, as does the **Recommended** tag on its option.
- **Visuals that explain the choice:** the agent starts from what you need to understand to choose. For state managers, caching or events it
  leads with a data-flow graph per option, following the same action through each, instead of a snippet of the setup code.
- **Setup asks about permissions separately:** `reasonboard setup` first asks to register reasonBoard, then, as an optional question, to
  allow its tools, showing the exact rule and file for each agent. **Changed:** `--yes` now only registers; add `--allow` to allow the
  tools too.
- **`reasonboard uninstall`:** removes reasonBoard's registration and rules from your agents, after asking, and nothing else.

## 0.1.0-beta.3 (2026-12-22)

- **Link in the chat:** the agent writes the decision view's link in its chat as soon as it opens, so you can get back to
  the page if you close its tab.
- **Deep dives start sooner:** the page opens with the option's pros, cons and criteria scores, under **From previous
  reasoning**, and the agent is asked for one short section first, before it reads more code for the rest.
- **Visuals that fit the decision:** the page no longer ends with a diagram every time. The agent picks what shows the
  difference best, often a small code snippet before and after for each option.
- **Discussion panel:** it slides in and out, and the page moves with it (at once if your system asks for reduced motion).
- **Focus outline:** it goes around the whole control, instead of cutting it before its **?**.
- **Fixed:** picking something on the page to add to a discussion message failed, and nothing was added.

## 0.1.0-beta.2 (2026-12-22)

- **Languages:** the page's own text follows the language you write to the agent in, in English and Spanish. See
  [Languages](docs/languages.md).
- **Decision bar:** choosing, confirming and stopping the task are all in the bar at the bottom, on every page. The button that sends your choice is now **Submit decision**.
- **Diagrams:** text in graphs and sequence diagrams is never smaller than 11 px by default, also with several in one
  section, and all of them can be zoomed, as the architecture diagram could.
- **Help:** a **?** inside the main controls opens the part of the website's guide that explains them, and **Docs** in the top bar opens the whole guide.
- **New look:** the logo, colours and fonts of the website, in light and dark. The fonts come with the package: nothing is loaded from the internet.
- **Top bar:** the project's folder name is no longer shown.
- **Fixed:** a file path used as a label in a diagram was left blank.

## 0.1.0-beta.1 (2026-12-21)

First public beta.

- **Decision view:** options with pros and cons, a weighted comparison and diagrams, opened in the browser by the
  agent when its answer compares engineering paths.
- **Discussion:** ask the agent about anything on the page; it can revise the options, add new ones and add charts,
  diagrams or tables on demand.
- **Deep dives:** each option in its own tab, with links that open project files in your editor.
- **`reasonboard setup`:** registers reasonBoard in Antigravity CLI, Claude Code, Codex, Cursor, Gemini CLI, Cline CLI, Zed and
  OpenCode, and allows its tools, after asking.
- **Platforms:** Windows, macOS and Linux, including WSL, with Node.js 20 or later.
