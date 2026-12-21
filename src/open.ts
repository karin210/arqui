import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Best-effort "open this URL in the default browser". No shell is involved: the URL is
// passed as a plain argument. Failures (headless box, no xdg-open) happen asynchronously
// and are swallowed, so callers must ALWAYS also surface the URL some other way.

type Command = [cmd: string, args: string[]];

/** What to run to open `url`, in order: each is tried only if the one before it fails. */
export function openCommands(url: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv, wsl: boolean): Command[] {
  if (platform === 'win32') return [['rundll32', ['url.dll,FileProtocolHandler', url]]];
  if (platform === 'darwin') return [['open', [url]]];
  // $BROWSER as one plain path: VS Code's remote terminals (SSH, containers) set it to a helper that
  // opens the page on the developer's own machine and forwards the port.
  const own: Command[] = env.BROWSER && /^\/[^\s:%]+$/.test(env.BROWSER) ? [[env.BROWSER, [url]]] : [];
  // WSL: the developer's browser is the Windows one. Windows forwards 127.0.0.1 to WSL.
  if (wsl) return [...own, ['wslview', [url]], ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]];
  // Without a desktop, xdg-open could start a text browser nobody sees.
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return own;
  return [...own, ['xdg-open', [url]], ['gio', ['open', url]]];
}

export function tryOpenBrowser(url: string): boolean {
  if (process.env.REASONBOARD_NO_OPEN) return false;
  const env = sessionEnv();
  const commands = openCommands(url, process.platform, env, isWsl());
  if (!commands.length) return false;
  const attempt = (i: number): void => {
    const [cmd, args] = commands[i]!;
    const started = Date.now();
    let settled = false;
    const failed = (why: string) => {
      if (settled) return;
      settled = true;
      console.error(`reasonboard: could not open browser with ${cmd} (${why})`);
      if (commands[i + 1]) attempt(i + 1);
    };
    try {
      const child = spawn(cmd, args, { stdio: 'ignore', detached: true, env });
      child.on('error', (e) => failed(e.message));
      // Some openers stay up as long as the browser does: a late exit isn't a failure to open.
      child.on('exit', (code) => code && Date.now() - started < 10_000 && failed(`exit code ${code}`));
      child.unref();
    } catch (e) {
      failed(e instanceof Error ? e.message : String(e));
    }
  };
  attempt(0);
  return true;
}

function isWsl(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    return /microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'));
  } catch {
    return false;
  }
}

// ---------- the developer's session ----------
// Many clients start MCP servers with a short list of variables (the MCP SDK's: HOME, PATH, SHELL, TERM,
// USER, LOGNAME). On Linux a browser can't open without the display ones, and the editor can't be
// detected. The agent that started us still has them, so read these, and only these, from our parent processes.
const SESSION_VARS = [
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE', 'XDG_DATA_DIRS', 'BROWSER', 'WSL_INTEROP',
  'ZED_TERM', 'TERM_PROGRAM', 'TERMINAL_EMULATOR', 'CURSOR_TRACE_ID', 'VSCODE_GIT_ASKPASS_NODE', 'VSCODE_IPC_HOOK_CLI', 'GIT_ASKPASS',
];
let session: NodeJS.ProcessEnv | undefined;

/** process.env, plus the session variables the client left out (Linux only: elsewhere nothing needs them). */
export function sessionEnv(): NodeJS.ProcessEnv {
  if (process.platform !== 'linux') return process.env;
  return { ...(session ??= fromParents()), ...process.env };
}

function fromParents(): NodeJS.ProcessEnv {
  const found: NodeJS.ProcessEnv = {};
  let pid = process.ppid;
  for (let i = 0; i < 12 && pid > 1; i++) {
    try {
      for (const entry of readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')) {
        const eq = entry.indexOf('=');
        const name = entry.slice(0, eq);
        if (eq > 0 && SESSION_VARS.includes(name)) found[name] ??= entry.slice(eq + 1);
      }
      // "pid (name) state ppid …": the name may hold spaces and parentheses
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    } catch {
      break; // another user's process, or it ended
    }
  }
  return found;
}
