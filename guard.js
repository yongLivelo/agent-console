// Which requests the console accepts: from this machine or the tailnet, never from another site.
// A web page in the desktop browser can reach 127.0.0.1, and DNS rebinding can make its Host look
// local, so both Host and Origin must be ours: the terminal is a shell.
// Behind `tailscale serve` the name the phone used may arrive as X-Forwarded-Host; a web page can't
// set that header on a cross-site request or a WebSocket.
export function allowed(headers, port) {
  const host = headers["x-forwarded-host"] || headers.host || "";
  const ourHost =
    host === `127.0.0.1:${port}` || host === `localhost:${port}` || /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/i.test(host);
  if (!ourHost) return false;
  const origin = headers.origin;
  return !origin || origin === `https://${host}` || origin === `http://${host}`;
}
