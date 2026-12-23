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

// Another account on this PC can reach 127.0.0.1 too, and the terminal runs as this one. Linux lists
// which account opened each connection: `table` is the text of /proc/net/tcp and tcp6 (an IPv4
// connection from an IPv6 socket is in the second), `from` the client's port and `to` ours. null when
// it isn't there. Only established ones with an inode: a closed one is listed as root's.
export function peerUid(table, from, to) {
  const end = (port) => `0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`; // 127.0.0.1:port
  for (const line of table.split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f[1]?.endsWith(end(from)) && f[2]?.endsWith(end(to)) && f[3] === "01" && f[9] !== "0") return Number(f[7]);
  }
  return null;
}

// This account, or `tailscale serve` (root) passing on another device of the tailnet. Not this PC's
// own address (`own`: all of them): any account here can open the https://….ts.net one.
export function trusted(uid, me, forwardedFor, own) {
  if (uid === me) return true;
  const ip = String(forwardedFor ?? "").replace(/^::ffff:/, "");
  const tailnet = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(ip) || /^fd7a:115c:a1e0:[\da-f:]+$/.test(ip);
  return uid === 0 && tailnet && !own.includes(ip);
}

// Arguments from the phone that end up on an agent CLI's command line (`claude --resume <id>`).
export const AGENT_NAME = /^[\w-]{1,64}$/;
export const SESSION_ID = /^[A-Za-z0-9][\w.:-]{0,199}$/; // never a flag to the CLI it is passed to
