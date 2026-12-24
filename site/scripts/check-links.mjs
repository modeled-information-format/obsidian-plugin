#!/usr/bin/env node
// check-links: every internal link of the built site must lead somewhere.
//
//   node scripts/check-links.mjs [--dist DIR] [--base PATH]
//
// Reads each HTML page under the build output (dist/ by default), takes every
// href and src, and checks the ones that stay on this site: the file or the
// folder's index.html must exist under the output, and a #fragment must be
// an id on the page it points to. The base path is read from
// astro.config.mjs unless --base is given. A link that leaves the site is not
// fetched.
//
// Exit codes: 0 every link resolves, 1 a link is broken, 2 usage or setup.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const siteDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function usage(message) {
  console.error(`check-links: ${message}`);
  console.error("usage: node scripts/check-links.mjs [--dist DIR] [--base PATH]");
  process.exit(2);
}

let dist = join(siteDir, "dist");
let base = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--dist" || arg === "--base") {
    const value = argv[++i];
    if (value === undefined) usage(`${arg} needs a value`);
    if (arg === "--dist") dist = resolve(value);
    else base = value;
  } else {
    usage(`unknown argument "${arg}"`);
  }
}

if (base === null) {
  const config = readFileSync(join(siteDir, "astro.config.mjs"), "utf8");
  const found = config.match(/^const base = "([^"]+)";$/m);
  if (!found) usage("no `const base = \"...\"` line in astro.config.mjs; pass --base");
  base = found[1];
}
base = `/${base.replace(/^\/+|\/+$/g, "")}`;
if (base === "/") base = "";

if (!existsSync(dist)) usage(`${dist} does not exist; run \`npm run build\` first`);

function htmlFiles(dir) {
  const found = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      found.push(...htmlFiles(path));
    } else if (name.endsWith(".html")) {
      found.push(path);
    }
  }
  return found;
}

const pages = htmlFiles(dist);
if (pages.length === 0) usage(`no HTML pages under ${dist}`);

const idsOf = new Map();
function ids(file) {
  if (!idsOf.has(file)) {
    const html = readFileSync(file, "utf8");
    const set = new Set();
    for (const match of html.matchAll(/\s(?:id|name)="([^"]+)"/g)) set.add(match[1]);
    idsOf.set(file, set);
  }
  return idsOf.get(file);
}

// The file a site path is served from, or null.
function served(pathname) {
  if (base && pathname !== base && !pathname.startsWith(`${base}/`)) return null;
  const inSite = decodeURIComponent(pathname.slice(base.length)) || "/";
  const path = join(dist, inSite);
  if (existsSync(path) && statSync(path).isFile()) return path;
  const index = join(path, "index.html");
  if (existsSync(index)) return index;
  return null;
}

const origin = "https://check-links.invalid";
const broken = [];
let checked = 0;

for (const page of pages) {
  const html = readFileSync(page, "utf8");
  const inSite = page.slice(dist.length).replace(/index\.html$/, "");
  const pageUrl = new URL(`${base}${inSite}`, origin);
  for (const match of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
    const raw = match[1].replaceAll("&amp;", "&");
    if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) continue;
    const url = new URL(raw, pageUrl);
    if (url.origin !== origin) continue;
    checked++;
    const target = served(url.pathname);
    const where = page.slice(dist.length + 1);
    if (!target) {
      broken.push(`${where}: "${raw}" -> ${url.pathname} is not in the build output`);
      continue;
    }
    const fragment = decodeURIComponent(url.hash.slice(1));
    if (fragment && target.endsWith(".html") && !ids(target).has(fragment)) {
      broken.push(`${where}: "${raw}" -> no id "${fragment}" on ${target.slice(dist.length + 1)}`);
    }
  }
}

if (broken.length > 0) {
  for (const line of [...new Set(broken)]) console.error(`  - ${line}`);
  console.error(`\nFAILED: ${new Set(broken).size} broken internal link(s) in ${pages.length} page(s).`);
  process.exit(1);
}
console.log(`OK: ${checked} internal link(s) in ${pages.length} page(s) resolve.`);
