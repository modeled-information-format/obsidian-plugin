// Who may reach the MCP endpoint: localhost only, with this vault's token.
// Pure, and free of the MCP SDK, so the plugin's main bundle can use it (to
// make a token, to say why a request was refused) without carrying the
// server code, which is a separate file loaded on desktop only (plan M32).

export const MCP_PATH = "/mcp";
export const LOOPBACK = "127.0.0.1";
/** Request bodies over this many bytes are refused. */
export const MAX_BODY = 1_048_576;

const LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The hostname of a Host header value or an Origin, lower-cased, without the port. */
function hostnameOf(value: string): string | undefined {
  try {
    return new URL(value.includes("://") ? value : `http://${value}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/** Length-independent comparison, so a wrong token costs the same time wherever it differs. */
export function sameToken(given: string, expected: string): boolean {
  let diff = given.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) diff |= (given.charCodeAt(i % Math.max(given.length, 1)) || 0) ^ expected.charCodeAt(i);
  return diff === 0 && expected.length > 0;
}

/** A 256-bit token, hex. Uses Web Crypto, which desktop and mobile both have. */
export function newToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface Refusal {
  status: number;
  message: string;
  headers?: Record<string, string>;
}

type HeaderBag = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Why a request is refused before it reaches MCP, or undefined to let it
 * through. Order: DNS-rebinding checks first (spec: an invalid Origin is
 * 403), then the path, then the token.
 */
export function refusal(req: { url?: string; headers: HeaderBag }, token: string): Refusal | undefined {
  const host = one(req.headers.host);
  const hostname = host === undefined ? undefined : hostnameOf(host);
  if (!hostname || !LOCAL_HOSTNAMES.has(hostname)) return { status: 403, message: "Forbidden: this server answers only on localhost." };
  const origin = one(req.headers.origin);
  if (origin !== undefined) {
    const from = hostnameOf(origin);
    if (!from || !LOCAL_HOSTNAMES.has(from)) return { status: 403, message: "Forbidden: requests from this origin are not allowed." };
  }
  const path = (req.url ?? "").split("?")[0] ?? "";
  if (isOAuthPath(path)) return { status: 404, message: NO_OAUTH };
  if (path !== MCP_PATH) return { status: 404, message: `Not found. The MCP endpoint is ${MCP_PATH}.` };
  const auth = one(req.headers.authorization) ?? "";
  const given = /^Bearer\s+(.+)$/i.exec(auth)?.[1] ?? "";
  if (!sameToken(given, token)) {
    const message = given
      ? `Unauthorized: the Bearer token sent is not this vault's MCP token. ${FIX_TOKEN}`
      : `Unauthorized: no Bearer token was sent. ${FIX_TOKEN}`;
    return { status: 401, message, headers: { "WWW-Authenticate": 'Bearer realm="mif-vault", error="invalid_token"' } };
  }
  return undefined;
}

const FIX_TOKEN =
  "Tokens are per vault: check the client points at this vault's port, then in Obsidian open Settings, MIF, MCP token, Copy client command, and re-add the server with it.";

/**
 * A client that gets a 401 may try OAuth: discovery under /.well-known, then
 * client registration. This server has no OAuth, so those requests get an
 * answer that says the token was the problem, since a client reports this
 * body ("Dynamic Client Registration rejected ...") instead of the 401.
 */
const NO_OAUTH = `This server does not use OAuth; there is nothing to register or sign in to. It takes this vault's MCP token as a Bearer token in the Authorization header at ${MCP_PATH}, and the token the client sent was missing or wrong. ${FIX_TOKEN}`;

const OAUTH_PATHS = new Set(["/register", "/authorize", "/token"]);

function isOAuthPath(path: string): boolean {
  return OAUTH_PATHS.has(path) || path.startsWith("/.well-known/oauth-") || path.startsWith("/.well-known/openid-");
}

/** Where the endpoint passes on the User-Agent a client sent. */
export const USER_AGENT_HEADER = "x-mif-user-agent";

/** User-Agents of libraries, which say nothing about the client that uses them. */
const LIBRARIES = new Set(["node", "node-fetch", "undici", "axios", "got", "mozilla", "python", "python-requests", "python-httpx", "aiohttp", "go-http-client", "curl", "okhttp", "reqwest", "bun", "deno"]);

/** The client a User-Agent names ("claude-code/2.1.0 (cli)"), unless it only names a library. */
export function clientOf(userAgent: string | null | undefined): { name: string; version?: string } | undefined {
  const m = /^([A-Za-z][\w.-]{0,79})\/([\w.+-]{1,40})(?:[\s(;]|$)/.exec(userAgent?.trim() ?? "");
  if (!m || LIBRARIES.has(m[1]!.toLowerCase())) return undefined;
  return { name: m[1]!, version: m[2]! };
}
