import { spawn } from 'node:child_process';

// Best-effort "open this URL in the default browser". No shell is involved: the URL is
// passed as a plain argument. Failures (headless box, no xdg-open) happen asynchronously
// and are swallowed, so callers must ALWAYS also surface the URL some other way.
export function tryOpenBrowser(url: string): boolean {
  if (process.env.REASONBOARD_NO_OPEN) return false;
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd!, args as string[], { stdio: 'ignore', detached: true });
    child.on('error', (e) => console.error(`reasonboard: could not open browser (${e.message})`));
    child.unref();
    return true;
  } catch {
    return false;
  }
}
