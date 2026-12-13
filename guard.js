// Which requests the console accepts: from this machine or the tailnet, never from another site.
// A web page in the desktop browser can reach 127.0.0.1, and DNS rebinding can make its Host look
// local, so both Host and Origin must be ours: the terminal is a shell.
// Behind `tailscale serve` the Host is 127.0.0.1 and the name the phone used arrives as
// X-Forwarded-Host. Only trusted then: a rebound page (Host: its own domain) can set that header on
// its same-origin GETs, which carry no Origin.
export function allowed(headers, port) {
  const local = headers.host === `127.0.0.1:${port}` || headers.host === `localhost:${port}`;
  const host = (local && headers["x-forwarded-host"]) || headers.host || "";
  const ourHost =
    host === `127.0.0.1:${port}` || host === `localhost:${port}` || /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/i.test(host);
  if (!ourHost) return false;
  const origin = headers.origin;
  return !origin || origin === `https://${host}` || origin === `http://${host}`;
}

// Arguments from the phone that end up on an agent CLI's command line (`claude --resume <id>`).
export const AGENT_NAME = /^[\w-]{1,64}$/;
export const SESSION_ID = /^[A-Za-z0-9][\w.:-]{0,199}$/; // never a flag to the CLI it is passed to
