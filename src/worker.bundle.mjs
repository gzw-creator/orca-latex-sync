// Bundled from src/worker.mjs (full source in src/). Playwright is loaded lazily at runtime.
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);

// src/worker.mjs
import path8 from "node:path";
import { randomUUID as randomUUID4 } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, readFile as readFile6, rm as rm2 } from "node:fs/promises";

// src/session.mjs
import { mkdir, chmod, readFile, writeFile, rename, stat } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
var cachedChromium = null;
async function loadChromium() {
  if (cachedChromium) return cachedChromium;
  for (const specifier of ["playwright", "playwright-core"]) {
    try {
      const mod = await import(specifier);
      if (mod?.chromium) {
        cachedChromium = mod.chromium;
        return cachedChromium;
      }
    } catch {
    }
  }
  const error = Error(
    "\u672A\u68C0\u6D4B\u5230 Playwright \u8FD0\u884C\u65F6\uFF0C\u65E0\u6CD5\u542F\u52A8\u767B\u5F55\u6216\u540C\u6B65\u6D4F\u89C8\u5668\u3002\u8BF7\u4ECE GitHub Release \u4E0B\u8F7D\u5E26\u4F9D\u8D56\u7684\u5B8C\u6574\u5B89\u88C5\u5305\uFF0C\u6216\u5728\u63D2\u4EF6\u76EE\u5F55\u6267\u884C npm install --omit=dev \u540E\u91CD\u8BD5\u3002"
  );
  error.code = "playwright_missing";
  throw error;
}
var SITE = "https://latex.cstcloud.cn";
var OVERLEAF = "https://www.overleaf.com";
var SITE_NAMES = Object.freeze({ [SITE]: "\u4E2D\u56FD\u79D1\u6280\u4E91", [OVERLEAF]: "Overleaf" });
var stateDir = () => path.join(process.env.XDG_STATE_HOME || path.join(homedir(), ".local/state"), "cstcloud-latex-sync");
var customSitesFile = () => path.join(stateDir(), "custom-sites.json");
var registeredCustomSites = /* @__PURE__ */ new Set();
function normalizeSiteOrigin(raw) {
  if (typeof raw !== "string") throw Error("\u8BF7\u8F93\u5165\u6709\u6548\u7684\u7AD9\u70B9 URL\uFF08\u4F8B\u5982 https://overleaf.example.edu.cn\uFF09\u3002");
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) throw Error("\u8BF7\u8F93\u5165\u6709\u6548\u7684\u7AD9\u70B9 URL\uFF08\u4F8B\u5982 https://overleaf.example.edu.cn\uFF09\u3002");
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw Error("\u7AD9\u70B9 URL \u683C\u5F0F\u65E0\u6548\uFF0C\u8BF7\u5305\u542B https:// \u524D\u7F00\u3002");
  }
  if (parsed.username || parsed.password) throw Error("\u7AD9\u70B9 URL \u4E0D\u80FD\u5305\u542B\u7528\u6237\u540D\u6216\u5BC6\u7801\u3002");
  const isLocalHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw Error("\u81EA\u5B9A\u4E49\u7AD9\u70B9\u5FC5\u987B\u4F7F\u7528 https://\uFF08\u4EC5\u672C\u673A\u81EA\u6258\u7BA1\u5141\u8BB8 http://localhost \u6216 http://127.0.0.1\uFF09\u3002");
  }
  return parsed.origin;
}
function registerCustomSite(origin) {
  const normalized = normalizeSiteOrigin(origin);
  if (!Object.hasOwn(SITE_NAMES, normalized)) registeredCustomSites.add(normalized);
  return normalized;
}
function unregisterCustomSite(origin) {
  registeredCustomSites.delete(origin);
}
function isKnownSite(origin) {
  return Object.hasOwn(SITE_NAMES, origin) || registeredCustomSites.has(origin);
}
function siteDisplayName(origin) {
  if (Object.hasOwn(SITE_NAMES, origin)) return SITE_NAMES[origin];
  try {
    return new URL(origin).host;
  } catch {
    return String(origin || "");
  }
}
async function loadCustomSites(file = customSitesFile()) {
  try {
    const raw = JSON.parse(await readFile(file, "utf8"));
    if (!Array.isArray(raw)) return [];
    const list = [];
    for (const item of raw) {
      try {
        const origin = registerCustomSite(item);
        if (!Object.hasOwn(SITE_NAMES, origin) && !list.includes(origin)) list.push(origin);
      } catch {
      }
    }
    return list;
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}
async function saveCustomSites(sites, file = customSitesFile()) {
  const unique = [];
  for (const item of sites) {
    const origin = registerCustomSite(item);
    if (!Object.hasOwn(SITE_NAMES, origin) && !unique.includes(origin)) unique.push(origin);
  }
  await savePrivate(file, unique);
  return unique;
}
var defaultSession = (site = SITE) => {
  if (site === SITE) return path.join(stateDir(), "session.json");
  if (site === OVERLEAF) return path.join(stateDir(), "overleaf-session.json");
  const key = createHash("sha256").update(String(site)).digest("hex").slice(0, 12);
  return path.join(stateDir(), `custom-${key}-session.json`);
};
function projectId(url, allowedOrigin) {
  const parsed = new URL(url);
  const allowed = isKnownSite(parsed.origin) || allowedOrigin && parsed.origin === allowedOrigin;
  if (!allowed || parsed.username || parsed.password || !/^\/project\/[a-f\d]{24}\/?$/i.test(parsed.pathname) || parsed.search || parsed.hash) throw Error("\u8BF7\u63D0\u4F9B\u5DF2\u914D\u7F6E\u7AD9\u70B9\u7684 /project/<24\u4F4DID> \u9879\u76EE URL\u3002");
  return parsed.pathname.split("/")[2];
}
function proxyOptions(env = process.env) {
  const raw = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy;
  if (!raw) return {};
  const p = new URL(raw);
  if (!["http:", "https:", "socks5:"].includes(p.protocol)) throw Error("\u4E0D\u652F\u6301\u7684\u6D4F\u89C8\u5668\u4EE3\u7406\u534F\u8BAE\u3002");
  return { proxy: { server: p.protocol + "//" + p.host, ...p.username ? { username: decodeURIComponent(p.username) } : {}, ...p.password ? { password: decodeURIComponent(p.password) } : {}, bypass: "localhost,127.0.0.1" } };
}
async function savePrivate(file, data) {
  await mkdir(path.dirname(file), { recursive: true, mode: 448 });
  const temp = file + ".tmp-" + randomUUID();
  await writeFile(temp, JSON.stringify(data, null, 2), { mode: 384, flag: "wx" });
  await chmod(temp, 384);
  await rename(temp, file);
}
async function readSession(file) {
  const info = await stat(file);
  if (process.platform !== "win32" && info.mode & 63) throw Error("\u4F1A\u8BDD\u6587\u4EF6\u6743\u9650\u4E0D\u5B89\u5168\uFF0C\u8BF7\u5728\u9762\u677F\u4E2D\u9000\u51FA\u540E\u91CD\u65B0\u767B\u5F55\u3002");
  const value = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(value.cookies) || !Array.isArray(value.origins)) throw Error("\u65E0\u6548\u7684\u6D4F\u89C8\u5668\u4F1A\u8BDD\u6587\u4EF6\u3002");
  return value;
}
async function launchBrowser(options = {}, browserType = null) {
  const resolvedBrowser = browserType || await loadChromium();
  const isDefaultBrowser = !browserType || resolvedBrowser === cachedChromium;
  const base = { headless: true, args: ["--disable-gpu"], ...proxyOptions(), ...options };
  try {
    return await resolvedBrowser.launch(base);
  } catch (firstError) {
    if (!isDefaultBrowser || base.channel || base.executablePath) throw firstError;
    for (const channel of ["chrome", "msedge"]) {
      try {
        return await resolvedBrowser.launch({ ...base, channel });
      } catch {
      }
    }
    throw firstError;
  }
}
async function openSession(file = defaultSession(), { headless = true } = {}) {
  const storageState = await readSession(file);
  const browser = await launchBrowser({ headless });
  try {
    const context = await browser.newContext({ storageState });
    return { browser, context, close: () => browser.close() };
  } catch (e) {
    await browser.close();
    throw e;
  }
}
async function authenticated(context, site = SITE) {
  const response = await context.request.get(`${site}/project`, { maxRedirects: 0, timeout: 5e3 });
  if (response.status() !== 200) return false;
  const html = await response.text();
  if ([...html.matchAll(/<meta\b[^>]*>/gi)].some(([tag]) => /name=["']ol-user_id["']/.test(tag) && /content=["'](?:&quot;)?[a-f\d]{24}(?:&quot;)?["']/i.test(tag))) return true;
  const api = await context.request.get(`${site}/user/projects`, { maxRedirects: 0, timeout: 5e3 });
  if (api.status() !== 200 || !(api.headers()["content-type"] || "").includes("application/json")) return false;
  const data = await api.json();
  return Array.isArray(data?.projects) && data.projects.every((p) => /^[a-f\d]{24}$/i.test(p._id || p.id || "") && typeof p.name === "string");
}

// src/ot.mjs
function textPatch(before, after) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  if (start > 0 && /[\uD800-\uDBFF]/.test(before[start - 1])) start--;
  let endBefore = before.length, endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  if (endBefore < before.length && /[\uDC00-\uDFFF]/.test(before[endBefore])) {
    endBefore++;
    endAfter++;
  }
  const op = [];
  if (endBefore > start) op.push({ p: start, d: before.slice(start, endBefore) });
  if (endAfter > start) op.push({ p: start, i: after.slice(start, endAfter) });
  return op;
}

// src/projects.mjs
function normalizeProjects(data, site = SITE) {
  if (!data || !Array.isArray(data.projects)) throw Error("\u7AD9\u70B9\u672A\u8FD4\u56DE\u53EF\u8BC6\u522B\u7684\u9879\u76EE\u5217\u8868\uFF0C\u8BF7\u91CD\u8BD5\u6216\u68C0\u67E5\u63A5\u53E3\u3002");
  const found = /* @__PURE__ */ new Map();
  for (const project of data.projects) {
    const id = project._id || project.id;
    if (!/^[a-f\d]{24}$/i.test(id || "") || typeof project.name !== "string") throw Error("\u9879\u76EE\u5217\u8868\u683C\u5F0F\u4E0E\u5F53\u524D\u7AD9\u70B9\u4E0D\u517C\u5BB9\u3002");
    found.set(id, { id, name: project.name, url: site + "/project/" + id, accessLevel: typeof project.accessLevel === "string" ? project.accessLevel : "unknown" });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}
async function listProjects(context, site = SITE) {
  if (!await authenticated(context, site)) throw Object.assign(Error("\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u3002"), { code: "login_required" });
  const response = await context.request.get(site + "/user/projects", { maxRedirects: 0, timeout: 15e3 });
  if ([301, 302, 303, 307, 308, 401, 403].includes(response.status())) throw Object.assign(Error("\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u3002"), { code: "login_required" });
  if (response.status() !== 200 || !(response.headers()["content-type"] || "").includes("application/json")) throw Error("\u9879\u76EE\u5217\u8868\u63A5\u53E3\u6682\u4E0D\u53EF\u7528\uFF1B\u4E0D\u4F1A\u628A\u767B\u5F55\u9875\u5F53\u4F5C\u7A7A\u5217\u8868\u3002");
  return normalizeProjects(await response.json(), site);
}
async function projectRequestHeaders(context, site) {
  const page = await context.request.get(site + "/project", { maxRedirects: 0, timeout: 15e3 });
  const html = await page.text();
  const meta = [...html.matchAll(/<meta\b[^>]*>/gi)].find(([tag]) => /\bname=["']ol-csrfToken["']/i.test(tag))?.[0];
  const csrf = meta?.match(/\bcontent=["']([^"']+)["']/i)?.[1];
  if (!page.ok() || !csrf) throw Object.assign(Error("Sign in again before changing this project."), { code: "rename_rejected" });
  return { "x-csrf-token": csrf, origin: site, referer: site + "/project" };
}
async function renameProject(context, url, name) {
  const id = projectId(url);
  const site = new URL(url).origin;
  const headers = await projectRequestHeaders(context, site);
  const uncertain = () => Object.assign(Error("The remote rename could not be confirmed."), { code: "rename_uncertain" });
  let response;
  try {
    response = await context.request.post(`${site}/project/${id}/rename`, {
      headers,
      data: { newProjectName: name },
      maxRedirects: 0,
      timeout: 2e4
    });
  } catch {
    throw uncertain();
  }
  const status = response.status();
  if (status === 200 || status === 204) return;
  if (status >= 300 && status < 500) {
    throw Object.assign(Error(status === 403 ? "Only the project owner can rename it." : "The remote service rejected the new name."), { code: "rename_rejected" });
  }
  throw uncertain();
}
async function projectStatus(context, site, id) {
  const active = await context.request.get(site + "/user/projects", { maxRedirects: 0, timeout: 8e3 });
  if (!active.ok()) return { status: "unknown", name: null };
  const projects = normalizeProjects(await active.json(), site);
  const found = projects.find((project) => project.id === id);
  if (found) return { status: "active", name: found.name };
  const headers = await projectRequestHeaders(context, site);
  let lastId;
  const seen = /* @__PURE__ */ new Set();
  for (; ; ) {
    const response = await context.request.post(site + "/api/project", {
      headers,
      data: { filters: { trashed: true }, page: { size: 50, ...lastId ? { lastId } : {} } },
      maxRedirects: 0,
      timeout: 8e3
    });
    if (!response.ok()) return { status: "unknown", name: null };
    const data = await response.json();
    if (!Array.isArray(data.projects) || !Number.isSafeInteger(data.totalSize)) return { status: "unknown", name: null };
    if (data.projects.some((project) => (project.id || project._id) === id && project.trashed === true)) return { status: "trashed", name: null };
    lastId = data.projects.at(-1)?.id || data.projects.at(-1)?._id;
    if (!/^[a-f\d]{24}$/i.test(lastId || "") || seen.has(lastId) || (seen.size + 1) * 50 >= data.totalSize) return { status: "unknown", name: null };
    seen.add(lastId);
  }
}

// src/remote.mjs
var SyncError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};
var SYNC_DOC_RE = /\.(?:tex|bib|cls|sty|bst|ltx|dtx|ins|def|cfg|clo|tikz|pgf|bbx|cbx|lbx|txt|md)$/i;
var SYNC_ASSET_RE = /\.(?:pdf|png|jpe?g|gif|svg|webp|eps|ps)$/i;
var MAX_BINARY_BYTES = 50 * 1024 * 1024;
function flattenTree(project, { all = false } = {}) {
  const docs = /* @__PURE__ */ new Map();
  const visit = (folder, prefix = "") => {
    for (const doc of folder.docs || []) {
      const name = prefix + doc.name;
      if (all || SYNC_DOC_RE.test(name)) docs.set(name, String(doc._id));
    }
    for (const child of folder.folders || []) visit(child, prefix + child.name + "/");
  };
  const roots = project.rootFolder;
  for (const root of Array.isArray(roots) ? roots : roots ? [roots] : []) visit(root);
  return docs;
}
function flattenFiles(project) {
  const files = /* @__PURE__ */ new Map();
  const visit = (folder, prefix = "") => {
    const folderId = typeof folder?._id === "string" && /^[a-f\d]{24}$/i.test(folder._id) ? folder._id : "";
    for (const file of folder.fileRefs || []) {
      if (typeof file?.name !== "string" || !file.name || /[/\\]/.test(file.name) || [".", ".."].includes(file.name)) continue;
      const id = String(file._id || "");
      if (!/^[a-f\d]{24}$/i.test(id)) continue;
      files.set(prefix + file.name, { id, folderId, name: file.name });
    }
    for (const child of folder.folders || []) {
      if (typeof child?.name !== "string" || !child.name || /[/\\]/.test(child.name) || [".", ".."].includes(child.name)) continue;
      visit(child, prefix + child.name + "/");
    }
  };
  const roots = project.rootFolder;
  for (const root of Array.isArray(roots) ? roots : roots ? [roots] : []) visit(root);
  return files;
}
function mimeTypeFor(filename) {
  const ext = filename.split(".").pop()?.toLowerCase();
  return {
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    svg: "image/svg+xml",
    webp: "image/webp",
    eps: "application/postscript",
    ps: "application/postscript",
    ttf: "font/ttf",
    otf: "font/otf",
    woff: "font/woff",
    woff2: "font/woff2"
  }[ext] || "application/octet-stream";
}
function flattenFolders(project) {
  const folders = /* @__PURE__ */ new Map();
  const visit = (folder, parent) => {
    for (const child of folder.folders || []) {
      if (typeof child.name !== "string" || !child.name || /[/\\]/.test(child.name) || [".", ".."].includes(child.name)) continue;
      const name = parent ? parent + "/" + child.name : child.name;
      if (/^[a-f\d]{24}$/i.test(child._id || "")) folders.set(name, child._id);
      visit(child, name);
    }
  };
  const roots = Array.isArray(project.rootFolder) ? project.rootFolder : [project.rootFolder];
  for (const root of roots.filter(Boolean)) visit(root, "");
  return folders;
}
var OverleafRemote = class {
  constructor(context, url) {
    this.context = context;
    this.id = projectId(url);
    this.site = new URL(url).origin;
    this.page = null;
    this.docs = /* @__PURE__ */ new Map();
    this.files = /* @__PURE__ */ new Map();
    this.folders = /* @__PURE__ */ new Map();
    this.projectName = null;
    this.rootFolderId = "";
    this.isEmpty = false;
  }
  async connect({ allowEmpty = false, allDocuments = false } = {}) {
    if (!await authenticated(this.context, this.site)) throw new SyncError("login_required", "\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u3002");
    this.page = await this.context.newPage();
    const fallback = this.site === OVERLEAF ? "?ws=fallback" : "";
    await this.page.goto(`${this.site}/project/${this.id}${fallback}`, { waitUntil: "domcontentloaded", timeout: 3e4 });
    await this.page.waitForFunction(() => typeof window.io?.connect === "function", { timeout: 3e4 });
    const result = await this.readTree();
    this.projectName = typeof result.project?.name === "string" ? result.project.name : null;
    const roots = Array.isArray(result.project.rootFolder) ? result.project.rootFolder : result.project.rootFolder ? [result.project.rootFolder] : [];
    this.rootFolderId = typeof roots[0]?._id === "string" ? roots[0]._id : "";
    this.docs = flattenTree(result.project, { all: allDocuments });
    this.files = flattenFiles(result.project);
    this.folders = flattenFolders(result.project);
    this.isEmpty = roots.every((root) => !root?.docs?.length && !root?.fileRefs?.length && !root?.folders?.length);
    this.owner = result.permissions === "owner";
    if (!allowEmpty && !this.docs.size && !this.files.size) throw new SyncError("no_tex", "\u8FDC\u7AEF\u9879\u76EE\u4E2D\u6CA1\u6709\u53EF\u540C\u6B65\u7684\u6587\u4EF6\u3002");
    return [...this.docs.keys()];
  }
  async readTree(inspect = false) {
    const result = await this.page.evaluate(async ({ id, inspect: inspect2 }) => {
      const meta = (name) => document.querySelector(`meta[name="${name}"]`)?.content;
      const address = new URL(meta("ol-wsUrl") || "/socket.io", location.origin);
      if (address.origin !== location.origin) throw Error("unsupported_socket_origin");
      const socket = window.io.connect(address.origin, {
        query: "projectId=" + id,
        resource: address.pathname.replace(/^\//, ""),
        "auto connect": false,
        "force new connection": true,
        reconnect: false,
        "connect timeout": 15e3,
        path: address.pathname,
        autoConnect: false,
        forceNew: true,
        reconnection: false,
        timeout: 15e3
      });
      if (!inspect2) {
        window.__cstSync = { socket, broken: false };
        socket.on("disconnect", () => {
          window.__cstSync.broken = true;
        });
      }
      return new Promise((resolve3) => {
        let finished = false;
        const timer = setTimeout(() => finish({ error: "join_timeout" }), 2e4);
        function finish(value) {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          if (inspect2) {
            try {
              socket.disconnect();
            } catch {
            }
          }
          resolve3(value);
        }
        socket.on("joinProjectResponse", (data) => finish({ project: data.project, permissions: data.permissionsLevel }));
        socket.on("connectionRejected", () => finish({ error: "join_rejected" }));
        socket.on("error", () => finish({ error: "socket_error" }));
        socket.on("connect_failed", () => finish({ error: "socket_error" }));
        socket.on("connect_error", () => finish({ error: "socket_error" }));
        if (socket.socket?.connect) socket.socket.connect();
        else socket.connect();
      });
    }, { id: this.id, inspect });
    if (result.error || !result.project) throw new SyncError("protocol_unverified", "\u65E0\u6CD5\u52A0\u5165\u9879\u76EE\u6216\u7AD9\u70B9\u534F\u8BAE\u4E0D\u517C\u5BB9\uFF0C\u5C1A\u672A\u5199\u5165\u8FDC\u7AEF\u3002");
    if (!["owner", "readAndWrite"].includes(result.permissions)) throw new SyncError("read_only", "\u8BE5\u9879\u76EE\u672A\u6388\u4E88\u5199\u5165\u6743\u9650\u3002");
    return result;
  }
  async lifecycle() {
    const { status, name } = await projectStatus(this.context, this.site, this.id);
    if (status === "active" && typeof name === "string") this.projectName = name;
    return status;
  }
  async inspectFolders() {
    return flattenFolders((await this.readTree(true)).project);
  }
  async inspectEntries() {
    const { project } = await this.readTree(true);
    return { docs: flattenTree(project), files: flattenFiles(project) };
  }
  async refreshForceTree() {
    const { project } = await this.readTree(true);
    this.docs = flattenTree(project, { all: true });
    this.files = flattenFiles(project);
    this.folders = flattenFolders(project);
  }
  async removeEntry(kind, id) {
    if (!["doc", "file"].includes(kind) || !/^[a-f\d]{24}$/i.test(id)) throw Error("Invalid remote file");
    await this.changeStructure("delete", `/project/${this.id}/${kind}/${id}`);
  }
  async trashProject() {
    return this.changeStructure("post", `/project/${this.id}/trash`);
  }
  async removeFolder(id) {
    if (!/^[a-f\d]{24}$/i.test(id)) throw Error("Invalid folder ID");
    return this.changeStructure("delete", `/project/${this.id}/folder/${id}`);
  }
  async changeStructure(method, route) {
    const headers = await projectRequestHeaders(this.context, this.site);
    const response = await this.context.request[method](this.site + route, { headers, maxRedirects: 0, timeout: 12e3 });
    if (![200, 204].includes(response.status())) throw Error("The remote service did not confirm the deletion.");
  }
  async read(name) {
    const id = this.docs.get(name);
    if (!id) throw new SyncError("unmapped_file", `\u8FDC\u7AEF\u6CA1\u6709\u5BF9\u5E94\u6587\u6863\uFF1A${name}\u3002`);
    const result = await this.page.evaluate((id2) => new Promise((resolve3) => {
      const sync = window.__cstSync;
      if (!sync || sync.broken) return resolve3({ error: "disconnected" });
      const timer = setTimeout(() => resolve3({ error: "timeout" }), 12e3);
      sync.socket.emit("joinDoc", id2, -1, {}, (error, lines, version, ops, ranges, type) => {
        clearTimeout(timer);
        if (error || !Array.isArray(lines) || !Number.isInteger(version)) return resolve3({ error: "read_failed" });
        if (type && type !== "sharejs-text-ot") return resolve3({ error: "unsupported_ot" });
        try {
          resolve3({ text: lines.map((line) => decodeURIComponent(escape(line))).join("\n"), version });
        } catch {
          resolve3({ error: "unsupported_encoding" });
        }
      });
    }), id);
    if (result.error) throw new SyncError(result.error, "\u8BFB\u53D6\u8FDC\u7AEF\u6587\u6863\u5931\u8D25\u6216\u6587\u6863\u534F\u8BAE\u4E0D\u517C\u5BB9\u3002");
    return result;
  }
  async write(name, text, expected) {
    const current = await this.read(name);
    if (current.text !== expected.text || current.version !== expected.version) throw new SyncError("conflict", `\u8FDC\u7AEF\u5DF2\u53D8\u5316\uFF0C\u6682\u505C\u540C\u6B65\uFF1A${name}`);
    const op = textPatch(current.text, text);
    if (!op.length) return current;
    const result = await this.page.evaluate(({ id, version, op: op2 }) => new Promise((resolve3) => {
      const sync = window.__cstSync;
      if (!sync || sync.broken) return resolve3({ error: "disconnected" });
      const timer = setTimeout(() => resolve3({ error: "uncertain" }), 12e3);
      sync.socket.emit("applyOtUpdate", id, { doc: id, v: version, op: op2 }, (error) => {
        clearTimeout(timer);
        resolve3(error ? { error: "rejected" } : { accepted: true });
      });
    }), { id: this.docs.get(name), version: current.version, op });
    if (result.error) throw new SyncError("uncertain", "\u5199\u5165\u7ED3\u679C\u4E0D\u786E\u5B9A\u6216\u88AB\u62D2\u7EDD\uFF0C\u8BF7\u68C0\u67E5\u8FDC\u7AEF\u540E\u518D\u7EE7\u7EED\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\u3002");
    for (let attempt = 0; attempt < 12; attempt++) {
      const check = await this.read(name);
      if (check.text === text) return check;
      if (check.version > current.version) throw new SyncError("conflict", "\u8FDC\u7AEF\u51FA\u73B0\u5E76\u53D1\u4FEE\u6539\uFF0C\u5DF2\u6682\u505C\u8BE5\u6587\u4EF6\u3002");
      await new Promise((resolve3) => setTimeout(resolve3, 250));
    }
    throw new SyncError("uncertain", "\u5199\u5165\u540E\u672A\u80FD\u786E\u8BA4\u8FDC\u7AEF\u5185\u5BB9\uFF0C\u5DF2\u6682\u505C\u8BE5\u6587\u4EF6\u3002");
  }
  async readFile(name) {
    const file = this.files.get(name);
    if (!file) throw new SyncError("unmapped_file", `\u8FDC\u7AEF\u6CA1\u6709\u5BF9\u5E94\u9644\u4EF6\u6587\u4EF6\uFF1A${name}\u3002`);
    const response = await this.context.request.get(`${this.site}/project/${this.id}/file/${file.id}`, { maxRedirects: 0, timeout: 3e4 });
    if (response.status() === 302 || response.status() === 401 || response.status() === 403) {
      throw new SyncError("login_required", "\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u3002");
    }
    if (!response.ok()) throw new SyncError("read_failed", `\u4E0B\u8F7D\u8FDC\u7AEF\u6587\u4EF6\u5931\u8D25\uFF1A${name}`);
    const body = await response.body();
    if (body.length > MAX_BINARY_BYTES) throw new SyncError("invalid_file", `\u8FDC\u7AEF\u6587\u4EF6\u8D85\u8FC7 50 MiB \u9650\u5236\uFF1A${name}`);
    return body;
  }
  async writeFile(name, buffer) {
    const file = this.files.get(name);
    if (!file || !file.folderId) throw new SyncError("unmapped_file", `\u8FDC\u7AEF\u6CA1\u6709\u5BF9\u5E94\u9644\u4EF6\u6587\u4EF6\uFF1A${name}\u3002`);
    return this.uploadFileToFolder(file.folderId, file.name, buffer);
  }
  async resolveUploadTarget(name, kind) {
    const { project } = await this.readTree(true);
    const root = Array.isArray(project.rootFolder) ? project.rootFolder[0] : project.rootFolder;
    let folderId = root?._id;
    if (!/^[a-f\d]{24}$/i.test(folderId || "")) throw new SyncError("upload_input", "\u65E0\u6CD5\u786E\u5B9A\u8FDC\u7AEF\u6839\u76EE\u5F55\u3002");
    const docs = flattenTree(project);
    const files = flattenFiles(project);
    const folders = flattenFolders(project);
    if (kind === "doc" && docs.has(name)) {
      this.docs.set(name, docs.get(name));
      return null;
    }
    if (kind === "file" && files.has(name)) {
      this.files.set(name, files.get(name));
      return null;
    }
    const occupied = (relative4) => docs.has(relative4) || files.has(relative4);
    if (occupied(name) || folders.has(name)) throw new SyncError("conflict", `\u8FDC\u7AEF\u8DEF\u5F84\u5DF2\u88AB\u5360\u7528\uFF1A${name}`);
    const parts = name.split("/");
    const filename = parts.pop();
    let relative3 = "";
    for (const part of parts) {
      relative3 = relative3 ? `${relative3}/${part}` : part;
      const existing = folders.get(relative3);
      if (occupied(relative3) || !existing && this.folders.has(relative3)) {
        throw new SyncError("conflict", `\u8FDC\u7AEF\u76EE\u5F55\u5DF2\u53D8\u5316\uFF1A${relative3}`);
      }
      folderId = existing || await this.createFolder(part, folderId);
      this.folders.set(relative3, folderId);
    }
    return { folderId, filename };
  }
  async syncFile(name, buffer, expected) {
    let target;
    if (expected === void 0) {
      target = await this.resolveUploadTarget(name, "file");
      if (!target) return null;
    } else {
      const previous = this.files.get(name);
      const tree = await this.inspectEntries();
      const current = tree.files.get(name);
      if (!current || current.id !== previous?.id || !(await this.readFile(name)).equals(expected)) {
        throw new SyncError("conflict", `\u8FDC\u7AEF\u9644\u4EF6\u5DF2\u53D8\u5316\uFF1A${name}`);
      }
      target = { folderId: current.folderId, filename: current.name };
    }
    try {
      await this.uploadFileToFolder(target.folderId, target.filename, buffer);
      const tree = await this.inspectEntries();
      const file = tree.files.get(name);
      if (!file || file.folderId !== target.folderId) throw Error("Missing uploaded attachment");
      this.files.set(name, file);
      const confirmed = await this.readFile(name);
      if (!confirmed.equals(buffer)) throw Error("Uploaded attachment verification failed");
      return confirmed;
    } catch {
      throw new SyncError("uncertain", `\u8FDC\u7AEF\u9644\u4EF6\u4E0A\u4F20\u7ED3\u679C\u672A\u786E\u8BA4\uFF1A${name}`);
    }
  }
  async createDocument(name, text) {
    const target = await this.resolveUploadTarget(name, "doc");
    if (!target) return null;
    const { folderId, filename } = target;
    const headers = await projectRequestHeaders(this.context, this.site);
    try {
      const response = await this.context.request.post(`${this.site}/project/${this.id}/doc`, {
        headers,
        data: { name: filename, parent_folder_id: folderId },
        maxRedirects: 0,
        timeout: 2e4
      });
      const data = await response.json().catch(() => null);
      const id = data?._id || data?.id;
      if (!response.ok() || !/^[a-f\d]{24}$/i.test(id || "")) throw Error("Document creation not confirmed");
      this.docs.set(name, id);
      const current = await this.read(name);
      if (current.text === text) return current;
      if (current.text !== "" || current.version !== 0) throw new SyncError("conflict", `\u8FDC\u7AEF\u6587\u6863\u5DF2\u53D8\u5316\uFF1A${name}`);
      return await this.write(name, text, current);
    } catch (error) {
      if (error.code === "conflict") throw error;
      throw new SyncError("uncertain", `\u8FDC\u7AEF\u521B\u5EFA\u6216\u5199\u5165\u7ED3\u679C\u672A\u786E\u8BA4\uFF1A${name}`);
    }
  }
  async createFolder(name, parentFolderId = this.rootFolderId) {
    if (!parentFolderId) throw new SyncError("upload_input", "\u65E0\u6CD5\u786E\u5B9A\u8FDC\u7AEF\u7236\u76EE\u5F55\u3002");
    const headers = await projectRequestHeaders(this.context, this.site);
    const response = await this.context.request.post(`${this.site}/project/${this.id}/folder`, {
      headers,
      data: { name, parent_folder_id: parentFolderId },
      maxRedirects: 0,
      timeout: 2e4
    });
    const data = await response.json().catch(() => null);
    const id = data?._id || data?.id;
    if (!response.ok() || !/^[a-f\d]{24}$/i.test(id || "")) {
      throw new SyncError("uncertain", `\u8FDC\u7AEF\u521B\u5EFA\u6587\u4EF6\u5939\u5931\u8D25\uFF1A${name}`);
    }
    return id;
  }
  async uploadFileToFolder(folderId, filename, buffer) {
    if (!folderId) throw new SyncError("upload_input", `\u8FDC\u7AEF\u76EE\u6807\u76EE\u5F55\u65E0\u6548\uFF1A${filename}`);
    if (buffer.length > MAX_BINARY_BYTES) throw new SyncError("invalid_file", `\u6587\u4EF6\u8D85\u8FC7 50 MiB \u9650\u5236\uFF1A${filename}`);
    const headers = await projectRequestHeaders(this.context, this.site);
    const response = await this.context.request.post(`${this.site}/project/${this.id}/upload?folder_id=${folderId}`, {
      headers,
      multipart: {
        relativePath: "",
        name: filename,
        qqfile: { name: filename, mimeType: mimeTypeFor(filename), buffer }
      },
      maxRedirects: 0,
      timeout: 6e4
    });
    const data = await response.json().catch(() => null);
    if (!response.ok() || data?.success === false) {
      throw new SyncError("uncertain", `\u8FDC\u7AEF\u672A\u786E\u8BA4\u6587\u4EF6\u4E0A\u4F20\u7ED3\u679C\uFF1A${filename}`);
    }
    return data;
  }
  async close() {
    await this.page?.close().catch(() => {
    });
    this.page = null;
  }
};

// src/project-upload.mjs
import path2 from "node:path";
import { lstat, open, readdir } from "node:fs/promises";

// node_modules/fflate/esm/index.mjs
import { createRequire } from "module";
var require2 = createRequire("/");
var Worker;
try {
  Worker = require2("worker_threads").Worker;
} catch (e) {
}
var u8 = Uint8Array;
var u16 = Uint16Array;
var i32 = Int32Array;
var fleb = new u8([
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  1,
  1,
  1,
  2,
  2,
  2,
  2,
  3,
  3,
  3,
  3,
  4,
  4,
  4,
  4,
  5,
  5,
  5,
  5,
  0,
  /* unused */
  0,
  0,
  /* impossible */
  0
]);
var fdeb = new u8([
  0,
  0,
  0,
  0,
  1,
  1,
  2,
  2,
  3,
  3,
  4,
  4,
  5,
  5,
  6,
  6,
  7,
  7,
  8,
  8,
  9,
  9,
  10,
  10,
  11,
  11,
  12,
  12,
  13,
  13,
  /* unused */
  0,
  0
]);
var clim = new u8([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);
var freb = function(eb, start) {
  var b = new u16(31);
  for (var i2 = 0; i2 < 31; ++i2) {
    b[i2] = start += 1 << eb[i2 - 1];
  }
  var r = new i32(b[30]);
  for (var i2 = 1; i2 < 30; ++i2) {
    for (var j = b[i2]; j < b[i2 + 1]; ++j) {
      r[j] = j - b[i2] << 5 | i2;
    }
  }
  return { b, r };
};
var _a = freb(fleb, 2);
var fl = _a.b;
var revfl = _a.r;
fl[28] = 258, revfl[258] = 28;
var _b = freb(fdeb, 0);
var fd = _b.b;
var revfd = _b.r;
var rev = new u16(32768);
for (i = 0; i < 32768; ++i) {
  x = (i & 43690) >> 1 | (i & 21845) << 1;
  x = (x & 52428) >> 2 | (x & 13107) << 2;
  x = (x & 61680) >> 4 | (x & 3855) << 4;
  rev[i] = ((x & 65280) >> 8 | (x & 255) << 8) >> 1;
}
var x;
var i;
var hMap = (function(cd, mb, r) {
  var s = cd.length;
  var i2 = 0;
  var l = new u16(mb);
  for (; i2 < s; ++i2) {
    if (cd[i2])
      ++l[cd[i2] - 1];
  }
  var le = new u16(mb);
  for (i2 = 1; i2 < mb; ++i2) {
    le[i2] = le[i2 - 1] + l[i2 - 1] << 1;
  }
  var co;
  if (r) {
    co = new u16(1 << mb);
    var rvb = 15 - mb;
    for (i2 = 0; i2 < s; ++i2) {
      if (cd[i2]) {
        var sv = i2 << 4 | cd[i2];
        var r_1 = mb - cd[i2];
        var v = le[cd[i2] - 1]++ << r_1;
        for (var m = v | (1 << r_1) - 1; v <= m; ++v) {
          co[rev[v] >> rvb] = sv;
        }
      }
    }
  } else {
    co = new u16(s);
    for (i2 = 0; i2 < s; ++i2) {
      if (cd[i2]) {
        co[i2] = rev[le[cd[i2] - 1]++] >> 15 - cd[i2];
      }
    }
  }
  return co;
});
var flt = new u8(288);
for (i = 0; i < 144; ++i)
  flt[i] = 8;
var i;
for (i = 144; i < 256; ++i)
  flt[i] = 9;
var i;
for (i = 256; i < 280; ++i)
  flt[i] = 7;
var i;
for (i = 280; i < 288; ++i)
  flt[i] = 8;
var i;
var fdt = new u8(32);
for (i = 0; i < 32; ++i)
  fdt[i] = 5;
var i;
var flm = /* @__PURE__ */ hMap(flt, 9, 0);
var fdm = /* @__PURE__ */ hMap(fdt, 5, 0);
var shft = function(p) {
  return (p + 7) / 8 | 0;
};
var slc = function(v, s, e) {
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  return new u8(v.subarray(s, e));
};
var ec = [
  "unexpected EOF",
  "invalid block type",
  "invalid length/literal",
  "invalid distance",
  "stream finished",
  "no stream handler",
  ,
  "no callback",
  "invalid UTF-8 data",
  "extra field too long",
  "date not in range 1980-2099",
  "filename too long",
  "stream finishing",
  "invalid zip data"
  // determined by unknown compression method
];
var err = function(ind, msg, nt) {
  var e = new Error(msg || ec[ind]);
  e.code = ind;
  if (Error.captureStackTrace)
    Error.captureStackTrace(e, err);
  if (!nt)
    throw e;
  return e;
};
var wbits = function(d, p, v) {
  v <<= p & 7;
  var o = p / 8 | 0;
  d[o] |= v;
  d[o + 1] |= v >> 8;
};
var wbits16 = function(d, p, v) {
  v <<= p & 7;
  var o = p / 8 | 0;
  d[o] |= v;
  d[o + 1] |= v >> 8;
  d[o + 2] |= v >> 16;
};
var hTree = function(d, mb) {
  var t = [];
  for (var i2 = 0; i2 < d.length; ++i2) {
    if (d[i2])
      t.push({ s: i2, f: d[i2] });
  }
  var s = t.length;
  var t2 = t.slice();
  if (!s)
    return { t: et, l: 0 };
  if (s == 1) {
    var v = new u8(t[0].s + 1);
    v[t[0].s] = 1;
    return { t: v, l: 1 };
  }
  t.sort(function(a, b) {
    return a.f - b.f;
  });
  t.push({ s: -1, f: 25001 });
  var l = t[0], r = t[1], i0 = 0, i1 = 1, i22 = 2;
  t[0] = { s: -1, f: l.f + r.f, l, r };
  while (i1 != s - 1) {
    l = t[t[i0].f < t[i22].f ? i0++ : i22++];
    r = t[i0 != i1 && t[i0].f < t[i22].f ? i0++ : i22++];
    t[i1++] = { s: -1, f: l.f + r.f, l, r };
  }
  var maxSym = t2[0].s;
  for (var i2 = 1; i2 < s; ++i2) {
    if (t2[i2].s > maxSym)
      maxSym = t2[i2].s;
  }
  var tr = new u16(maxSym + 1);
  var mbt = ln(t[i1 - 1], tr, 0);
  if (mbt > mb) {
    var i2 = 0, dt = 0;
    var lft = mbt - mb, cst = 1 << lft;
    t2.sort(function(a, b) {
      return tr[b.s] - tr[a.s] || a.f - b.f;
    });
    for (; i2 < s; ++i2) {
      var i2_1 = t2[i2].s;
      if (tr[i2_1] > mb) {
        dt += cst - (1 << mbt - tr[i2_1]);
        tr[i2_1] = mb;
      } else
        break;
    }
    dt >>= lft;
    while (dt > 0) {
      var i2_2 = t2[i2].s;
      if (tr[i2_2] < mb)
        dt -= 1 << mb - tr[i2_2]++ - 1;
      else
        ++i2;
    }
    for (; i2 >= 0 && dt; --i2) {
      var i2_3 = t2[i2].s;
      if (tr[i2_3] == mb) {
        --tr[i2_3];
        ++dt;
      }
    }
    mbt = mb;
  }
  return { t: new u8(tr), l: mbt };
};
var ln = function(n, l, d) {
  return n.s == -1 ? Math.max(ln(n.l, l, d + 1), ln(n.r, l, d + 1)) : l[n.s] = d;
};
var lc = function(c) {
  var s = c.length;
  while (s && !c[--s])
    ;
  var cl = new u16(++s);
  var cli = 0, cln = c[0], cls = 1;
  var w = function(v) {
    cl[cli++] = v;
  };
  for (var i2 = 1; i2 <= s; ++i2) {
    if (c[i2] == cln && i2 != s)
      ++cls;
    else {
      if (!cln && cls > 2) {
        for (; cls > 138; cls -= 138)
          w(32754);
        if (cls > 2) {
          w(cls > 10 ? cls - 11 << 5 | 28690 : cls - 3 << 5 | 12305);
          cls = 0;
        }
      } else if (cls > 3) {
        w(cln), --cls;
        for (; cls > 6; cls -= 6)
          w(8304);
        if (cls > 2)
          w(cls - 3 << 5 | 8208), cls = 0;
      }
      while (cls--)
        w(cln);
      cls = 1;
      cln = c[i2];
    }
  }
  return { c: cl.subarray(0, cli), n: s };
};
var clen = function(cf, cl) {
  var l = 0;
  for (var i2 = 0; i2 < cl.length; ++i2)
    l += cf[i2] * cl[i2];
  return l;
};
var wfblk = function(out, pos, dat) {
  var s = dat.length;
  var o = shft(pos + 2);
  out[o] = s & 255;
  out[o + 1] = s >> 8;
  out[o + 2] = out[o] ^ 255;
  out[o + 3] = out[o + 1] ^ 255;
  for (var i2 = 0; i2 < s; ++i2)
    out[o + i2 + 4] = dat[i2];
  return (o + 4 + s) * 8;
};
var wblk = function(dat, out, final, syms, lf, df, eb, li, bs, bl, p) {
  wbits(out, p++, final);
  ++lf[256];
  var _a2 = hTree(lf, 15), dlt = _a2.t, mlb = _a2.l;
  var _b2 = hTree(df, 15), ddt = _b2.t, mdb = _b2.l;
  var _c = lc(dlt), lclt = _c.c, nlc = _c.n;
  var _d = lc(ddt), lcdt = _d.c, ndc = _d.n;
  var lcfreq = new u16(19);
  for (var i2 = 0; i2 < lclt.length; ++i2)
    ++lcfreq[lclt[i2] & 31];
  for (var i2 = 0; i2 < lcdt.length; ++i2)
    ++lcfreq[lcdt[i2] & 31];
  var _e = hTree(lcfreq, 7), lct = _e.t, mlcb = _e.l;
  var nlcc = 19;
  for (; nlcc > 4 && !lct[clim[nlcc - 1]]; --nlcc)
    ;
  var flen = bl + 5 << 3;
  var ftlen = clen(lf, flt) + clen(df, fdt) + eb;
  var dtlen = clen(lf, dlt) + clen(df, ddt) + eb + 14 + 3 * nlcc + clen(lcfreq, lct) + 2 * lcfreq[16] + 3 * lcfreq[17] + 7 * lcfreq[18];
  if (bs >= 0 && flen <= ftlen && flen <= dtlen)
    return wfblk(out, p, dat.subarray(bs, bs + bl));
  var lm, ll, dm, dl;
  wbits(out, p, 1 + (dtlen < ftlen)), p += 2;
  if (dtlen < ftlen) {
    lm = hMap(dlt, mlb, 0), ll = dlt, dm = hMap(ddt, mdb, 0), dl = ddt;
    var llm = hMap(lct, mlcb, 0);
    wbits(out, p, nlc - 257);
    wbits(out, p + 5, ndc - 1);
    wbits(out, p + 10, nlcc - 4);
    p += 14;
    for (var i2 = 0; i2 < nlcc; ++i2)
      wbits(out, p + 3 * i2, lct[clim[i2]]);
    p += 3 * nlcc;
    var lcts = [lclt, lcdt];
    for (var it = 0; it < 2; ++it) {
      var clct = lcts[it];
      for (var i2 = 0; i2 < clct.length; ++i2) {
        var len = clct[i2] & 31;
        wbits(out, p, llm[len]), p += lct[len];
        if (len > 15)
          wbits(out, p, clct[i2] >> 5 & 127), p += clct[i2] >> 12;
      }
    }
  } else {
    lm = flm, ll = flt, dm = fdm, dl = fdt;
  }
  for (var i2 = 0; i2 < li; ++i2) {
    var sym = syms[i2];
    if (sym > 255) {
      var len = sym >> 18 & 31;
      wbits16(out, p, lm[len + 257]), p += ll[len + 257];
      if (len > 7)
        wbits(out, p, sym >> 23 & 31), p += fleb[len];
      var dst = sym & 31;
      wbits16(out, p, dm[dst]), p += dl[dst];
      if (dst > 3)
        wbits16(out, p, sym >> 5 & 8191), p += fdeb[dst];
    } else {
      wbits16(out, p, lm[sym]), p += ll[sym];
    }
  }
  wbits16(out, p, lm[256]);
  return p + ll[256];
};
var deo = /* @__PURE__ */ new i32([65540, 131080, 131088, 131104, 262176, 1048704, 1048832, 2114560, 2117632]);
var et = /* @__PURE__ */ new u8(0);
var dflt = function(dat, lvl, plvl, pre, post, st) {
  var s = st.z || dat.length;
  var o = new u8(pre + s + 5 * (1 + Math.ceil(s / 7e3)) + post);
  var w = o.subarray(pre, o.length - post);
  var lst = st.l;
  var pos = (st.r || 0) & 7;
  if (lvl) {
    if (pos)
      w[0] = st.r >> 3;
    var opt = deo[lvl - 1];
    var n = opt >> 13, c = opt & 8191;
    var msk_1 = (1 << plvl) - 1;
    var prev = st.p || new u16(32768), head = st.h || new u16(msk_1 + 1);
    var bs1_1 = Math.ceil(plvl / 3), bs2_1 = 2 * bs1_1;
    var hsh = function(i3) {
      return (dat[i3] ^ dat[i3 + 1] << bs1_1 ^ dat[i3 + 2] << bs2_1) & msk_1;
    };
    var syms = new i32(25e3);
    var lf = new u16(288), df = new u16(32);
    var lc_1 = 0, eb = 0, i2 = st.i || 0, li = 0, wi = st.w || 0, bs = 0;
    for (; i2 + 2 < s; ++i2) {
      var hv = hsh(i2);
      var imod = i2 & 32767, pimod = head[hv];
      prev[imod] = pimod;
      head[hv] = imod;
      if (wi <= i2) {
        var rem = s - i2;
        if ((lc_1 > 7e3 || li > 24576) && (rem > 423 || !lst)) {
          pos = wblk(dat, w, 0, syms, lf, df, eb, li, bs, i2 - bs, pos);
          li = lc_1 = eb = 0, bs = i2;
          for (var j = 0; j < 286; ++j)
            lf[j] = 0;
          for (var j = 0; j < 30; ++j)
            df[j] = 0;
        }
        var l = 2, d = 0, ch_1 = c, dif = imod - pimod & 32767;
        if (rem > 2 && hv == hsh(i2 - dif)) {
          var maxn = Math.min(n, rem) - 1;
          var maxd = Math.min(32767, i2);
          var ml = Math.min(258, rem);
          while (dif <= maxd && --ch_1 && imod != pimod) {
            if (dat[i2 + l] == dat[i2 + l - dif]) {
              var nl = 0;
              for (; nl < ml && dat[i2 + nl] == dat[i2 + nl - dif]; ++nl)
                ;
              if (nl > l) {
                l = nl, d = dif;
                if (nl > maxn)
                  break;
                var mmd = Math.min(dif, nl - 2);
                var md = 0;
                for (var j = 0; j < mmd; ++j) {
                  var ti = i2 - dif + j & 32767;
                  var pti = prev[ti];
                  var cd = ti - pti & 32767;
                  if (cd > md)
                    md = cd, pimod = ti;
                }
              }
            }
            imod = pimod, pimod = prev[imod];
            dif += imod - pimod & 32767;
          }
        }
        if (d) {
          syms[li++] = 268435456 | revfl[l] << 18 | revfd[d];
          var lin = revfl[l] & 31, din = revfd[d] & 31;
          eb += fleb[lin] + fdeb[din];
          ++lf[257 + lin];
          ++df[din];
          wi = i2 + l;
          ++lc_1;
        } else {
          syms[li++] = dat[i2];
          ++lf[dat[i2]];
        }
      }
    }
    for (i2 = Math.max(i2, wi); i2 < s; ++i2) {
      syms[li++] = dat[i2];
      ++lf[dat[i2]];
    }
    pos = wblk(dat, w, lst, syms, lf, df, eb, li, bs, i2 - bs, pos);
    if (!lst) {
      st.r = pos & 7 | w[pos / 8 | 0] << 3;
      pos -= 7;
      st.h = head, st.p = prev, st.i = i2, st.w = wi;
    }
  } else {
    for (var i2 = st.w || 0; i2 < s + lst; i2 += 65535) {
      var e = i2 + 65535;
      if (e >= s) {
        w[pos / 8 | 0] = lst;
        e = s;
      }
      pos = wfblk(w, pos + 1, dat.subarray(i2, e));
    }
    st.i = s;
  }
  return slc(o, 0, pre + shft(pos) + post);
};
var crct = /* @__PURE__ */ (function() {
  var t = new Int32Array(256);
  for (var i2 = 0; i2 < 256; ++i2) {
    var c = i2, k = 9;
    while (--k)
      c = (c & 1 && -306674912) ^ c >>> 1;
    t[i2] = c;
  }
  return t;
})();
var crc = function() {
  var c = -1;
  return {
    p: function(d) {
      var cr = c;
      for (var i2 = 0; i2 < d.length; ++i2)
        cr = crct[cr & 255 ^ d[i2]] ^ cr >>> 8;
      c = cr;
    },
    d: function() {
      return ~c;
    }
  };
};
var dopt = function(dat, opt, pre, post, st) {
  if (!st) {
    st = { l: 1 };
    if (opt.dictionary) {
      var dict = opt.dictionary.subarray(-32768);
      var newDat = new u8(dict.length + dat.length);
      newDat.set(dict);
      newDat.set(dat, dict.length);
      dat = newDat;
      st.w = dict.length;
    }
  }
  return dflt(dat, opt.level == null ? 6 : opt.level, opt.mem == null ? st.l ? Math.ceil(Math.max(8, Math.min(13, Math.log(dat.length))) * 1.5) : 20 : 12 + opt.mem, pre, post, st);
};
var mrg = function(a, b) {
  var o = {};
  for (var k in a)
    o[k] = a[k];
  for (var k in b)
    o[k] = b[k];
  return o;
};
var wbytes = function(d, b, v) {
  for (; v; ++b)
    d[b] = v, v >>>= 8;
};
function deflateSync(data, opts) {
  return dopt(data, opts || {}, 0, 0);
}
var fltn = function(d, p, t, o) {
  for (var k in d) {
    var val = d[k], n = p + k, op = o;
    if (Array.isArray(val))
      op = mrg(o, val[1]), val = val[0];
    if (val instanceof u8)
      t[n] = [val, op];
    else {
      t[n += "/"] = [new u8(0), op];
      fltn(val, n, t, o);
    }
  }
};
var te = typeof TextEncoder != "undefined" && /* @__PURE__ */ new TextEncoder();
var td = typeof TextDecoder != "undefined" && /* @__PURE__ */ new TextDecoder();
var tds = 0;
try {
  td.decode(et, { stream: true });
  tds = 1;
} catch (e) {
}
function strToU8(str, latin1) {
  if (latin1) {
    var ar_1 = new u8(str.length);
    for (var i2 = 0; i2 < str.length; ++i2)
      ar_1[i2] = str.charCodeAt(i2);
    return ar_1;
  }
  if (te)
    return te.encode(str);
  var l = str.length;
  var ar = new u8(str.length + (str.length >> 1));
  var ai = 0;
  var w = function(v) {
    ar[ai++] = v;
  };
  for (var i2 = 0; i2 < l; ++i2) {
    if (ai + 5 > ar.length) {
      var n = new u8(ai + 8 + (l - i2 << 1));
      n.set(ar);
      ar = n;
    }
    var c = str.charCodeAt(i2);
    if (c < 128 || latin1)
      w(c);
    else if (c < 2048)
      w(192 | c >> 6), w(128 | c & 63);
    else if (c > 55295 && c < 57344)
      c = 65536 + (c & 1023 << 10) | str.charCodeAt(++i2) & 1023, w(240 | c >> 18), w(128 | c >> 12 & 63), w(128 | c >> 6 & 63), w(128 | c & 63);
    else
      w(224 | c >> 12), w(128 | c >> 6 & 63), w(128 | c & 63);
  }
  return slc(ar, 0, ai);
}
var exfl = function(ex) {
  var le = 0;
  if (ex) {
    for (var k in ex) {
      var l = ex[k].length;
      if (l > 65535)
        err(9);
      le += l + 4;
    }
  }
  return le;
};
var wzh = function(d, b, f, fn, u, c, ce, co) {
  var fl2 = fn.length, ex = f.extra, col = co && co.length;
  var exl = exfl(ex);
  wbytes(d, b, ce != null ? 33639248 : 67324752), b += 4;
  if (ce != null)
    d[b++] = 20, d[b++] = f.os;
  d[b] = 20, b += 2;
  d[b++] = f.flag << 1 | (c < 0 && 8), d[b++] = u && 8;
  d[b++] = f.compression & 255, d[b++] = f.compression >> 8;
  var dt = new Date(f.mtime == null ? Date.now() : f.mtime), y = dt.getFullYear() - 1980;
  if (y < 0 || y > 119)
    err(10);
  wbytes(d, b, y << 25 | dt.getMonth() + 1 << 21 | dt.getDate() << 16 | dt.getHours() << 11 | dt.getMinutes() << 5 | dt.getSeconds() >> 1), b += 4;
  if (c != -1) {
    wbytes(d, b, f.crc);
    wbytes(d, b + 4, c < 0 ? -c - 2 : c);
    wbytes(d, b + 8, f.size);
  }
  wbytes(d, b + 12, fl2);
  wbytes(d, b + 14, exl), b += 16;
  if (ce != null) {
    wbytes(d, b, col);
    wbytes(d, b + 6, f.attrs);
    wbytes(d, b + 10, ce), b += 14;
  }
  d.set(fn, b);
  b += fl2;
  if (exl) {
    for (var k in ex) {
      var exf = ex[k], l = exf.length;
      wbytes(d, b, +k);
      wbytes(d, b + 2, l);
      d.set(exf, b + 4), b += 4 + l;
    }
  }
  if (col)
    d.set(co, b), b += col;
  return b;
};
var wzf = function(o, b, c, d, e) {
  wbytes(o, b, 101010256);
  wbytes(o, b + 8, c);
  wbytes(o, b + 10, c);
  wbytes(o, b + 12, d);
  wbytes(o, b + 16, e);
};
function zipSync(data, opts) {
  if (!opts)
    opts = {};
  var r = {};
  var files = [];
  fltn(data, "", r, opts);
  var o = 0;
  var tot = 0;
  for (var fn in r) {
    var _a2 = r[fn], file = _a2[0], p = _a2[1];
    var compression = p.level == 0 ? 0 : 8;
    var f = strToU8(fn), s = f.length;
    var com = p.comment, m = com && strToU8(com), ms = m && m.length;
    var exl = exfl(p.extra);
    if (s > 65535)
      err(11);
    var d = compression ? deflateSync(file, p) : file, l = d.length;
    var c = crc();
    c.p(file);
    files.push(mrg(p, {
      size: file.length,
      crc: c.d(),
      c: d,
      f,
      m,
      u: s != fn.length || m && com.length != ms,
      o,
      compression
    }));
    o += 30 + s + exl + l;
    tot += 76 + 2 * (s + exl) + (ms || 0) + l;
  }
  var out = new u8(tot + 22), oe = o, cdl = tot - o;
  for (var i2 = 0; i2 < files.length; ++i2) {
    var f = files[i2];
    wzh(out, f.o, f, f.f, f.u, f.c.length);
    var badd = 30 + f.f.length + exfl(f.extra);
    out.set(f.c, f.o + badd);
    wzh(out, o, f, f.f, f.u, f.c.length, f.o, f.m), o += 16 + badd + (f.m ? f.m.length : 0);
  }
  wzf(out, o, files.length, cdl, oe);
  return out;
}

// src/project-upload.mjs
var maxBytes = 5e7;
var maxFiles = 180;
var starterDocument = Buffer.from("\\documentclass{article}\n\\begin{document}\n\n\\end{document}\n");
async function planUpload(directory, { allowEmpty = false, onProgress, fs } = {}) {
  const paths = fs?.isRemote ? fs : path2;
  if (typeof directory !== "string" || !paths.isAbsolute(directory) || directory.length > 4096) {
    throw new SyncError("upload_input", "\u8BF7\u9009\u62E9\u8981\u4E0A\u4F20\u7684\u672C\u5730\u76EE\u5F55\u3002");
  }
  const root = paths.resolve(directory);
  const files = [];
  let bytes = 0;
  onProgress?.({ phase: "scanning", completed: 0, total: 0, detail: null });
  const include = (name) => !name.startsWith(".") && !/^(node_modules|Thumbs\.db|desktop\.ini)$/i.test(name);
  const isSource = (name) => !/\.(aux|log|fls|fdb_latexmk|synctex(?:\.gz)?|toc|lof|lot|out|blg)$/i.test(name);
  const add = (name, size, mtime) => {
    if (name.includes("\\")) throw new SyncError("upload_input", "\u6587\u4EF6\u540D\u542B\u6709\u4E0D\u652F\u6301\u7684\u53CD\u659C\u6760\u3002");
    bytes += size;
    if (bytes > maxBytes || files.length >= maxFiles) throw new SyncError("upload_input", "\u4E00\u6B21\u6700\u591A\u4E0A\u4F20 180 \u4E2A\u6587\u4EF6\uFF0C\u6587\u4EF6\u603B\u5927\u5C0F\u4E0D\u5F97\u8D85\u8FC7 50 MB\u3002");
    files.push({ name, size, mtime });
    onProgress?.({ phase: "scanning", completed: files.length, total: 0, detail: name });
  };
  const visit = async (absolute, prefix = "") => {
    for (const entry of await readdir(absolute, { withFileTypes: true })) {
      if (!include(entry.name)) continue;
      const source = path2.join(absolute, entry.name);
      const name = prefix + entry.name;
      if (entry.isDirectory()) await visit(source, name + "/");
      else if (entry.isFile() && isSource(name)) {
        const info = await lstat(source);
        if (!info.isFile()) throw new SyncError("upload_changed", "\u76EE\u5F55\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
        add(name, info.size, info.mtimeMs);
      }
    }
  };
  if (fs?.isRemote) {
    if (!(await fs.lstat(root)).isDirectory) throw new SyncError("upload_input", "\u8BF7\u9009\u62E9\u4E00\u4E2A\u5B9E\u9645\u76EE\u5F55\u3002");
    const { entries } = await fs.listTree(root, Infinity);
    const visitRemote = (entries2) => {
      for (const entry of entries2) {
        if (!include(entry.name)) continue;
        if (entry.kind === "dir") visitRemote(entry.children);
        else if (isSource(entry.name)) add(entry.path, entry.size);
      }
    };
    visitRemote(entries);
  } else {
    if (!(await lstat(root)).isDirectory()) throw new SyncError("upload_input", "\u8BF7\u9009\u62E9\u4E00\u4E2A\u5B9E\u9645\u76EE\u5F55\u3002");
    await visit(root);
  }
  const starter = allowEmpty && files.length === 0;
  if (!starter && !files.some((file) => /\.tex$/i.test(file.name))) throw new SyncError("upload_input", "\u76EE\u5F55\u4E2D\u81F3\u5C11\u9700\u8981\u4E00\u4E2A .tex \u6587\u4EF6\u3002");
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { root, files, bytes, starter };
}
async function buildProjectZip(plan, { onProgress, fs } = {}) {
  const current = await planUpload(plan.root, { allowEmpty: plan.starter, fs });
  if (current.starter !== plan.starter || JSON.stringify(current.files) !== JSON.stringify(plan.files)) throw new SyncError("upload_changed", "\u76EE\u5F55\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
  const entries = /* @__PURE__ */ Object.create(null);
  const total = plan.starter ? 1 : plan.files.length;
  let completed = 0;
  if (plan.starter) {
    entries["main.tex"] = starterDocument;
    completed = 1;
    onProgress?.({ phase: "packaging", completed, total, detail: "main.tex" });
  }
  for (const file of plan.files) {
    onProgress?.({ phase: "packaging", completed, total, detail: file.name });
    if (fs?.isRemote) {
      const { buffer } = await fs.readBinary(plan.root, file.name);
      if (buffer.length !== file.size) throw new SyncError("upload_changed", "\u76EE\u5F55\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      entries[file.name] = buffer;
      completed++;
      continue;
    }
    const source = path2.join(plan.root, file.name);
    const handle = await open(source, "r");
    try {
      const info = await handle.stat();
      const onDisk = await lstat(source);
      if (!onDisk.isFile() || !info.isFile() || info.size !== file.size || info.mtimeMs !== file.mtime || info.ino !== onDisk.ino || info.dev !== onDisk.dev) {
        throw new SyncError("upload_changed", "\u76EE\u5F55\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      }
      const data = await handle.readFile();
      if (data.length !== file.size || (await handle.stat()).mtimeMs !== file.mtime) throw new SyncError("upload_changed", "\u76EE\u5F55\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      entries[file.name] = data;
      completed++;
      onProgress?.({ phase: "packaging", completed, total, detail: file.name });
    } finally {
      await handle.close();
    }
  }
  onProgress?.({ phase: "compressing", completed: total, total, detail: null });
  const zip = Buffer.from(zipSync(entries));
  if (zip.length > maxBytes) throw new SyncError("upload_input", "ZIP \u8D85\u8FC7 50 MB\u3002");
  return zip;
}
async function importProject(context, name, zip, site = SITE, { onProgress } = {}) {
  onProgress?.({ phase: "authenticating" });
  if (!await authenticated(context, site)) throw new SyncError("upload_login", "\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u3002");
  const page = await context.request.get(site + "/project", { maxRedirects: 0, timeout: 15e3 });
  const html = await page.text();
  const meta = [...html.matchAll(/<meta\b[^>]*>/gi)].find(([tag]) => /\bname=["']ol-csrfToken["']/i.test(tag))?.[0];
  const csrf = meta?.match(/\bcontent=["']([^"']+)["']/i)?.[1];
  if (!page.ok() || !csrf) throw new SyncError("upload_login", "\u65E0\u6CD5\u8BFB\u53D6\u7AD9\u70B9\u4E0A\u4F20\u51ED\u636E\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u3002");
  let response, data;
  try {
    onProgress?.({ phase: "uploading", bytes: zip.length });
    response = await context.request.post(site + "/project/new/upload", {
      headers: { "x-csrf-token": csrf, origin: site, referer: site + "/project" },
      multipart: { name, qqfile: { name: name + ".zip", mimeType: "application/zip", buffer: zip } },
      maxRedirects: 0,
      timeout: 6e4
    });
    data = await response.json().catch(() => null);
  } catch {
    throw new SyncError("upload_uncertain", "\u4E0A\u4F20\u7ED3\u679C\u672A\u786E\u8BA4\uFF0C\u8BF7\u5148\u5237\u65B0\u9879\u76EE\u5217\u8868\u6838\u5BF9\uFF0C\u518D\u51B3\u5B9A\u662F\u5426\u91CD\u8BD5\u3002");
  }
  if (response.ok() && data?.success !== false && /^[a-f\d]{24}$/i.test(data?.project_id || "")) {
    onProgress?.({ phase: "uploaded", bytes: zip.length });
    return { id: data.project_id, name, url: site + "/project/" + data.project_id, accessLevel: "owner" };
  }
  if (response.status() >= 400 && response.status() < 500) throw new SyncError("upload_rejected", "\u7AD9\u70B9\u62D2\u7EDD\u4E86\u9879\u76EE\u5BFC\u5165\uFF0C\u8BF7\u68C0\u67E5\u767B\u5F55\u72B6\u6001\u3001\u9879\u76EE\u540D\u79F0\u548C ZIP \u9650\u5236\u3002");
  throw new SyncError("upload_uncertain", "\u4E0A\u4F20\u7ED3\u679C\u672A\u786E\u8BA4\uFF0C\u8BF7\u5148\u5237\u65B0\u9879\u76EE\u5217\u8868\u6838\u5BF9\uFF0C\u518D\u51B3\u5B9A\u662F\u5426\u91CD\u8BD5\u3002");
}

// src/sync.mjs
import { readFile as readFile3 } from "node:fs/promises";
import path4 from "node:path";
import { createHash as createHash2 } from "node:crypto";
import { EventEmitter as EventEmitter2 } from "node:events";

// node_modules/chokidar/esm/index.js
import { stat as statcb } from "fs";
import { stat as stat4, readdir as readdir3 } from "fs/promises";
import { EventEmitter } from "events";
import * as sysPath2 from "path";

// node_modules/readdirp/esm/index.js
import { stat as stat2, lstat as lstat2, readdir as readdir2, realpath } from "node:fs/promises";
import { Readable } from "node:stream";
import { resolve as presolve, relative as prelative, join as pjoin, sep as psep } from "node:path";
var EntryTypes = {
  FILE_TYPE: "files",
  DIR_TYPE: "directories",
  FILE_DIR_TYPE: "files_directories",
  EVERYTHING_TYPE: "all"
};
var defaultOptions = {
  root: ".",
  fileFilter: (_entryInfo) => true,
  directoryFilter: (_entryInfo) => true,
  type: EntryTypes.FILE_TYPE,
  lstat: false,
  depth: 2147483648,
  alwaysStat: false,
  highWaterMark: 4096
};
Object.freeze(defaultOptions);
var RECURSIVE_ERROR_CODE = "READDIRP_RECURSIVE_ERROR";
var NORMAL_FLOW_ERRORS = /* @__PURE__ */ new Set(["ENOENT", "EPERM", "EACCES", "ELOOP", RECURSIVE_ERROR_CODE]);
var ALL_TYPES = [
  EntryTypes.DIR_TYPE,
  EntryTypes.EVERYTHING_TYPE,
  EntryTypes.FILE_DIR_TYPE,
  EntryTypes.FILE_TYPE
];
var DIR_TYPES = /* @__PURE__ */ new Set([
  EntryTypes.DIR_TYPE,
  EntryTypes.EVERYTHING_TYPE,
  EntryTypes.FILE_DIR_TYPE
]);
var FILE_TYPES = /* @__PURE__ */ new Set([
  EntryTypes.EVERYTHING_TYPE,
  EntryTypes.FILE_DIR_TYPE,
  EntryTypes.FILE_TYPE
]);
var isNormalFlowError = (error) => NORMAL_FLOW_ERRORS.has(error.code);
var wantBigintFsStats = process.platform === "win32";
var emptyFn = (_entryInfo) => true;
var normalizeFilter = (filter) => {
  if (filter === void 0)
    return emptyFn;
  if (typeof filter === "function")
    return filter;
  if (typeof filter === "string") {
    const fl2 = filter.trim();
    return (entry) => entry.basename === fl2;
  }
  if (Array.isArray(filter)) {
    const trItems = filter.map((item) => item.trim());
    return (entry) => trItems.some((f) => entry.basename === f);
  }
  return emptyFn;
};
var ReaddirpStream = class extends Readable {
  constructor(options = {}) {
    super({
      objectMode: true,
      autoDestroy: true,
      highWaterMark: options.highWaterMark
    });
    const opts = { ...defaultOptions, ...options };
    const { root, type } = opts;
    this._fileFilter = normalizeFilter(opts.fileFilter);
    this._directoryFilter = normalizeFilter(opts.directoryFilter);
    const statMethod = opts.lstat ? lstat2 : stat2;
    if (wantBigintFsStats) {
      this._stat = (path9) => statMethod(path9, { bigint: true });
    } else {
      this._stat = statMethod;
    }
    this._maxDepth = opts.depth ?? defaultOptions.depth;
    this._wantsDir = type ? DIR_TYPES.has(type) : false;
    this._wantsFile = type ? FILE_TYPES.has(type) : false;
    this._wantsEverything = type === EntryTypes.EVERYTHING_TYPE;
    this._root = presolve(root);
    this._isDirent = !opts.alwaysStat;
    this._statsProp = this._isDirent ? "dirent" : "stats";
    this._rdOptions = { encoding: "utf8", withFileTypes: this._isDirent };
    this.parents = [this._exploreDir(root, 1)];
    this.reading = false;
    this.parent = void 0;
  }
  async _read(batch) {
    if (this.reading)
      return;
    this.reading = true;
    try {
      while (!this.destroyed && batch > 0) {
        const par = this.parent;
        const fil = par && par.files;
        if (fil && fil.length > 0) {
          const { path: path9, depth } = par;
          const slice = fil.splice(0, batch).map((dirent) => this._formatEntry(dirent, path9));
          const awaited = await Promise.all(slice);
          for (const entry of awaited) {
            if (!entry)
              continue;
            if (this.destroyed)
              return;
            const entryType = await this._getEntryType(entry);
            if (entryType === "directory" && this._directoryFilter(entry)) {
              if (depth <= this._maxDepth) {
                this.parents.push(this._exploreDir(entry.fullPath, depth + 1));
              }
              if (this._wantsDir) {
                this.push(entry);
                batch--;
              }
            } else if ((entryType === "file" || this._includeAsFile(entry)) && this._fileFilter(entry)) {
              if (this._wantsFile) {
                this.push(entry);
                batch--;
              }
            }
          }
        } else {
          const parent = this.parents.pop();
          if (!parent) {
            this.push(null);
            break;
          }
          this.parent = await parent;
          if (this.destroyed)
            return;
        }
      }
    } catch (error) {
      this.destroy(error);
    } finally {
      this.reading = false;
    }
  }
  async _exploreDir(path9, depth) {
    let files;
    try {
      files = await readdir2(path9, this._rdOptions);
    } catch (error) {
      this._onError(error);
    }
    return { files, depth, path: path9 };
  }
  async _formatEntry(dirent, path9) {
    let entry;
    const basename3 = this._isDirent ? dirent.name : dirent;
    try {
      const fullPath = presolve(pjoin(path9, basename3));
      entry = { path: prelative(this._root, fullPath), fullPath, basename: basename3 };
      entry[this._statsProp] = this._isDirent ? dirent : await this._stat(fullPath);
    } catch (err2) {
      this._onError(err2);
      return;
    }
    return entry;
  }
  _onError(err2) {
    if (isNormalFlowError(err2) && !this.destroyed) {
      this.emit("warn", err2);
    } else {
      this.destroy(err2);
    }
  }
  async _getEntryType(entry) {
    if (!entry && this._statsProp in entry) {
      return "";
    }
    const stats = entry[this._statsProp];
    if (stats.isFile())
      return "file";
    if (stats.isDirectory())
      return "directory";
    if (stats && stats.isSymbolicLink()) {
      const full = entry.fullPath;
      try {
        const entryRealPath = await realpath(full);
        const entryRealPathStats = await lstat2(entryRealPath);
        if (entryRealPathStats.isFile()) {
          return "file";
        }
        if (entryRealPathStats.isDirectory()) {
          const len = entryRealPath.length;
          if (full.startsWith(entryRealPath) && full.substr(len, 1) === psep) {
            const recursiveError = new Error(`Circular symlink detected: "${full}" points to "${entryRealPath}"`);
            recursiveError.code = RECURSIVE_ERROR_CODE;
            return this._onError(recursiveError);
          }
          return "directory";
        }
      } catch (error) {
        this._onError(error);
        return "";
      }
    }
  }
  _includeAsFile(entry) {
    const stats = entry && entry[this._statsProp];
    return stats && this._wantsEverything && !stats.isDirectory();
  }
};
function readdirp(root, options = {}) {
  let type = options.entryType || options.type;
  if (type === "both")
    type = EntryTypes.FILE_DIR_TYPE;
  if (type)
    options.type = type;
  if (!root) {
    throw new Error("readdirp: root argument is required. Usage: readdirp(root, options)");
  } else if (typeof root !== "string") {
    throw new TypeError("readdirp: root argument must be a string. Usage: readdirp(root, options)");
  } else if (type && !ALL_TYPES.includes(type)) {
    throw new Error(`readdirp: Invalid type passed. Use one of ${ALL_TYPES.join(", ")}`);
  }
  options.root = root;
  return new ReaddirpStream(options);
}

// node_modules/chokidar/esm/handler.js
import { watchFile, unwatchFile, watch as fs_watch } from "fs";
import { open as open2, stat as stat3, lstat as lstat3, realpath as fsrealpath } from "fs/promises";
import * as sysPath from "path";
import { type as osType } from "os";
var STR_DATA = "data";
var STR_END = "end";
var STR_CLOSE = "close";
var EMPTY_FN = () => {
};
var pl = process.platform;
var isWindows = pl === "win32";
var isMacos = pl === "darwin";
var isLinux = pl === "linux";
var isFreeBSD = pl === "freebsd";
var isIBMi = osType() === "OS400";
var EVENTS = {
  ALL: "all",
  READY: "ready",
  ADD: "add",
  CHANGE: "change",
  ADD_DIR: "addDir",
  UNLINK: "unlink",
  UNLINK_DIR: "unlinkDir",
  RAW: "raw",
  ERROR: "error"
};
var EV = EVENTS;
var THROTTLE_MODE_WATCH = "watch";
var statMethods = { lstat: lstat3, stat: stat3 };
var KEY_LISTENERS = "listeners";
var KEY_ERR = "errHandlers";
var KEY_RAW = "rawEmitters";
var HANDLER_KEYS = [KEY_LISTENERS, KEY_ERR, KEY_RAW];
var binaryExtensions = /* @__PURE__ */ new Set([
  "3dm",
  "3ds",
  "3g2",
  "3gp",
  "7z",
  "a",
  "aac",
  "adp",
  "afdesign",
  "afphoto",
  "afpub",
  "ai",
  "aif",
  "aiff",
  "alz",
  "ape",
  "apk",
  "appimage",
  "ar",
  "arj",
  "asf",
  "au",
  "avi",
  "bak",
  "baml",
  "bh",
  "bin",
  "bk",
  "bmp",
  "btif",
  "bz2",
  "bzip2",
  "cab",
  "caf",
  "cgm",
  "class",
  "cmx",
  "cpio",
  "cr2",
  "cur",
  "dat",
  "dcm",
  "deb",
  "dex",
  "djvu",
  "dll",
  "dmg",
  "dng",
  "doc",
  "docm",
  "docx",
  "dot",
  "dotm",
  "dra",
  "DS_Store",
  "dsk",
  "dts",
  "dtshd",
  "dvb",
  "dwg",
  "dxf",
  "ecelp4800",
  "ecelp7470",
  "ecelp9600",
  "egg",
  "eol",
  "eot",
  "epub",
  "exe",
  "f4v",
  "fbs",
  "fh",
  "fla",
  "flac",
  "flatpak",
  "fli",
  "flv",
  "fpx",
  "fst",
  "fvt",
  "g3",
  "gh",
  "gif",
  "graffle",
  "gz",
  "gzip",
  "h261",
  "h263",
  "h264",
  "icns",
  "ico",
  "ief",
  "img",
  "ipa",
  "iso",
  "jar",
  "jpeg",
  "jpg",
  "jpgv",
  "jpm",
  "jxr",
  "key",
  "ktx",
  "lha",
  "lib",
  "lvp",
  "lz",
  "lzh",
  "lzma",
  "lzo",
  "m3u",
  "m4a",
  "m4v",
  "mar",
  "mdi",
  "mht",
  "mid",
  "midi",
  "mj2",
  "mka",
  "mkv",
  "mmr",
  "mng",
  "mobi",
  "mov",
  "movie",
  "mp3",
  "mp4",
  "mp4a",
  "mpeg",
  "mpg",
  "mpga",
  "mxu",
  "nef",
  "npx",
  "numbers",
  "nupkg",
  "o",
  "odp",
  "ods",
  "odt",
  "oga",
  "ogg",
  "ogv",
  "otf",
  "ott",
  "pages",
  "pbm",
  "pcx",
  "pdb",
  "pdf",
  "pea",
  "pgm",
  "pic",
  "png",
  "pnm",
  "pot",
  "potm",
  "potx",
  "ppa",
  "ppam",
  "ppm",
  "pps",
  "ppsm",
  "ppsx",
  "ppt",
  "pptm",
  "pptx",
  "psd",
  "pya",
  "pyc",
  "pyo",
  "pyv",
  "qt",
  "rar",
  "ras",
  "raw",
  "resources",
  "rgb",
  "rip",
  "rlc",
  "rmf",
  "rmvb",
  "rpm",
  "rtf",
  "rz",
  "s3m",
  "s7z",
  "scpt",
  "sgi",
  "shar",
  "snap",
  "sil",
  "sketch",
  "slk",
  "smv",
  "snk",
  "so",
  "stl",
  "suo",
  "sub",
  "swf",
  "tar",
  "tbz",
  "tbz2",
  "tga",
  "tgz",
  "thmx",
  "tif",
  "tiff",
  "tlz",
  "ttc",
  "ttf",
  "txz",
  "udf",
  "uvh",
  "uvi",
  "uvm",
  "uvp",
  "uvs",
  "uvu",
  "viv",
  "vob",
  "war",
  "wav",
  "wax",
  "wbmp",
  "wdp",
  "weba",
  "webm",
  "webp",
  "whl",
  "wim",
  "wm",
  "wma",
  "wmv",
  "wmx",
  "woff",
  "woff2",
  "wrm",
  "wvx",
  "xbm",
  "xif",
  "xla",
  "xlam",
  "xls",
  "xlsb",
  "xlsm",
  "xlsx",
  "xlt",
  "xltm",
  "xltx",
  "xm",
  "xmind",
  "xpi",
  "xpm",
  "xwd",
  "xz",
  "z",
  "zip",
  "zipx"
]);
var isBinaryPath = (filePath) => binaryExtensions.has(sysPath.extname(filePath).slice(1).toLowerCase());
var foreach = (val, fn) => {
  if (val instanceof Set) {
    val.forEach(fn);
  } else {
    fn(val);
  }
};
var addAndConvert = (main, prop, item) => {
  let container = main[prop];
  if (!(container instanceof Set)) {
    main[prop] = container = /* @__PURE__ */ new Set([container]);
  }
  container.add(item);
};
var clearItem = (cont) => (key) => {
  const set = cont[key];
  if (set instanceof Set) {
    set.clear();
  } else {
    delete cont[key];
  }
};
var delFromSet = (main, prop, item) => {
  const container = main[prop];
  if (container instanceof Set) {
    container.delete(item);
  } else if (container === item) {
    delete main[prop];
  }
};
var isEmptySet = (val) => val instanceof Set ? val.size === 0 : !val;
var FsWatchInstances = /* @__PURE__ */ new Map();
function createFsWatchInstance(path9, options, listener, errHandler, emitRaw) {
  const handleEvent = (rawEvent, evPath) => {
    listener(path9);
    emitRaw(rawEvent, evPath, { watchedPath: path9 });
    if (evPath && path9 !== evPath) {
      fsWatchBroadcast(sysPath.resolve(path9, evPath), KEY_LISTENERS, sysPath.join(path9, evPath));
    }
  };
  try {
    return fs_watch(path9, {
      persistent: options.persistent
    }, handleEvent);
  } catch (error) {
    errHandler(error);
    return void 0;
  }
}
var fsWatchBroadcast = (fullPath, listenerType, val1, val2, val3) => {
  const cont = FsWatchInstances.get(fullPath);
  if (!cont)
    return;
  foreach(cont[listenerType], (listener) => {
    listener(val1, val2, val3);
  });
};
var setFsWatchListener = (path9, fullPath, options, handlers) => {
  const { listener, errHandler, rawEmitter } = handlers;
  let cont = FsWatchInstances.get(fullPath);
  let watcher;
  if (!options.persistent) {
    watcher = createFsWatchInstance(path9, options, listener, errHandler, rawEmitter);
    if (!watcher)
      return;
    return watcher.close.bind(watcher);
  }
  if (cont) {
    addAndConvert(cont, KEY_LISTENERS, listener);
    addAndConvert(cont, KEY_ERR, errHandler);
    addAndConvert(cont, KEY_RAW, rawEmitter);
  } else {
    watcher = createFsWatchInstance(
      path9,
      options,
      fsWatchBroadcast.bind(null, fullPath, KEY_LISTENERS),
      errHandler,
      // no need to use broadcast here
      fsWatchBroadcast.bind(null, fullPath, KEY_RAW)
    );
    if (!watcher)
      return;
    watcher.on(EV.ERROR, async (error) => {
      const broadcastErr = fsWatchBroadcast.bind(null, fullPath, KEY_ERR);
      if (cont)
        cont.watcherUnusable = true;
      if (isWindows && error.code === "EPERM") {
        try {
          const fd2 = await open2(path9, "r");
          await fd2.close();
          broadcastErr(error);
        } catch (err2) {
        }
      } else {
        broadcastErr(error);
      }
    });
    cont = {
      listeners: listener,
      errHandlers: errHandler,
      rawEmitters: rawEmitter,
      watcher
    };
    FsWatchInstances.set(fullPath, cont);
  }
  return () => {
    delFromSet(cont, KEY_LISTENERS, listener);
    delFromSet(cont, KEY_ERR, errHandler);
    delFromSet(cont, KEY_RAW, rawEmitter);
    if (isEmptySet(cont.listeners)) {
      cont.watcher.close();
      FsWatchInstances.delete(fullPath);
      HANDLER_KEYS.forEach(clearItem(cont));
      cont.watcher = void 0;
      Object.freeze(cont);
    }
  };
};
var FsWatchFileInstances = /* @__PURE__ */ new Map();
var setFsWatchFileListener = (path9, fullPath, options, handlers) => {
  const { listener, rawEmitter } = handlers;
  let cont = FsWatchFileInstances.get(fullPath);
  const copts = cont && cont.options;
  if (copts && (copts.persistent < options.persistent || copts.interval > options.interval)) {
    unwatchFile(fullPath);
    cont = void 0;
  }
  if (cont) {
    addAndConvert(cont, KEY_LISTENERS, listener);
    addAndConvert(cont, KEY_RAW, rawEmitter);
  } else {
    cont = {
      listeners: listener,
      rawEmitters: rawEmitter,
      options,
      watcher: watchFile(fullPath, options, (curr, prev) => {
        foreach(cont.rawEmitters, (rawEmitter2) => {
          rawEmitter2(EV.CHANGE, fullPath, { curr, prev });
        });
        const currmtime = curr.mtimeMs;
        if (curr.size !== prev.size || currmtime > prev.mtimeMs || currmtime === 0) {
          foreach(cont.listeners, (listener2) => listener2(path9, curr));
        }
      })
    };
    FsWatchFileInstances.set(fullPath, cont);
  }
  return () => {
    delFromSet(cont, KEY_LISTENERS, listener);
    delFromSet(cont, KEY_RAW, rawEmitter);
    if (isEmptySet(cont.listeners)) {
      FsWatchFileInstances.delete(fullPath);
      unwatchFile(fullPath);
      cont.options = cont.watcher = void 0;
      Object.freeze(cont);
    }
  };
};
var NodeFsHandler = class {
  constructor(fsW) {
    this.fsw = fsW;
    this._boundHandleError = (error) => fsW._handleError(error);
  }
  /**
   * Watch file for changes with fs_watchFile or fs_watch.
   * @param path to file or dir
   * @param listener on fs change
   * @returns closer for the watcher instance
   */
  _watchWithNodeFs(path9, listener) {
    const opts = this.fsw.options;
    const directory = sysPath.dirname(path9);
    const basename3 = sysPath.basename(path9);
    const parent = this.fsw._getWatchedDir(directory);
    parent.add(basename3);
    const absolutePath = sysPath.resolve(path9);
    const options = {
      persistent: opts.persistent
    };
    if (!listener)
      listener = EMPTY_FN;
    let closer;
    if (opts.usePolling) {
      const enableBin = opts.interval !== opts.binaryInterval;
      options.interval = enableBin && isBinaryPath(basename3) ? opts.binaryInterval : opts.interval;
      closer = setFsWatchFileListener(path9, absolutePath, options, {
        listener,
        rawEmitter: this.fsw._emitRaw
      });
    } else {
      closer = setFsWatchListener(path9, absolutePath, options, {
        listener,
        errHandler: this._boundHandleError,
        rawEmitter: this.fsw._emitRaw
      });
    }
    return closer;
  }
  /**
   * Watch a file and emit add event if warranted.
   * @returns closer for the watcher instance
   */
  _handleFile(file, stats, initialAdd) {
    if (this.fsw.closed) {
      return;
    }
    const dirname3 = sysPath.dirname(file);
    const basename3 = sysPath.basename(file);
    const parent = this.fsw._getWatchedDir(dirname3);
    let prevStats = stats;
    if (parent.has(basename3))
      return;
    const listener = async (path9, newStats) => {
      if (!this.fsw._throttle(THROTTLE_MODE_WATCH, file, 5))
        return;
      if (!newStats || newStats.mtimeMs === 0) {
        try {
          const newStats2 = await stat3(file);
          if (this.fsw.closed)
            return;
          const at = newStats2.atimeMs;
          const mt = newStats2.mtimeMs;
          if (!at || at <= mt || mt !== prevStats.mtimeMs) {
            this.fsw._emit(EV.CHANGE, file, newStats2);
          }
          if ((isMacos || isLinux || isFreeBSD) && prevStats.ino !== newStats2.ino) {
            this.fsw._closeFile(path9);
            prevStats = newStats2;
            const closer2 = this._watchWithNodeFs(file, listener);
            if (closer2)
              this.fsw._addPathCloser(path9, closer2);
          } else {
            prevStats = newStats2;
          }
        } catch (error) {
          this.fsw._remove(dirname3, basename3);
        }
      } else if (parent.has(basename3)) {
        const at = newStats.atimeMs;
        const mt = newStats.mtimeMs;
        if (!at || at <= mt || mt !== prevStats.mtimeMs) {
          this.fsw._emit(EV.CHANGE, file, newStats);
        }
        prevStats = newStats;
      }
    };
    const closer = this._watchWithNodeFs(file, listener);
    if (!(initialAdd && this.fsw.options.ignoreInitial) && this.fsw._isntIgnored(file)) {
      if (!this.fsw._throttle(EV.ADD, file, 0))
        return;
      this.fsw._emit(EV.ADD, file, stats);
    }
    return closer;
  }
  /**
   * Handle symlinks encountered while reading a dir.
   * @param entry returned by readdirp
   * @param directory path of dir being read
   * @param path of this item
   * @param item basename of this item
   * @returns true if no more processing is needed for this entry.
   */
  async _handleSymlink(entry, directory, path9, item) {
    if (this.fsw.closed) {
      return;
    }
    const full = entry.fullPath;
    const dir = this.fsw._getWatchedDir(directory);
    if (!this.fsw.options.followSymlinks) {
      this.fsw._incrReadyCount();
      let linkPath;
      try {
        linkPath = await fsrealpath(path9);
      } catch (e) {
        this.fsw._emitReady();
        return true;
      }
      if (this.fsw.closed)
        return;
      if (dir.has(item)) {
        if (this.fsw._symlinkPaths.get(full) !== linkPath) {
          this.fsw._symlinkPaths.set(full, linkPath);
          this.fsw._emit(EV.CHANGE, path9, entry.stats);
        }
      } else {
        dir.add(item);
        this.fsw._symlinkPaths.set(full, linkPath);
        this.fsw._emit(EV.ADD, path9, entry.stats);
      }
      this.fsw._emitReady();
      return true;
    }
    if (this.fsw._symlinkPaths.has(full)) {
      return true;
    }
    this.fsw._symlinkPaths.set(full, true);
  }
  _handleRead(directory, initialAdd, wh, target, dir, depth, throttler) {
    directory = sysPath.join(directory, "");
    throttler = this.fsw._throttle("readdir", directory, 1e3);
    if (!throttler)
      return;
    const previous = this.fsw._getWatchedDir(wh.path);
    const current = /* @__PURE__ */ new Set();
    let stream = this.fsw._readdirp(directory, {
      fileFilter: (entry) => wh.filterPath(entry),
      directoryFilter: (entry) => wh.filterDir(entry)
    });
    if (!stream)
      return;
    stream.on(STR_DATA, async (entry) => {
      if (this.fsw.closed) {
        stream = void 0;
        return;
      }
      const item = entry.path;
      let path9 = sysPath.join(directory, item);
      current.add(item);
      if (entry.stats.isSymbolicLink() && await this._handleSymlink(entry, directory, path9, item)) {
        return;
      }
      if (this.fsw.closed) {
        stream = void 0;
        return;
      }
      if (item === target || !target && !previous.has(item)) {
        this.fsw._incrReadyCount();
        path9 = sysPath.join(dir, sysPath.relative(dir, path9));
        this._addToNodeFs(path9, initialAdd, wh, depth + 1);
      }
    }).on(EV.ERROR, this._boundHandleError);
    return new Promise((resolve3, reject) => {
      if (!stream)
        return reject();
      stream.once(STR_END, () => {
        if (this.fsw.closed) {
          stream = void 0;
          return;
        }
        const wasThrottled = throttler ? throttler.clear() : false;
        resolve3(void 0);
        previous.getChildren().filter((item) => {
          return item !== directory && !current.has(item);
        }).forEach((item) => {
          this.fsw._remove(directory, item);
        });
        stream = void 0;
        if (wasThrottled)
          this._handleRead(directory, false, wh, target, dir, depth, throttler);
      });
    });
  }
  /**
   * Read directory to add / remove files from `@watched` list and re-read it on change.
   * @param dir fs path
   * @param stats
   * @param initialAdd
   * @param depth relative to user-supplied path
   * @param target child path targeted for watch
   * @param wh Common watch helpers for this path
   * @param realpath
   * @returns closer for the watcher instance.
   */
  async _handleDir(dir, stats, initialAdd, depth, target, wh, realpath2) {
    const parentDir = this.fsw._getWatchedDir(sysPath.dirname(dir));
    const tracked = parentDir.has(sysPath.basename(dir));
    if (!(initialAdd && this.fsw.options.ignoreInitial) && !target && !tracked) {
      this.fsw._emit(EV.ADD_DIR, dir, stats);
    }
    parentDir.add(sysPath.basename(dir));
    this.fsw._getWatchedDir(dir);
    let throttler;
    let closer;
    const oDepth = this.fsw.options.depth;
    if ((oDepth == null || depth <= oDepth) && !this.fsw._symlinkPaths.has(realpath2)) {
      if (!target) {
        await this._handleRead(dir, initialAdd, wh, target, dir, depth, throttler);
        if (this.fsw.closed)
          return;
      }
      closer = this._watchWithNodeFs(dir, (dirPath, stats2) => {
        if (stats2 && stats2.mtimeMs === 0)
          return;
        this._handleRead(dirPath, false, wh, target, dir, depth, throttler);
      });
    }
    return closer;
  }
  /**
   * Handle added file, directory, or glob pattern.
   * Delegates call to _handleFile / _handleDir after checks.
   * @param path to file or ir
   * @param initialAdd was the file added at watch instantiation?
   * @param priorWh depth relative to user-supplied path
   * @param depth Child path actually targeted for watch
   * @param target Child path actually targeted for watch
   */
  async _addToNodeFs(path9, initialAdd, priorWh, depth, target) {
    const ready = this.fsw._emitReady;
    if (this.fsw._isIgnored(path9) || this.fsw.closed) {
      ready();
      return false;
    }
    const wh = this.fsw._getWatchHelpers(path9);
    if (priorWh) {
      wh.filterPath = (entry) => priorWh.filterPath(entry);
      wh.filterDir = (entry) => priorWh.filterDir(entry);
    }
    try {
      const stats = await statMethods[wh.statMethod](wh.watchPath);
      if (this.fsw.closed)
        return;
      if (this.fsw._isIgnored(wh.watchPath, stats)) {
        ready();
        return false;
      }
      const follow = this.fsw.options.followSymlinks;
      let closer;
      if (stats.isDirectory()) {
        const absPath = sysPath.resolve(path9);
        const targetPath = follow ? await fsrealpath(path9) : path9;
        if (this.fsw.closed)
          return;
        closer = await this._handleDir(wh.watchPath, stats, initialAdd, depth, target, wh, targetPath);
        if (this.fsw.closed)
          return;
        if (absPath !== targetPath && targetPath !== void 0) {
          this.fsw._symlinkPaths.set(absPath, targetPath);
        }
      } else if (stats.isSymbolicLink()) {
        const targetPath = follow ? await fsrealpath(path9) : path9;
        if (this.fsw.closed)
          return;
        const parent = sysPath.dirname(wh.watchPath);
        this.fsw._getWatchedDir(parent).add(wh.watchPath);
        this.fsw._emit(EV.ADD, wh.watchPath, stats);
        closer = await this._handleDir(parent, stats, initialAdd, depth, path9, wh, targetPath);
        if (this.fsw.closed)
          return;
        if (targetPath !== void 0) {
          this.fsw._symlinkPaths.set(sysPath.resolve(path9), targetPath);
        }
      } else {
        closer = this._handleFile(wh.watchPath, stats, initialAdd);
      }
      ready();
      if (closer)
        this.fsw._addPathCloser(path9, closer);
      return false;
    } catch (error) {
      if (this.fsw._handleError(error)) {
        ready();
        return path9;
      }
    }
  }
};

// node_modules/chokidar/esm/index.js
var SLASH = "/";
var SLASH_SLASH = "//";
var ONE_DOT = ".";
var TWO_DOTS = "..";
var STRING_TYPE = "string";
var BACK_SLASH_RE = /\\/g;
var DOUBLE_SLASH_RE = /\/\//;
var DOT_RE = /\..*\.(sw[px])$|~$|\.subl.*\.tmp/;
var REPLACER_RE = /^\.[/\\]/;
function arrify(item) {
  return Array.isArray(item) ? item : [item];
}
var isMatcherObject = (matcher) => typeof matcher === "object" && matcher !== null && !(matcher instanceof RegExp);
function createPattern(matcher) {
  if (typeof matcher === "function")
    return matcher;
  if (typeof matcher === "string")
    return (string) => matcher === string;
  if (matcher instanceof RegExp)
    return (string) => matcher.test(string);
  if (typeof matcher === "object" && matcher !== null) {
    return (string) => {
      if (matcher.path === string)
        return true;
      if (matcher.recursive) {
        const relative3 = sysPath2.relative(matcher.path, string);
        if (!relative3) {
          return false;
        }
        return !relative3.startsWith("..") && !sysPath2.isAbsolute(relative3);
      }
      return false;
    };
  }
  return () => false;
}
function normalizePath(path9) {
  if (typeof path9 !== "string")
    throw new Error("string expected");
  path9 = sysPath2.normalize(path9);
  path9 = path9.replace(/\\/g, "/");
  let prepend = false;
  if (path9.startsWith("//"))
    prepend = true;
  const DOUBLE_SLASH_RE2 = /\/\//;
  while (path9.match(DOUBLE_SLASH_RE2))
    path9 = path9.replace(DOUBLE_SLASH_RE2, "/");
  if (prepend)
    path9 = "/" + path9;
  return path9;
}
function matchPatterns(patterns, testString, stats) {
  const path9 = normalizePath(testString);
  for (let index = 0; index < patterns.length; index++) {
    const pattern = patterns[index];
    if (pattern(path9, stats)) {
      return true;
    }
  }
  return false;
}
function anymatch(matchers, testString) {
  if (matchers == null) {
    throw new TypeError("anymatch: specify first argument");
  }
  const matchersArray = arrify(matchers);
  const patterns = matchersArray.map((matcher) => createPattern(matcher));
  if (testString == null) {
    return (testString2, stats) => {
      return matchPatterns(patterns, testString2, stats);
    };
  }
  return matchPatterns(patterns, testString);
}
var unifyPaths = (paths_) => {
  const paths = arrify(paths_).flat();
  if (!paths.every((p) => typeof p === STRING_TYPE)) {
    throw new TypeError(`Non-string provided as watch path: ${paths}`);
  }
  return paths.map(normalizePathToUnix);
};
var toUnix = (string) => {
  let str = string.replace(BACK_SLASH_RE, SLASH);
  let prepend = false;
  if (str.startsWith(SLASH_SLASH)) {
    prepend = true;
  }
  while (str.match(DOUBLE_SLASH_RE)) {
    str = str.replace(DOUBLE_SLASH_RE, SLASH);
  }
  if (prepend) {
    str = SLASH + str;
  }
  return str;
};
var normalizePathToUnix = (path9) => toUnix(sysPath2.normalize(toUnix(path9)));
var normalizeIgnored = (cwd = "") => (path9) => {
  if (typeof path9 === "string") {
    return normalizePathToUnix(sysPath2.isAbsolute(path9) ? path9 : sysPath2.join(cwd, path9));
  } else {
    return path9;
  }
};
var getAbsolutePath = (path9, cwd) => {
  if (sysPath2.isAbsolute(path9)) {
    return path9;
  }
  return sysPath2.join(cwd, path9);
};
var EMPTY_SET = Object.freeze(/* @__PURE__ */ new Set());
var DirEntry = class {
  constructor(dir, removeWatcher) {
    this.path = dir;
    this._removeWatcher = removeWatcher;
    this.items = /* @__PURE__ */ new Set();
  }
  add(item) {
    const { items } = this;
    if (!items)
      return;
    if (item !== ONE_DOT && item !== TWO_DOTS)
      items.add(item);
  }
  async remove(item) {
    const { items } = this;
    if (!items)
      return;
    items.delete(item);
    if (items.size > 0)
      return;
    const dir = this.path;
    try {
      await readdir3(dir);
    } catch (err2) {
      if (this._removeWatcher) {
        this._removeWatcher(sysPath2.dirname(dir), sysPath2.basename(dir));
      }
    }
  }
  has(item) {
    const { items } = this;
    if (!items)
      return;
    return items.has(item);
  }
  getChildren() {
    const { items } = this;
    if (!items)
      return [];
    return [...items.values()];
  }
  dispose() {
    this.items.clear();
    this.path = "";
    this._removeWatcher = EMPTY_FN;
    this.items = EMPTY_SET;
    Object.freeze(this);
  }
};
var STAT_METHOD_F = "stat";
var STAT_METHOD_L = "lstat";
var WatchHelper = class {
  constructor(path9, follow, fsw) {
    this.fsw = fsw;
    const watchPath = path9;
    this.path = path9 = path9.replace(REPLACER_RE, "");
    this.watchPath = watchPath;
    this.fullWatchPath = sysPath2.resolve(watchPath);
    this.dirParts = [];
    this.dirParts.forEach((parts) => {
      if (parts.length > 1)
        parts.pop();
    });
    this.followSymlinks = follow;
    this.statMethod = follow ? STAT_METHOD_F : STAT_METHOD_L;
  }
  entryPath(entry) {
    return sysPath2.join(this.watchPath, sysPath2.relative(this.watchPath, entry.fullPath));
  }
  filterPath(entry) {
    const { stats } = entry;
    if (stats && stats.isSymbolicLink())
      return this.filterDir(entry);
    const resolvedPath = this.entryPath(entry);
    return this.fsw._isntIgnored(resolvedPath, stats) && this.fsw._hasReadPermissions(stats);
  }
  filterDir(entry) {
    return this.fsw._isntIgnored(this.entryPath(entry), entry.stats);
  }
};
var FSWatcher = class extends EventEmitter {
  // Not indenting methods for history sake; for now.
  constructor(_opts = {}) {
    super();
    this.closed = false;
    this._closers = /* @__PURE__ */ new Map();
    this._ignoredPaths = /* @__PURE__ */ new Set();
    this._throttled = /* @__PURE__ */ new Map();
    this._streams = /* @__PURE__ */ new Set();
    this._symlinkPaths = /* @__PURE__ */ new Map();
    this._watched = /* @__PURE__ */ new Map();
    this._pendingWrites = /* @__PURE__ */ new Map();
    this._pendingUnlinks = /* @__PURE__ */ new Map();
    this._readyCount = 0;
    this._readyEmitted = false;
    const awf = _opts.awaitWriteFinish;
    const DEF_AWF = { stabilityThreshold: 2e3, pollInterval: 100 };
    const opts = {
      // Defaults
      persistent: true,
      ignoreInitial: false,
      ignorePermissionErrors: false,
      interval: 100,
      binaryInterval: 300,
      followSymlinks: true,
      usePolling: false,
      // useAsync: false,
      atomic: true,
      // NOTE: overwritten later (depends on usePolling)
      ..._opts,
      // Change format
      ignored: _opts.ignored ? arrify(_opts.ignored) : arrify([]),
      awaitWriteFinish: awf === true ? DEF_AWF : typeof awf === "object" ? { ...DEF_AWF, ...awf } : false
    };
    if (isIBMi)
      opts.usePolling = true;
    if (opts.atomic === void 0)
      opts.atomic = !opts.usePolling;
    const envPoll = process.env.CHOKIDAR_USEPOLLING;
    if (envPoll !== void 0) {
      const envLower = envPoll.toLowerCase();
      if (envLower === "false" || envLower === "0")
        opts.usePolling = false;
      else if (envLower === "true" || envLower === "1")
        opts.usePolling = true;
      else
        opts.usePolling = !!envLower;
    }
    const envInterval = process.env.CHOKIDAR_INTERVAL;
    if (envInterval)
      opts.interval = Number.parseInt(envInterval, 10);
    let readyCalls = 0;
    this._emitReady = () => {
      readyCalls++;
      if (readyCalls >= this._readyCount) {
        this._emitReady = EMPTY_FN;
        this._readyEmitted = true;
        process.nextTick(() => this.emit(EVENTS.READY));
      }
    };
    this._emitRaw = (...args) => this.emit(EVENTS.RAW, ...args);
    this._boundRemove = this._remove.bind(this);
    this.options = opts;
    this._nodeFsHandler = new NodeFsHandler(this);
    Object.freeze(opts);
  }
  _addIgnoredPath(matcher) {
    if (isMatcherObject(matcher)) {
      for (const ignored of this._ignoredPaths) {
        if (isMatcherObject(ignored) && ignored.path === matcher.path && ignored.recursive === matcher.recursive) {
          return;
        }
      }
    }
    this._ignoredPaths.add(matcher);
  }
  _removeIgnoredPath(matcher) {
    this._ignoredPaths.delete(matcher);
    if (typeof matcher === "string") {
      for (const ignored of this._ignoredPaths) {
        if (isMatcherObject(ignored) && ignored.path === matcher) {
          this._ignoredPaths.delete(ignored);
        }
      }
    }
  }
  // Public methods
  /**
   * Adds paths to be watched on an existing FSWatcher instance.
   * @param paths_ file or file list. Other arguments are unused
   */
  add(paths_, _origAdd, _internal) {
    const { cwd } = this.options;
    this.closed = false;
    this._closePromise = void 0;
    let paths = unifyPaths(paths_);
    if (cwd) {
      paths = paths.map((path9) => {
        const absPath = getAbsolutePath(path9, cwd);
        return absPath;
      });
    }
    paths.forEach((path9) => {
      this._removeIgnoredPath(path9);
    });
    this._userIgnored = void 0;
    if (!this._readyCount)
      this._readyCount = 0;
    this._readyCount += paths.length;
    Promise.all(paths.map(async (path9) => {
      const res = await this._nodeFsHandler._addToNodeFs(path9, !_internal, void 0, 0, _origAdd);
      if (res)
        this._emitReady();
      return res;
    })).then((results) => {
      if (this.closed)
        return;
      results.forEach((item) => {
        if (item)
          this.add(sysPath2.dirname(item), sysPath2.basename(_origAdd || item));
      });
    });
    return this;
  }
  /**
   * Close watchers or start ignoring events from specified paths.
   */
  unwatch(paths_) {
    if (this.closed)
      return this;
    const paths = unifyPaths(paths_);
    const { cwd } = this.options;
    paths.forEach((path9) => {
      if (!sysPath2.isAbsolute(path9) && !this._closers.has(path9)) {
        if (cwd)
          path9 = sysPath2.join(cwd, path9);
        path9 = sysPath2.resolve(path9);
      }
      this._closePath(path9);
      this._addIgnoredPath(path9);
      if (this._watched.has(path9)) {
        this._addIgnoredPath({
          path: path9,
          recursive: true
        });
      }
      this._userIgnored = void 0;
    });
    return this;
  }
  /**
   * Close watchers and remove all listeners from watched paths.
   */
  close() {
    if (this._closePromise) {
      return this._closePromise;
    }
    this.closed = true;
    this.removeAllListeners();
    const closers = [];
    this._closers.forEach((closerList) => closerList.forEach((closer) => {
      const promise = closer();
      if (promise instanceof Promise)
        closers.push(promise);
    }));
    this._streams.forEach((stream) => stream.destroy());
    this._userIgnored = void 0;
    this._readyCount = 0;
    this._readyEmitted = false;
    this._watched.forEach((dirent) => dirent.dispose());
    this._closers.clear();
    this._watched.clear();
    this._streams.clear();
    this._symlinkPaths.clear();
    this._throttled.clear();
    this._closePromise = closers.length ? Promise.all(closers).then(() => void 0) : Promise.resolve();
    return this._closePromise;
  }
  /**
   * Expose list of watched paths
   * @returns for chaining
   */
  getWatched() {
    const watchList = {};
    this._watched.forEach((entry, dir) => {
      const key = this.options.cwd ? sysPath2.relative(this.options.cwd, dir) : dir;
      const index = key || ONE_DOT;
      watchList[index] = entry.getChildren().sort();
    });
    return watchList;
  }
  emitWithAll(event, args) {
    this.emit(event, ...args);
    if (event !== EVENTS.ERROR)
      this.emit(EVENTS.ALL, event, ...args);
  }
  // Common helpers
  // --------------
  /**
   * Normalize and emit events.
   * Calling _emit DOES NOT MEAN emit() would be called!
   * @param event Type of event
   * @param path File or directory path
   * @param stats arguments to be passed with event
   * @returns the error if defined, otherwise the value of the FSWatcher instance's `closed` flag
   */
  async _emit(event, path9, stats) {
    if (this.closed)
      return;
    const opts = this.options;
    if (isWindows)
      path9 = sysPath2.normalize(path9);
    if (opts.cwd)
      path9 = sysPath2.relative(opts.cwd, path9);
    const args = [path9];
    if (stats != null)
      args.push(stats);
    const awf = opts.awaitWriteFinish;
    let pw;
    if (awf && (pw = this._pendingWrites.get(path9))) {
      pw.lastChange = /* @__PURE__ */ new Date();
      return this;
    }
    if (opts.atomic) {
      if (event === EVENTS.UNLINK) {
        this._pendingUnlinks.set(path9, [event, ...args]);
        setTimeout(() => {
          this._pendingUnlinks.forEach((entry, path10) => {
            this.emit(...entry);
            this.emit(EVENTS.ALL, ...entry);
            this._pendingUnlinks.delete(path10);
          });
        }, typeof opts.atomic === "number" ? opts.atomic : 100);
        return this;
      }
      if (event === EVENTS.ADD && this._pendingUnlinks.has(path9)) {
        event = EVENTS.CHANGE;
        this._pendingUnlinks.delete(path9);
      }
    }
    if (awf && (event === EVENTS.ADD || event === EVENTS.CHANGE) && this._readyEmitted) {
      const awfEmit = (err2, stats2) => {
        if (err2) {
          event = EVENTS.ERROR;
          args[0] = err2;
          this.emitWithAll(event, args);
        } else if (stats2) {
          if (args.length > 1) {
            args[1] = stats2;
          } else {
            args.push(stats2);
          }
          this.emitWithAll(event, args);
        }
      };
      this._awaitWriteFinish(path9, awf.stabilityThreshold, event, awfEmit);
      return this;
    }
    if (event === EVENTS.CHANGE) {
      const isThrottled = !this._throttle(EVENTS.CHANGE, path9, 50);
      if (isThrottled)
        return this;
    }
    if (opts.alwaysStat && stats === void 0 && (event === EVENTS.ADD || event === EVENTS.ADD_DIR || event === EVENTS.CHANGE)) {
      const fullPath = opts.cwd ? sysPath2.join(opts.cwd, path9) : path9;
      let stats2;
      try {
        stats2 = await stat4(fullPath);
      } catch (err2) {
      }
      if (!stats2 || this.closed)
        return;
      args.push(stats2);
    }
    this.emitWithAll(event, args);
    return this;
  }
  /**
   * Common handler for errors
   * @returns The error if defined, otherwise the value of the FSWatcher instance's `closed` flag
   */
  _handleError(error) {
    const code = error && error.code;
    if (error && code !== "ENOENT" && code !== "ENOTDIR" && (!this.options.ignorePermissionErrors || code !== "EPERM" && code !== "EACCES")) {
      this.emit(EVENTS.ERROR, error);
    }
    return error || this.closed;
  }
  /**
   * Helper utility for throttling
   * @param actionType type being throttled
   * @param path being acted upon
   * @param timeout duration of time to suppress duplicate actions
   * @returns tracking object or false if action should be suppressed
   */
  _throttle(actionType, path9, timeout) {
    if (!this._throttled.has(actionType)) {
      this._throttled.set(actionType, /* @__PURE__ */ new Map());
    }
    const action = this._throttled.get(actionType);
    if (!action)
      throw new Error("invalid throttle");
    const actionPath = action.get(path9);
    if (actionPath) {
      actionPath.count++;
      return false;
    }
    let timeoutObject;
    const clear = () => {
      const item = action.get(path9);
      const count = item ? item.count : 0;
      action.delete(path9);
      clearTimeout(timeoutObject);
      if (item)
        clearTimeout(item.timeoutObject);
      return count;
    };
    timeoutObject = setTimeout(clear, timeout);
    const thr = { timeoutObject, clear, count: 0 };
    action.set(path9, thr);
    return thr;
  }
  _incrReadyCount() {
    return this._readyCount++;
  }
  /**
   * Awaits write operation to finish.
   * Polls a newly created file for size variations. When files size does not change for 'threshold' milliseconds calls callback.
   * @param path being acted upon
   * @param threshold Time in milliseconds a file size must be fixed before acknowledging write OP is finished
   * @param event
   * @param awfEmit Callback to be called when ready for event to be emitted.
   */
  _awaitWriteFinish(path9, threshold, event, awfEmit) {
    const awf = this.options.awaitWriteFinish;
    if (typeof awf !== "object")
      return;
    const pollInterval = awf.pollInterval;
    let timeoutHandler;
    let fullPath = path9;
    if (this.options.cwd && !sysPath2.isAbsolute(path9)) {
      fullPath = sysPath2.join(this.options.cwd, path9);
    }
    const now = /* @__PURE__ */ new Date();
    const writes = this._pendingWrites;
    function awaitWriteFinishFn(prevStat) {
      statcb(fullPath, (err2, curStat) => {
        if (err2 || !writes.has(path9)) {
          if (err2 && err2.code !== "ENOENT")
            awfEmit(err2);
          return;
        }
        const now2 = Number(/* @__PURE__ */ new Date());
        if (prevStat && curStat.size !== prevStat.size) {
          writes.get(path9).lastChange = now2;
        }
        const pw = writes.get(path9);
        const df = now2 - pw.lastChange;
        if (df >= threshold) {
          writes.delete(path9);
          awfEmit(void 0, curStat);
        } else {
          timeoutHandler = setTimeout(awaitWriteFinishFn, pollInterval, curStat);
        }
      });
    }
    if (!writes.has(path9)) {
      writes.set(path9, {
        lastChange: now,
        cancelWait: () => {
          writes.delete(path9);
          clearTimeout(timeoutHandler);
          return event;
        }
      });
      timeoutHandler = setTimeout(awaitWriteFinishFn, pollInterval);
    }
  }
  /**
   * Determines whether user has asked to ignore this path.
   */
  _isIgnored(path9, stats) {
    if (this.options.atomic && DOT_RE.test(path9))
      return true;
    if (!this._userIgnored) {
      const { cwd } = this.options;
      const ign = this.options.ignored;
      const ignored = (ign || []).map(normalizeIgnored(cwd));
      const ignoredPaths = [...this._ignoredPaths];
      const list = [...ignoredPaths.map(normalizeIgnored(cwd)), ...ignored];
      this._userIgnored = anymatch(list, void 0);
    }
    return this._userIgnored(path9, stats);
  }
  _isntIgnored(path9, stat7) {
    return !this._isIgnored(path9, stat7);
  }
  /**
   * Provides a set of common helpers and properties relating to symlink handling.
   * @param path file or directory pattern being watched
   */
  _getWatchHelpers(path9) {
    return new WatchHelper(path9, this.options.followSymlinks, this);
  }
  // Directory helpers
  // -----------------
  /**
   * Provides directory tracking objects
   * @param directory path of the directory
   */
  _getWatchedDir(directory) {
    const dir = sysPath2.resolve(directory);
    if (!this._watched.has(dir))
      this._watched.set(dir, new DirEntry(dir, this._boundRemove));
    return this._watched.get(dir);
  }
  // File helpers
  // ------------
  /**
   * Check for read permissions: https://stackoverflow.com/a/11781404/1358405
   */
  _hasReadPermissions(stats) {
    if (this.options.ignorePermissionErrors)
      return true;
    return Boolean(Number(stats.mode) & 256);
  }
  /**
   * Handles emitting unlink events for
   * files and directories, and via recursion, for
   * files and directories within directories that are unlinked
   * @param directory within which the following item is located
   * @param item      base path of item/directory
   */
  _remove(directory, item, isDirectory) {
    const path9 = sysPath2.join(directory, item);
    const fullPath = sysPath2.resolve(path9);
    isDirectory = isDirectory != null ? isDirectory : this._watched.has(path9) || this._watched.has(fullPath);
    if (!this._throttle("remove", path9, 100))
      return;
    if (!isDirectory && this._watched.size === 1) {
      this.add(directory, item, true);
    }
    const wp = this._getWatchedDir(path9);
    const nestedDirectoryChildren = wp.getChildren();
    nestedDirectoryChildren.forEach((nested) => this._remove(path9, nested));
    const parent = this._getWatchedDir(directory);
    const wasTracked = parent.has(item);
    parent.remove(item);
    if (this._symlinkPaths.has(fullPath)) {
      this._symlinkPaths.delete(fullPath);
    }
    let relPath = path9;
    if (this.options.cwd)
      relPath = sysPath2.relative(this.options.cwd, path9);
    if (this.options.awaitWriteFinish && this._pendingWrites.has(relPath)) {
      const event = this._pendingWrites.get(relPath).cancelWait();
      if (event === EVENTS.ADD)
        return;
    }
    this._watched.delete(path9);
    this._watched.delete(fullPath);
    const eventName = isDirectory ? EVENTS.UNLINK_DIR : EVENTS.UNLINK;
    if (wasTracked && !this._isIgnored(path9))
      this._emit(eventName, path9);
    this._closePath(path9);
  }
  /**
   * Closes all watchers for a path
   */
  _closePath(path9) {
    this._closeFile(path9);
    const dir = sysPath2.dirname(path9);
    this._getWatchedDir(dir).remove(sysPath2.basename(path9));
  }
  /**
   * Closes only file-specific watchers
   */
  _closeFile(path9) {
    const closers = this._closers.get(path9);
    if (!closers)
      return;
    closers.forEach((closer) => closer());
    this._closers.delete(path9);
  }
  _addPathCloser(path9, closer) {
    if (!closer)
      return;
    let list = this._closers.get(path9);
    if (!list) {
      list = [];
      this._closers.set(path9, list);
    }
    list.push(closer);
  }
  _readdirp(root, opts) {
    if (this.closed)
      return;
    const options = { type: EVENTS.ALL, alwaysStat: true, lstat: true, ...opts, depth: 0 };
    let stream = readdirp(root, options);
    this._streams.add(stream);
    stream.once(STR_CLOSE, () => {
      stream = void 0;
    });
    stream.once(STR_END, () => {
      if (stream) {
        this._streams.delete(stream);
        stream = void 0;
      }
    });
    return stream;
  }
};
function watch(paths, options = {}) {
  const watcher = new FSWatcher(options);
  watcher.add(paths);
  return watcher;
}
var esm_default = { watch, FSWatcher };

// src/deletion-sync.mjs
import { randomUUID as randomUUID2 } from "node:crypto";

// src/fs-adapter.mjs
import path3 from "node:path";
import { homedir as homedir2 } from "node:os";
import { spawn } from "node:child_process";
import { lstat as lstat4, mkdir as mkdir2, mkdtemp, readFile as readFile2, readdir as readdir4, rename as rename2, link, rm, rmdir, stat as stat5, writeFile as writeFile2 } from "node:fs/promises";
var MAX_TEXT_BYTES = 2 * 1024 * 1024;
var MAX_BINARY_BYTES2 = 50 * 1024 * 1024;
function shQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}
function validateRelative(relative3) {
  if (!relative3 || typeof relative3 !== "string" || relative3.includes("\\") || relative3.split("/").some((p) => !p || p === "." || p === "..") || path3.posix.isAbsolute(relative3)) {
    throw new SyncError("invalid_path", "\u6587\u4EF6\u8DEF\u5F84\u65E0\u6548\u3002");
  }
  return relative3;
}
function localFilePath(root, relative3) {
  validateRelative(relative3);
  const file = path3.resolve(root, relative3);
  if (!file.startsWith(path3.resolve(root) + path3.sep)) throw new SyncError("invalid_path", "\u6587\u4EF6\u4E0D\u80FD\u4F4D\u4E8E\u7ED1\u5B9A\u76EE\u5F55\u5916\u3002");
  return file;
}
function remoteFilePath(root, relative3) {
  validateRelative(relative3);
  const normalizedRoot = path3.posix.resolve(root);
  const file = path3.posix.resolve(normalizedRoot, relative3);
  const prefix = normalizedRoot === "/" ? "/" : normalizedRoot + "/";
  if (!file.startsWith(prefix)) throw new SyncError("invalid_path", "\u6587\u4EF6\u4E0D\u80FD\u4F4D\u4E8E\u7ED1\u5B9A\u76EE\u5F55\u5916\u3002");
  return file;
}
function runSshCommand(target, script, { stdin = "", timeoutMs = 2e4 } = {}) {
  return new Promise((resolve3, reject) => {
    const args = [
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "ConnectTimeout=8"
    ];
    if (target.sshPort) args.push("-p", String(target.sshPort));
    args.push("--", target.sshHost, "sh", "-s");
    const child = spawn("ssh", args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const outChunks = [];
    const errChunks = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(Object.assign(Error(`SSH connection to ${target.sshHost} timed out.`), { code: "ETIMEDOUT" }));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => outChunks.push(chunk));
    child.stderr.on("data", (chunk) => errChunks.push(chunk));
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve3({
        code: code ?? 1,
        stdout: Buffer.concat(outChunks),
        stderr: Buffer.concat(errChunks).toString("utf8")
      });
    });
    child.stdin.on("error", () => {
    });
    child.stdin.end(script + (stdin ? "\n" + stdin : ""));
  });
}
function createLocalFs() {
  const fs = {
    isRemote: false,
    hostKey: "local",
    isAbsolute: (p) => typeof p === "string" && path3.isAbsolute(p),
    resolve: (p) => path3.resolve(p),
    join: (...parts) => path3.join(...parts),
    dirname: (p) => path3.dirname(p),
    basename: (p) => path3.basename(p),
    resolveFile: (root, rel) => localFilePath(root, rel),
    async stat(p) {
      const info = await stat5(p);
      return { isDirectory: info.isDirectory(), isFile: info.isFile(), isSymbolicLink: info.isSymbolicLink(), size: info.size, mtimeMs: info.mtimeMs, mode: info.mode, dev: info.dev, ino: info.ino };
    },
    async lstat(p) {
      const info = await lstat4(p);
      return { isDirectory: info.isDirectory(), isFile: info.isFile(), isSymbolicLink: info.isSymbolicLink(), size: info.size, mtimeMs: info.mtimeMs, mode: info.mode, dev: info.dev, ino: info.ino };
    },
    async mkdir(dir, options) {
      await mkdir2(dir, options);
    },
    async isDirEmpty(dir) {
      let info;
      try {
        info = await lstat4(dir);
      } catch (error) {
        if (error.code === "ENOENT") return true;
        throw error;
      }
      if (!info.isDirectory()) throw new SyncError("upload_input", "\u8BF7\u9009\u62E9\u4E00\u4E2A\u6709\u6548\u7684\u672C\u5730\u6587\u4EF6\u5939\u3002");
      const entries = await readdir4(dir);
      return entries.length === 0;
    },
    async listDir(requested) {
      const directory = path3.resolve(requested ?? homedir2());
      const parent = path3.dirname(directory);
      let entries;
      try {
        entries = await readdir4(directory, { withFileTypes: true });
      } catch {
        throw Error("\u65E0\u6CD5\u8BFB\u53D6\u6B64\u76EE\u5F55\uFF0C\u8BF7\u68C0\u67E5\u8BBF\u95EE\u6743\u9650\u6216\u9009\u62E9\u5176\u4ED6\u76EE\u5F55\u3002");
      }
      const children = entries.filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name, void 0, { numeric: true })).map((entry) => ({ name: entry.name, path: path3.join(directory, entry.name) }));
      const places = [{ name: "\u4E3B\u76EE\u5F55", path: homedir2() }];
      if (process.platform === "win32" && directory === parent) {
        const drives = await Promise.all("ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map(async (letter) => {
          const root = letter + ":\\";
          return (await stat5(root).catch(() => null))?.isDirectory() ? { name: root, path: root } : null;
        }));
        places.push(...drives.filter(Boolean));
      }
      return { directory, parent: parent === directory ? null : parent, children, places };
    },
    async listTree(root, maxItems = 1e3, { strict = false } = {}) {
      const budget = { count: 0, truncated: false };
      const walk = async (dir, prefix = "") => {
        let entries;
        try {
          entries = await readdir4(dir, { withFileTypes: true });
        } catch (error) {
          if (strict) throw error;
          return [];
        }
        const dirs = [];
        const files = [];
        for (const entry of entries) {
          if (budget.count >= maxItems) {
            budget.truncated = true;
            break;
          }
          if (entry.name === ".git" || entry.name === "node_modules" || entry.name.startsWith(".latex-sync-") || /^(Thumbs\.db|desktop\.ini)$/i.test(entry.name)) continue;
          if (entry.isSymbolicLink()) continue;
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          const full = path3.join(dir, entry.name);
          if (entry.isDirectory()) {
            budget.count++;
            dirs.push({ name: entry.name, path: rel, kind: "dir", children: await walk(full, rel) });
          } else if (entry.isFile()) {
            budget.count++;
            const info = await lstat4(full).catch(() => null);
            files.push({ name: entry.name, path: rel, kind: "file", size: info?.size ?? 0 });
          }
        }
        dirs.sort((a, b) => a.name.localeCompare(b.name, void 0, { numeric: true }));
        files.sort((a, b) => a.name.localeCompare(b.name, void 0, { numeric: true }));
        return [...dirs, ...files];
      };
      return { root, entries: await walk(root), truncated: budget.truncated };
    },
    async readTextSnapshot(root, relative3) {
      const file = localFilePath(root, relative3);
      let current = path3.resolve(root);
      for (const part of relative3.split("/")) {
        current = path3.join(current, part);
        if ((await lstat4(current)).isSymbolicLink()) throw new SyncError("symlink", "\u4E0D\u8DDF\u968F\u7A3F\u4EF6\u76EE\u5F55\u4E2D\u7684\u7B26\u53F7\u94FE\u63A5\u3002");
      }
      const info = await lstat4(file);
      if (!info.isFile() || info.size > MAX_TEXT_BYTES) throw new SyncError("invalid_file", "\u4EC5\u540C\u6B65\u4E0D\u8D85\u8FC7 2 MiB \u7684\u666E\u901A\u6587\u672C\u6587\u4EF6\u3002");
      const raw = await readFile2(file);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw).replace(/\r\n/g, "\n");
      return { file, text, raw, mode: info.mode };
    },
    async readBinary(root, relative3) {
      const file = localFilePath(root, relative3);
      let current = path3.resolve(root);
      for (const part of relative3.split("/")) {
        current = path3.join(current, part);
        if ((await lstat4(current)).isSymbolicLink()) throw new SyncError("symlink", "\u4E0D\u8DDF\u968F\u7A3F\u4EF6\u76EE\u5F55\u4E2D\u7684\u7B26\u53F7\u94FE\u63A5\u3002");
      }
      const info = await lstat4(file);
      if (!info.isFile() || info.size > MAX_BINARY_BYTES2) throw new SyncError("invalid_file", "\u4EC5\u652F\u6301\u4E0D\u8D85\u8FC7 50 MiB \u7684\u666E\u901A\u6587\u4EF6\u3002");
      const buffer = await readFile2(file);
      return { file, buffer, mode: info.mode };
    },
    async writeText(root, relative3, text, { exclusive = true } = {}) {
      const target = localFilePath(root, relative3);
      let parent = path3.resolve(root);
      for (const part of relative3.split("/").slice(0, -1)) {
        parent = path3.join(parent, part);
        await mkdir2(parent, { recursive: true });
        if ((await lstat4(parent)).isSymbolicLink()) throw new SyncError("symlink", "\u521D\u59CB\u62C9\u53D6\u4E0D\u8DDF\u968F\u672C\u5730\u7B26\u53F7\u94FE\u63A5\u3002");
      }
      await writeFile2(target, text, { encoding: "utf8", flag: exclusive ? "wx" : "w" });
    },
    async replaceText(root, relative3, expected, text) {
      const { file } = expected;
      const staging = await mkdtemp(path3.join(path3.dirname(file), ".latex-sync-"));
      const original = path3.join(staging, "original");
      const replacement = path3.join(staging, "replacement");
      let preserve = false;
      try {
        const content = expected.raw.includes(Buffer.from("\r\n")) ? text.replace(/\n/g, "\r\n") : text;
        if (Buffer.byteLength(content) > MAX_TEXT_BYTES) throw new SyncError("invalid_file", "\u8FDC\u7AEF\u6587\u672C\u6587\u4EF6\u8D85\u8FC7 2 MiB\u3002");
        await writeFile2(replacement, content, { encoding: "utf8", mode: expected.mode & 511, flag: "wx" });
        const latest = await fs.readTextSnapshot(root, relative3);
        if (!latest.raw.equals(expected.raw)) throw new SyncError("conflict", "\u62C9\u53D6\u671F\u95F4\u672C\u5730\u6587\u4EF6\u4E5F\u53D1\u751F\u4FEE\u6539\uFF0C\u5DF2\u6682\u505C\u540C\u6B65\u3002");
        await rename2(file, original);
        try {
          const info = await lstat4(original);
          if (!info.isFile() || !(await readFile2(original)).equals(expected.raw)) {
            throw new SyncError("conflict", "\u62C9\u53D6\u671F\u95F4\u672C\u5730\u6587\u4EF6\u4E5F\u53D1\u751F\u4FEE\u6539\uFF0C\u5DF2\u6682\u505C\u540C\u6B65\u3002");
          }
          await link(replacement, file);
        } catch (error) {
          try {
            await link(original, file);
          } catch (restore) {
            preserve = true;
            if (restore.code === "EEXIST") throw new SyncError("conflict", `\u62C9\u53D6\u671F\u95F4\u672C\u5730\u6587\u4EF6\u88AB\u91CD\u65B0\u4FDD\u5B58\u3002\u539F\u6587\u4EF6\u4FDD\u7559\u5728 ${original}\uFF0C\u8BF7\u6838\u5BF9\u540E\u91CD\u542F\u540C\u6B65\u3002`);
            throw new SyncError("uncertain", `\u65E0\u6CD5\u6062\u590D\u672C\u5730\u6587\u4EF6\u3002\u539F\u6587\u4EF6\u4FDD\u7559\u5728 ${original}\uFF0C\u8BF7\u624B\u52A8\u6062\u590D\u3002`);
          }
          throw error;
        }
      } finally {
        if (!preserve) await rm(staging, { recursive: true, force: true }).catch(() => {
        });
      }
    },
    async writeBinary(root, relative3, buffer, { exclusive = true } = {}) {
      const target = localFilePath(root, relative3);
      let parent = path3.resolve(root);
      for (const part of relative3.split("/").slice(0, -1)) {
        parent = path3.join(parent, part);
        await mkdir2(parent, { recursive: true });
        if ((await lstat4(parent)).isSymbolicLink()) throw new SyncError("symlink", "\u521D\u59CB\u62C9\u53D6\u4E0D\u8DDF\u968F\u672C\u5730\u7B26\u53F7\u94FE\u63A5\u3002");
      }
      await writeFile2(target, buffer, { flag: exclusive ? "wx" : "w" });
    },
    async replaceBinary(root, relative3, expected, buffer) {
      const { file } = expected;
      const staging = await mkdtemp(path3.join(path3.dirname(file), ".latex-sync-"));
      const original = path3.join(staging, "original");
      const replacement = path3.join(staging, "replacement");
      let preserve = false;
      try {
        await writeFile2(replacement, buffer, { mode: expected.mode & 511, flag: "wx" });
        const latest = await fs.readBinary(root, relative3);
        if (!latest.buffer.equals(expected.buffer)) throw new SyncError("conflict", "\u62C9\u53D6\u671F\u95F4\u672C\u5730\u6587\u4EF6\u4E5F\u53D1\u751F\u4FEE\u6539\uFF0C\u5DF2\u6682\u505C\u540C\u6B65\u3002");
        await rename2(file, original);
        try {
          await link(replacement, file);
        } catch (error) {
          try {
            await link(original, file);
          } catch {
            preserve = true;
            throw new SyncError("uncertain", `\u65E0\u6CD5\u6062\u590D\u672C\u5730\u6587\u4EF6\u3002\u539F\u6587\u4EF6\u4FDD\u7559\u5728 ${original}\uFF0C\u8BF7\u624B\u52A8\u6062\u590D\u3002`);
          }
          throw error;
        }
      } finally {
        if (!preserve) await rm(staging, { recursive: true, force: true }).catch(() => {
        });
      }
    },
    async rename(from, to) {
      await rename2(from, to);
    },
    async quarantine(directory) {
      const parent = path3.dirname(directory);
      if (parent === directory) throw Error("A filesystem root cannot be moved.");
      const recovery = await mkdtemp(path3.join(parent, ".latex-sync-trash-"));
      const destination = path3.join(recovery, path3.basename(directory));
      try {
        await rename2(directory, destination);
      } catch (error) {
        await rmdir(recovery).catch(() => {
        });
        throw error;
      }
      return destination;
    },
    async folderIdentity(directory) {
      try {
        const info = await lstat4(directory, { bigint: true });
        return info.isDirectory() ? `${info.dev}:${info.ino}` : false;
      } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
        return false;
      }
    },
    async childIdentity(root, relative3) {
      let current = root;
      let identity;
      for (const segment of relative3.split("/")) {
        if (!segment || [".", ".."].includes(segment) || /[\\:*?"<>|]/.test(segment)) return false;
        current = path3.join(current, segment);
        identity = await fs.folderIdentity(current);
        if (!identity) return identity;
      }
      return identity;
    }
  };
  return fs;
}
function createSshFs(target, { exec = runSshCommand } = {}) {
  const hostKey = target.sshPort ? `${target.sshHost}:${target.sshPort}` : target.sshHost;
  const run = async (script, options) => {
    const res = await exec(target, script, options);
    return res;
  };
  const sshFs = {
    isRemote: true,
    hostKey,
    target,
    isAbsolute: (p) => typeof p === "string" && path3.posix.isAbsolute(p),
    resolve: (p) => path3.posix.resolve(p),
    join: (...parts) => path3.posix.join(...parts),
    dirname: (p) => path3.posix.dirname(p),
    basename: (p) => path3.posix.basename(p),
    resolveFile: (root, rel) => remoteFilePath(root, rel),
    async testConnection() {
      try {
        const res = await run('printf "OK\\n"', { timeoutMs: 1e4 });
        if (res.code === 0 && res.stdout.toString("utf8").trim() === "OK") {
          return { reachable: true, message: `\u5DF2\u901A\u8FC7 SSH \u8FDE\u63A5\u5230 ${target.sshHost}` };
        }
        return { reachable: false, message: `\u65E0\u6CD5\u901A\u8FC7 SSH \u8FDE\u63A5\u5230 ${target.sshHost}\uFF0C\u8BF7\u68C0\u67E5 SSH \u514D\u5BC6\u767B\u5F55\u914D\u7F6E\u3002` };
      } catch {
        return { reachable: false, message: `\u65E0\u6CD5\u901A\u8FC7 SSH \u8FDE\u63A5\u5230 ${target.sshHost}\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u4E0E SSH \u914D\u7F6E\u3002` };
      }
    },
    async lstat(p) {
      const q = shQuote(p);
      const res = await run(`
if [ -L ${q} ]; then printf "L\\n"; exit 0; fi
if [ ! -e ${q} ]; then exit 2; fi
if [ -d ${q} ]; then
  id=$(stat -c '%d:%i' ${q} 2>/dev/null || stat -f '%d:%i' ${q} 2>/dev/null || echo '0:0')
  printf "D\\t%s\\n" "$id"
elif [ -f ${q} ]; then
  meta=$(stat -c '%s:%Y:%d:%i' ${q} 2>/dev/null || stat -f '%z:%m:%d:%i' ${q} 2>/dev/null || echo '0:0:0:0')
  printf "F\\t%s\\n" "$meta"
else
  printf "O\\n"
fi
`);
      if (res.code === 2) throw Object.assign(Error("ENOENT"), { code: "ENOENT" });
      if (res.code !== 0) throw Error("\u65E0\u6CD5\u8BBF\u95EE\u8FDC\u7A0B\u8DEF\u5F84\u3002");
      const line = res.stdout.toString("utf8").trim();
      if (line === "L") return { isDirectory: false, isFile: false, isSymbolicLink: true, size: 0, mtimeMs: 0, mode: 420, dev: 0, ino: 0 };
      if (line.startsWith("D	")) {
        const [dev, ino] = line.slice(2).split(":");
        return { isDirectory: true, isFile: false, isSymbolicLink: false, size: 0, mtimeMs: 0, mode: 493, dev, ino };
      }
      if (line.startsWith("F	")) {
        const [size, mtimeSec, dev, ino] = line.slice(2).split(":");
        return { isDirectory: false, isFile: true, isSymbolicLink: false, size: Number(size) || 0, mtimeMs: (Number(mtimeSec) || 0) * 1e3, mode: 420, dev, ino };
      }
      return { isDirectory: false, isFile: false, isSymbolicLink: false, size: 0, mtimeMs: 0, mode: 420, dev: 0, ino: 0 };
    },
    async stat(p) {
      return sshFs.lstat(p);
    },
    async mkdir(dir, { recursive = false } = {}) {
      const q = shQuote(dir);
      const script = recursive ? `mkdir -p -- ${q}` : `if [ -e ${q} ] || [ -L ${q} ]; then exit 17; fi; mkdir -- ${q}`;
      const res = await run(script);
      if (res.code === 17) throw Object.assign(Error("EEXIST"), { code: "EEXIST" });
      if (res.code !== 0) throw Error("\u65E0\u6CD5\u5728\u8FDC\u7A0B\u4E3B\u673A\u65B0\u5EFA\u6587\u4EF6\u5939\u3002");
    },
    async isDirEmpty(dir) {
      const q = shQuote(dir);
      const res = await run(`
if [ ! -e ${q} ] && [ ! -L ${q} ]; then printf "EMPTY\\n"; exit 0; fi
if [ ! -d ${q} ] || [ -L ${q} ]; then exit 20; fi
found=$(ls -A -- ${q} 2>/dev/null | head -n 1)
if [ -z "$found" ]; then printf "EMPTY\\n"; else printf "NONEMPTY\\n"; fi
`);
      if (res.code === 20) throw new SyncError("upload_input", "\u8BF7\u9009\u62E9\u4E00\u4E2A\u6709\u6548\u7684\u8FDC\u7A0B\u6587\u4EF6\u5939\u3002");
      if (res.code !== 0) throw Error("\u65E0\u6CD5\u8BFB\u53D6\u8FDC\u7A0B\u76EE\u5F55\u3002");
      return res.stdout.toString("utf8").trim() === "EMPTY";
    },
    async listDir(requested) {
      const reqPart = requested ? shQuote(requested) : '""';
      const res = await run(`
home_dir="$HOME"
req=${reqPart}
target="$req"
if [ -z "$target" ]; then target="$home_dir"; fi
if [ ! -d "$target" ]; then exit 2; fi
target=$(cd -- "$target" 2>/dev/null && pwd -P) || exit 2
printf "DIR\\t%s\\n" "$target"
printf "HOME\\t%s\\n" "$home_dir"
for entry in "$target"/* "$target"/.[!.]* "$target"/..?*; do
  [ -e "$entry" ] || continue
  [ -d "$entry" ] || continue
  [ -L "$entry" ] && continue
  base=$(basename -- "$entry")
  printf "CHILD\\t%s\\n" "$base"
done
`);
      if (res.code !== 0) throw Error("\u65E0\u6CD5\u8BFB\u53D6\u6B64\u8FDC\u7A0B\u76EE\u5F55\uFF0C\u8BF7\u68C0\u67E5\u8BBF\u95EE\u6743\u9650\u6216\u9009\u62E9\u5176\u4ED6\u76EE\u5F55\u3002");
      const lines = res.stdout.toString("utf8").split(/\r?\n/).filter(Boolean);
      let directory = requested || "/", home = "/";
      const names = [];
      for (const line of lines) {
        const [kind, ...rest] = line.split("	");
        const value = rest.join("	");
        if (kind === "DIR") directory = value;
        else if (kind === "HOME") home = value;
        else if (kind === "CHILD" && value) names.push(value);
      }
      names.sort((a, b) => a.localeCompare(b, void 0, { numeric: true }));
      const parent = path3.posix.dirname(directory);
      const places = [{ name: "\u4E3B\u76EE\u5F55", path: home }];
      return {
        directory,
        parent: parent === directory ? null : parent,
        children: names.map((name) => ({ name, path: path3.posix.join(directory, name) })),
        places
      };
    },
    async listTree(root, maxItems = 1e3, { strict = false } = {}) {
      const q = shQuote(path3.posix.resolve(root));
      const res = await run(`
root=${q}
if [ ! -d "$root" ]; then exit 2; fi
cd -- "$root" || exit 2
find . -mindepth 1 \\( -name '.git' -o -name 'node_modules' -o -name '.latex-sync-*' \\) -prune -o \\( -type d -printf 'D\\t%P\\n' -o -type f -printf 'F\\t%s\\t%P\\n' \\) 2>/dev/null${maxItems === Infinity ? "" : ` | head -n ${maxItems + 1}`}
`);
      if (res.code !== 0) {
        if (strict) throw new SyncError("invalid_file", "\u65E0\u6CD5\u5B8C\u6574\u626B\u63CF\u5DE5\u4F5C\u533A\u76EE\u5F55\u3002");
        return { root, entries: [], truncated: false };
      }
      const lines = res.stdout.toString("utf8").split(/\r?\n/).filter(Boolean);
      if (strict && lines.some((line) => !/^(?:D\t[^\t]+|F\t\d+\t[^\t]+)$/.test(line))) {
        throw new SyncError("invalid_file", "\u76EE\u5F55\u5305\u542B\u65E0\u6CD5\u5B89\u5168\u8BC6\u522B\u7684\u8DEF\u5F84\u3002");
      }
      const truncated = lines.length > maxItems;
      const sliced = lines.slice(0, maxItems);
      const rootNode = { children: /* @__PURE__ */ new Map() };
      const ensureDir = (relPath) => {
        const parts = relPath.split("/").filter(Boolean);
        let cur = rootNode;
        let acc = "";
        for (const part of parts) {
          acc = acc ? `${acc}/${part}` : part;
          if (!cur.children.has(part)) {
            cur.children.set(part, { name: part, path: acc, kind: "dir", children: /* @__PURE__ */ new Map() });
          }
          cur = cur.children.get(part);
        }
        return cur;
      };
      for (const line of sliced) {
        const parts = line.split("	");
        if (parts[0] === "D" && parts[1]) {
          ensureDir(parts[1]);
        } else if (parts[0] === "F" && parts[2]) {
          const rel = parts[2];
          const base = path3.posix.basename(rel);
          if (/^(Thumbs\.db|desktop\.ini)$/i.test(base)) continue;
          const dirPart = path3.posix.dirname(rel);
          const parentNode = dirPart === "." ? rootNode : ensureDir(dirPart);
          parentNode.children.set(base, { name: base, path: rel, kind: "file", size: Number(parts[1]) || 0 });
        }
      }
      const serialize = (map) => {
        const dirs = [];
        const files = [];
        for (const node of map.values()) {
          if (node.kind === "dir") dirs.push({ name: node.name, path: node.path, kind: "dir", children: serialize(node.children) });
          else files.push(node);
        }
        dirs.sort((a, b) => a.name.localeCompare(b.name, void 0, { numeric: true }));
        files.sort((a, b) => a.name.localeCompare(b.name, void 0, { numeric: true }));
        return [...dirs, ...files];
      };
      return { root, entries: serialize(rootNode.children), truncated };
    },
    async readTextSnapshot(root, relative3) {
      const file = remoteFilePath(root, relative3);
      const qRoot = shQuote(path3.posix.resolve(root));
      const qRel = shQuote(relative3);
      const res = await run(`
root=${qRoot}
cur="$root"
IFS='/'
for part in ${qRel}; do
  cur="$cur/$part"
  if [ -L "$cur" ]; then exit 40; fi
done
if [ ! -e "$cur" ]; then exit 2; fi
if [ ! -f "$cur" ]; then exit 22; fi
size=$(wc -c < "$cur")
if [ "$size" -gt ${MAX_TEXT_BYTES} ]; then exit 27; fi
cat -- "$cur"
`);
      if (res.code === 2) throw Object.assign(Error("ENOENT"), { code: "ENOENT" });
      if (res.code === 40) throw new SyncError("symlink", "\u4E0D\u8DDF\u968F\u7A3F\u4EF6\u76EE\u5F55\u4E2D\u7684\u7B26\u53F7\u94FE\u63A5\u3002");
      if (res.code === 22 || res.code === 27) throw new SyncError("invalid_file", "\u4EC5\u540C\u6B65\u4E0D\u8D85\u8FC7 2 MiB \u7684\u666E\u901A\u6587\u672C\u6587\u4EF6\u3002");
      if (res.code !== 0) throw Error("\u65E0\u6CD5\u8BFB\u53D6\u8FDC\u7A0B\u6587\u4EF6\u3002");
      const raw = res.stdout;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw).replace(/\r\n/g, "\n");
      return { file, text, raw, mode: 420 };
    },
    async readBinary(root, relative3) {
      const file = remoteFilePath(root, relative3);
      const qRoot = shQuote(path3.posix.resolve(root));
      const qRel = shQuote(relative3);
      const res = await run(`
root=${qRoot}
cur="$root"
IFS='/'
for part in ${qRel}; do
  cur="$cur/$part"
  if [ -L "$cur" ]; then exit 40; fi
done
if [ ! -e "$cur" ]; then exit 2; fi
if [ ! -f "$cur" ]; then exit 22; fi
size=$(wc -c < "$cur")
if [ "$size" -gt ${MAX_BINARY_BYTES2} ]; then exit 27; fi
cat -- "$cur"
`, { timeoutMs: 6e4 });
      if (res.code === 2) throw Object.assign(Error("ENOENT"), { code: "ENOENT" });
      if (res.code === 40) throw new SyncError("symlink", "\u4E0D\u8DDF\u968F\u7A3F\u4EF6\u76EE\u5F55\u4E2D\u7684\u7B26\u53F7\u94FE\u63A5\u3002");
      if (res.code === 22 || res.code === 27) throw new SyncError("invalid_file", "\u4EC5\u652F\u6301\u4E0D\u8D85\u8FC7 50 MiB \u7684\u666E\u901A\u6587\u4EF6\u3002");
      if (res.code !== 0) throw Error("\u65E0\u6CD5\u8BFB\u53D6\u8FDC\u7A0B\u6587\u4EF6\u3002");
      return { file, buffer: res.stdout, mode: 420 };
    },
    async writeBinary(root, relative3, buffer, { exclusive = true } = {}) {
      const file = remoteFilePath(root, relative3);
      const dir = path3.posix.dirname(file);
      const qDir = shQuote(dir);
      const qFile = shQuote(file);
      const b64 = Buffer.from(buffer).toString("base64");
      const script = `
mkdir -p -- ${qDir}
if [ -L ${qDir} ] || [ -L ${qFile} ]; then exit 40; fi
${exclusive ? `if [ -e ${qFile} ]; then exit 17; fi` : ""}
tmp=$(mktemp ${qDir}/.latex-sync-tmp-XXXXXX)
base64 -d <<'__LATEX_SYNC_EOF__' > "$tmp"
${b64}
__LATEX_SYNC_EOF__
mv -f -- "$tmp" ${qFile}
`;
      const res = await run(script, { timeoutMs: 6e4 });
      if (res.code === 17) throw Object.assign(Error("EEXIST"), { code: "EEXIST" });
      if (res.code === 40) throw new SyncError("symlink", "\u521D\u59CB\u62C9\u53D6\u4E0D\u8DDF\u968F\u8FDC\u7A0B\u7B26\u53F7\u94FE\u63A5\u3002");
      if (res.code !== 0) throw Error("\u5199\u5165\u8FDC\u7A0B\u6587\u4EF6\u5931\u8D25\u3002");
    },
    async writeText(root, relative3, text, { exclusive = true } = {}) {
      return sshFs.writeBinary(root, relative3, Buffer.from(text, "utf8"), { exclusive });
    },
    async replaceText(root, relative3, expected, text) {
      const latest = await sshFs.readTextSnapshot(root, relative3);
      if (!latest.raw.equals(expected.raw)) throw new SyncError("conflict", "\u62C9\u53D6\u671F\u95F4\u8FDC\u7A0B\u672C\u5730\u6587\u4EF6\u4E5F\u53D1\u751F\u4FEE\u6539\uFF0C\u5DF2\u6682\u505C\u540C\u6B65\u3002");
      const content = expected.raw.includes(Buffer.from("\r\n")) ? text.replace(/\n/g, "\r\n") : text;
      if (Buffer.byteLength(content) > MAX_TEXT_BYTES) throw new SyncError("invalid_file", "\u8FDC\u7AEF\u6587\u672C\u6587\u4EF6\u8D85\u8FC7 2 MiB\u3002");
      await sshFs.writeText(root, relative3, content, { exclusive: false });
    },
    async replaceBinary(root, relative3, expected, buffer) {
      const latest = await sshFs.readBinary(root, relative3);
      if (!latest.buffer.equals(expected.buffer)) throw new SyncError("conflict", "\u62C9\u53D6\u671F\u95F4\u8FDC\u7A0B\u672C\u5730\u6587\u4EF6\u4E5F\u53D1\u751F\u4FEE\u6539\uFF0C\u5DF2\u6682\u505C\u540C\u6B65\u3002");
      await sshFs.writeBinary(root, relative3, buffer, { exclusive: false });
    },
    async rename(from, to) {
      const res = await run(`mv -- ${shQuote(from)} ${shQuote(to)}`);
      if (res.code !== 0) throw Error("\u65E0\u6CD5\u91CD\u547D\u540D\u8FDC\u7A0B\u6587\u4EF6\u5939\u3002");
    },
    async quarantine(directory) {
      const parent = path3.posix.dirname(directory);
      if (parent === directory) throw Error("A filesystem root cannot be moved.");
      const base = path3.posix.basename(directory);
      const qParent = shQuote(parent);
      const qDir = shQuote(directory);
      const qBase = shQuote(base);
      const res = await run(`
recovery=$(mktemp -d ${qParent}/.latex-sync-trash-XXXXXX)
dest="$recovery/"${qBase}
mv -- ${qDir} "$dest" || { rmdir "$recovery" 2>/dev/null || true; exit 1; }
printf "%s\\n" "$dest"
`);
      if (res.code !== 0) throw Error("\u65E0\u6CD5\u5C06\u8FDC\u7A0B\u6587\u4EF6\u5939\u79FB\u81F3\u53EF\u6062\u590D\u76EE\u5F55\u3002");
      return res.stdout.toString("utf8").trim();
    },
    async folderIdentity(directory) {
      try {
        const info = await sshFs.lstat(directory);
        return info.isDirectory ? `${info.dev}:${info.ino}` : false;
      } catch (error) {
        if (error.code === "ENOENT") return null;
        return false;
      }
    },
    async childIdentity(root, relative3) {
      let current = path3.posix.resolve(root);
      let identity;
      for (const segment of relative3.split("/")) {
        if (!segment || [".", ".."].includes(segment) || /[\\:*?"<>|]/.test(segment)) return false;
        current = path3.posix.join(current, segment);
        identity = await sshFs.folderIdentity(current);
        if (!identity) return identity;
      }
      return identity;
    },
    async scanDocs(root, names) {
      if (!names.length) return /* @__PURE__ */ new Map();
      const qRoot = shQuote(path3.posix.resolve(root));
      const checks = names.map((name) => {
        const qName = shQuote(name);
        const qFull = shQuote(remoteFilePath(root, name));
        return `if [ -L ${qFull} ]; then printf "L\\t%s\\n" ${qName}; elif [ -f ${qFull} ]; then m=$(stat -c '%s:%Y' ${qFull} 2>/dev/null || stat -f '%z:%m' ${qFull} 2>/dev/null || echo '0:0'); printf "F\\t%s\\t%s\\n" "$m" ${qName}; else printf "M\\t%s\\n" ${qName}; fi`;
      }).join("\n");
      const res = await run(`cd -- ${qRoot} 2>/dev/null || exit 2
${checks}`);
      if (res.code !== 0) return null;
      const result = /* @__PURE__ */ new Map();
      for (const line of res.stdout.toString("utf8").split(/\r?\n/).filter(Boolean)) {
        const [kind, a, b] = line.split("	");
        if (kind === "F" && b) result.set(b, { state: "file", sig: a });
        else if (kind === "M" && a) result.set(a, { state: "missing", sig: "" });
        else if (kind === "L" && a) result.set(a, { state: "symlink", sig: "" });
      }
      return result;
    }
  };
  return sshFs;
}

// src/deletion-sync.mjs
var DeletionSync = class {
  constructor(root, remote, fs = createLocalFs()) {
    this.root = root;
    this.remote = remote;
    this.fs = fs;
    this.folders = /* @__PURE__ */ new Map();
    this.entries = /* @__PURE__ */ new Map();
    this.suppressed = /* @__PURE__ */ new Map();
    this.pending = null;
    this.ready = false;
    this.remoteUnavailable = false;
    this.rootIdentity = null;
  }
  async initialize() {
    if (typeof this.remote.lifecycle !== "function") return;
    this.rootIdentity = await this.fs.folderIdentity(this.root);
    await this.remember(this.remote.folders ?? /* @__PURE__ */ new Map());
    for (const name of this.remote.files?.keys() ?? []) {
      if (await this.filePresent(name)) this.rememberFile(name);
    }
    this.ready = true;
  }
  async remember(folders) {
    for (const [relative3, remoteId] of folders) {
      if (this.folders.has(relative3)) continue;
      const identity = await this.fs.childIdentity(this.root, relative3);
      if (identity) this.folders.set(relative3, { remoteId, identity });
    }
  }
  blocked(name) {
    if (this.remoteUnavailable || this.pending?.relative === "") return true;
    if (this.pending?.files?.some((file) => file.relative === name)) return true;
    return [this.pending?.relative, ...this.suppressed.keys()].some((relative3) => relative3 && (name === relative3 || name.startsWith(relative3 + "/")));
  }
  async filePresent(name) {
    try {
      const info = await this.fs.lstat(this.fs.resolveFile(this.root, name));
      return info.isFile && !info.isSymbolicLink;
    } catch (error) {
      return error.code === "ENOENT" ? null : false;
    }
  }
  rememberFile(name) {
    if (typeof this.remote.inspectEntries !== "function" || typeof this.remote.removeEntry !== "function") return;
    const doc = this.remote.docs?.get(name);
    const id = doc ?? this.remote.files?.get(name)?.id;
    if (id) this.entries.set(name, { id, kind: doc ? "doc" : "file" });
  }
  async missingFile(name) {
    const parent = name.slice(0, name.lastIndexOf("/") + 1).replace(/\/$/, "");
    return (!parent || await this.fs.childIdentity(this.root, parent)) && await this.filePresent(name) === null;
  }
  async scan() {
    if (!this.ready) return;
    let lifecycle;
    try {
      lifecycle = await this.remote.lifecycle();
    } catch {
      return;
    }
    if (lifecycle === "unknown") {
      this.remoteUnavailable = true;
      this.pending = null;
      return;
    }
    this.remoteUnavailable = false;
    const root = await this.fs.folderIdentity(this.root);
    if (lifecycle === "trashed" || root === null) {
      const side = lifecycle === "trashed" && root && root === this.rootIdentity ? "remote" : lifecycle === "active" && root === null && this.rootIdentity && this.remote.owner ? "local" : null;
      this.pending = side ? this.candidate("", side, this.rootIdentity, null) : null;
      this.remoteUnavailable = true;
      return;
    }
    if (!root || root !== this.rootIdentity) {
      this.pending = null;
      this.remoteUnavailable = true;
      return;
    }
    let folders;
    try {
      folders = await this.remote.inspectFolders();
    } catch {
      return;
    }
    const remoteIds = new Set(folders.values());
    let candidate = null;
    for (const [relative3, saved] of this.folders) {
      if ([...this.suppressed.keys()].some((parent) => relative3.startsWith(parent + "/"))) continue;
      const identity = await this.fs.childIdentity(this.root, relative3);
      const current = folders.get(relative3);
      if (current && identity) {
        this.folders.set(relative3, { remoteId: current, identity });
        this.suppressed.delete(relative3);
        continue;
      }
      if (this.suppressed.has(relative3)) continue;
      const side = identity === null && current === saved.remoteId ? "local" : identity === saved.identity && !current && !remoteIds.has(saved.remoteId) ? "remote" : null;
      if (side) {
        candidate = this.candidate(relative3, side, saved.identity, saved.remoteId);
        break;
      }
    }
    if (!candidate) {
      const files = [];
      const scanned = this.fs.isRemote && this.fs.scanDocs ? await this.fs.scanDocs(this.root, [...this.entries.keys()]) : null;
      let tree;
      for (const [name, entry] of this.entries) {
        if (scanned?.get(name)?.state === "file") {
          this.suppressed.delete(name);
          continue;
        }
        if (!await this.missingFile(name)) {
          if (await this.filePresent(name)) this.suppressed.delete(name);
          continue;
        }
        if (this.suppressed.has(name)) continue;
        tree ??= await this.remote.inspectEntries();
        const id = entry.kind === "doc" ? tree.docs.get(name) : tree.files.get(name)?.id;
        if (id === entry.id) {
          files.push({ relative: name, remoteId: id, kind: entry.kind });
        }
      }
      if (files.length) {
        const previous = this.pending;
        candidate = JSON.stringify(previous?.files) === JSON.stringify(files) ? previous : { id: randomUUID2(), side: "local", files };
      }
    }
    this.pending = candidate;
    await this.remember(folders);
  }
  candidate(relative3, side, identity, remoteId) {
    const previous = this.pending;
    if (previous?.relative === relative3 && previous.side === side && previous.identity === identity && previous.remoteId === remoteId) return previous;
    return { id: randomUUID2(), relative: relative3, side, identity, remoteId };
  }
  async resolveFiles(expected, remove, selected) {
    const chosen = new Set(remove && Array.isArray(selected) ? selected : []);
    if (remove && (!chosen.size || [...chosen].some((name) => !expected.files.some((file) => file.relative === name)))) {
      throw Error("Select files from the current deletion list.");
    }
    const targets = expected.files.filter((file) => chosen.has(file.relative));
    if (remove) {
      await this.scan();
      if (this.pending?.id !== expected.id) throw Error("The deletion changed or could not be verified. Check both sides and try again.");
    }
    for (const file of expected.files) {
      if (!chosen.has(file.relative)) this.suppressed.set(file.relative, true);
    }
    const files = [];
    const failed = [];
    for (const file of targets) {
      const { relative: relative3, kind, remoteId } = file;
      try {
        if (!await this.missingFile(relative3)) throw Error("The local file is no longer missing.");
        await this.remote.removeEntry(kind, remoteId);
        const tree = await this.remote.inspectEntries();
        if (tree.docs.has(relative3) || tree.files.has(relative3)) throw Error("The remote file deletion could not be verified.");
        this.remote.docs?.delete(relative3);
        this.remote.files?.delete(relative3);
        this.entries.delete(relative3);
        files.push(relative3);
      } catch {
        failed.push(relative3);
      }
    }
    this.pending = null;
    return { root: false, removed: files.length > 0, recoveryPath: null, files, failed };
  }
  async resolve(id, remove, selected) {
    const expected = this.pending;
    if (!expected || expected.id !== id) throw Error("This deletion request is no longer current.");
    if (expected.files) return this.resolveFiles(expected, remove, selected);
    if (!remove) {
      this.pending = null;
      if (expected.relative) this.suppressed.set(expected.relative, true);
      return { root: expected.relative === "", removed: false, recoveryPath: null };
    }
    this.pending = null;
    await this.scan();
    const current = this.pending;
    if (!current || current.relative !== expected.relative || current.side !== expected.side || current.identity !== expected.identity || current.remoteId !== expected.remoteId) {
      throw Error("The deletion changed or could not be verified. Check both sides and try again.");
    }
    let recoveryPath = null;
    if (current.side === "remote") {
      recoveryPath = await this.fs.quarantine(current.relative ? this.fs.join(this.root, current.relative) : this.root);
    } else if (!current.relative) await this.remote.trashProject();
    else await this.remote.removeFolder(current.remoteId);
    this.pending = null;
    if (current.relative) this.suppressed.set(current.relative, true);
    return { root: current.relative === "", removed: true, recoveryPath };
  }
};

// src/sync.mjs
var defaultLocalFs = createLocalFs();
var hash = (text) => createHash2("sha256").update(text).digest("hex");
async function initializeLocal(remote, root, { skipExisting = false, overwrite = false, onProgress, fs = defaultLocalFs } = {}) {
  await fs.mkdir(root, { recursive: true });
  onProgress?.({ phase: "connecting", completed: 0, total: 0, detail: null });
  const names = await remote.connect();
  const binaryNames = remote.files instanceof Map && typeof remote.readFile === "function" ? [...remote.files.keys()] : [];
  const total = names.length + binaryNames.length;
  let completed = 0;
  onProgress?.({ phase: "pulling", completed, total, detail: names[0] || binaryNames[0] || null });
  for (const name of names) {
    onProgress?.({ phase: "pulling", completed, total, detail: name });
    const target = fs.resolveFile(root, name);
    if (overwrite) {
      let local;
      try {
        local = await fs.readTextSnapshot(root, name);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (local) {
        const content2 = await remote.read(name);
        if (local.text !== content2.text) await fs.replaceText(root, name, local, content2.text);
        completed++;
        onProgress?.({ phase: "pulling", completed, total, detail: name });
        continue;
      }
    }
    if (skipExisting) {
      try {
        const info = await fs.lstat(target);
        if (info.isSymbolicLink || !info.isFile) throw new SyncError("invalid_file", "\u7ED1\u5B9A\u76EE\u5F55\u5B58\u5728\u975E\u666E\u901A\u6587\u4EF6\uFF0C\u672A\u8986\u76D6\u3002");
        completed++;
        onProgress?.({ phase: "pulling", completed, total, detail: name });
        continue;
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
    const content = await remote.read(name);
    await fs.writeText(root, name, content.text, { exclusive: true });
    completed++;
    onProgress?.({ phase: "pulling", completed, total, detail: name });
  }
  for (const name of binaryNames) {
    onProgress?.({ phase: "pulling", completed, total, detail: name });
    const target = fs.resolveFile(root, name);
    if (overwrite) {
      let local;
      try {
        local = await fs.readBinary(root, name);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (local) {
        const buffer2 = await remote.readFile(name);
        if (!local.buffer.equals(buffer2)) await fs.replaceBinary(root, name, local, buffer2);
        completed++;
        onProgress?.({ phase: "pulling", completed, total, detail: name });
        continue;
      }
    }
    if (skipExisting) {
      try {
        const info = await fs.lstat(target);
        if (info.isSymbolicLink || !info.isFile) throw new SyncError("invalid_file", "\u7ED1\u5B9A\u76EE\u5F55\u5B58\u5728\u975E\u666E\u901A\u6587\u4EF6\uFF0C\u672A\u8986\u76D6\u3002");
        completed++;
        onProgress?.({ phase: "pulling", completed, total, detail: name });
        continue;
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
    const buffer = await remote.readFile(name);
    await fs.writeBinary(root, name, buffer, { exclusive: true });
    completed++;
    onProgress?.({ phase: "pulling", completed, total, detail: name });
  }
  return [...names, ...binaryNames];
}
var SyncEngine = class extends EventEmitter2 {
  constructor({ root, remote, stateFile, debounceMs = 400, pollMs = 2500, fs = defaultLocalFs }) {
    super();
    this.fs = fs;
    this.root = fs.resolve(root);
    this.remote = remote;
    this.stateFile = stateFile;
    this.debounceMs = debounceMs;
    this.pollMs = pollMs;
    this.baseline = {};
    this.files = {};
    this.pending = /* @__PURE__ */ new Map();
    this.chain = Promise.resolve();
    this.watcher = null;
    this.stopped = true;
    this.pollTimer = null;
    this.pollIndex = 0;
    this.deletions = new DeletionSync(this.root, remote, fs);
    this.nextDeletionScan = 0;
    this.activeBatch = /* @__PURE__ */ new Set();
    this.startupProgress = null;
    this.knownProjectName = null;
    this.remoteFileSigs = /* @__PURE__ */ new Map();
  }
  computeProgress() {
    if (this.stopped) return null;
    if (this.startupProgress) return { ...this.startupProgress };
    const activeEntries = Object.entries(this.files).filter(([, value]) => ["pending", "syncing", "pulling"].includes(value?.state));
    if (!activeEntries.length) return null;
    const batch = this.activeBatch.size ? [...this.activeBatch] : activeEntries.map(([name]) => name);
    let weighted = 0;
    let completed = 0;
    let detail = null;
    let phase = "syncing";
    for (const name of batch) {
      const state = this.files[name]?.state;
      if (state === "pending") {
        weighted += 0.25;
        if (!detail) detail = name;
      } else if (state === "syncing" || state === "pulling") {
        weighted += 0.65;
        detail = name;
        phase = state;
      } else {
        weighted += 1;
        completed++;
      }
    }
    const total = batch.length;
    const percent = total ? Math.max(8, Math.min(96, Math.round(weighted / total * 100))) : 0;
    return { phase, completed, total, percent, detail, determinate: true };
  }
  snapshot() {
    const pending = !this.stopped && this.deletions.pending;
    return {
      running: !this.stopped,
      root: this.root,
      files: { ...this.files },
      progress: this.computeProgress(),
      deletion: pending ? {
        id: pending.id,
        side: pending.side,
        ...pending.files ? { files: pending.files.map((file) => file.relative) } : { relative: pending.relative }
      } : null,
      deletionCheckPaused: !this.stopped && this.deletions.remoteUnavailable
    };
  }
  resolveDeletion(id, remove, selected) {
    const decision = this.chain.then(async () => {
      if (this.stopped) throw Error("Sync is stopped.");
      const result = await this.deletions.resolve(id, remove, selected);
      if (result.files?.length) {
        for (const file of result.files) {
          delete this.baseline[file];
          delete this.files[file];
        }
        await this.persist();
      }
      return result;
    });
    this.chain = decision.catch(() => {
    });
    return decision;
  }
  record(name, value) {
    this.files[name] = value;
    const isActive = ["pending", "syncing", "pulling"].includes(value?.state);
    if (isActive) {
      this.activeBatch.add(name);
    } else if (this.activeBatch.has(name)) {
      const stillActive = [...this.activeBatch].some((item) => ["pending", "syncing", "pulling"].includes(this.files[item]?.state));
      if (!stillActive) this.activeBatch.clear();
    }
    this.emit("status", this.snapshot());
  }
  async persist() {
    await savePrivate(this.stateFile, { root: this.root, baseline: this.baseline });
  }
  isAsset(name) {
    return !this.remote.docs.has(name) && SYNC_ASSET_RE.test(name) && typeof this.remote.syncFile === "function";
  }
  mappedNames() {
    const assets = [...this.remote.files?.keys() ?? []].filter((name) => this.isAsset(name));
    return [...this.remote.docs.keys(), ...assets];
  }
  canCreate(name) {
    return (this.isAsset(name) || typeof this.remote.createDocument === "function" && SYNC_DOC_RE.test(name)) && !name.split("/").some((part) => part.startsWith(".") || part === "node_modules") && !Object.hasOwn(this.baseline, name) && !this.remote.files?.has(name);
  }
  async localAdditions() {
    if (typeof this.remote.createDocument !== "function" && typeof this.remote.syncFile !== "function") return [];
    const { entries } = await this.fs.listTree(this.root, Infinity);
    const names = [];
    const visit = (nodes) => {
      for (const entry of nodes) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        if (entry.kind === "dir") visit(entry.children);
        else if (!this.remote.docs.has(entry.path) && this.canCreate(entry.path)) names.push(entry.path);
      }
    };
    visit(entries);
    return names;
  }
  async start(expectedDocs, { onProgress } = {}) {
    if (!this.stopped) return this.snapshot();
    this.files = {};
    this.pollIndex = 0;
    this.activeBatch.clear();
    this.remoteFileSigs.clear();
    this.startupProgress = { phase: "connecting", completed: 0, total: 0, percent: 10, detail: null, determinate: false };
    onProgress?.(this.startupProgress);
    this.deletions = new DeletionSync(this.root, this.remote, this.fs);
    this.nextDeletionScan = 0;
    try {
      const stored = JSON.parse(await readFile3(this.stateFile, "utf8"));
      if (stored.root === this.root) this.baseline = stored.baseline || {};
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    this.stopped = false;
    try {
      await this.remote.connect({ allowEmpty: true });
      this.knownProjectName = typeof this.remote.projectName === "string" ? this.remote.projectName : null;
      await this.deletions.initialize();
      for (const name of this.mappedNames()) {
        if (Object.hasOwn(this.baseline, name)) this.deletions.rememberFile(name);
      }
      if (expectedDocs?.some((name) => !this.remote.docs.has(name))) {
        throw new SyncError("import_documents", "\u5BFC\u5165\u540E\u7684 TeX \u8DEF\u5F84\u4E0E\u672C\u5730\u4E0D\u4E00\u81F4\u3002");
      }
      if (!this.fs.isRemote) {
        this.watcher = esm_default.watch(this.root, {
          ignoreInitial: true,
          followSymlinks: false,
          ignored: (p) => /(?:^|[/\\])(?:\.git|node_modules|\.latex-sync-[^/\\]+)(?:[/\\]|$)/.test(p),
          awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
          atomic: 150
        });
        const changed = (file) => {
          const name = path4.relative(this.root, file).split(path4.sep).join("/");
          if (this.remote.docs.has(name) || this.isAsset(name) && this.remote.files.has(name) || this.canCreate(name)) this.enqueue(name);
        };
        this.watcher.on("add", changed).on("change", changed);
        this.watcher.on("unlinkDir", () => {
          this.nextDeletionScan = 0;
        });
        this.watcher.on("unlink", (file) => {
          this.nextDeletionScan = 0;
          const name = path4.relative(this.root, file).split(path4.sep).join("/");
          if (this.remote.docs.has(name) && !["conflict", "uncertain"].includes(this.files[name]?.state)) {
            this.record(name, { state: "local_deleted", message: "\u672C\u5730\u5DF2\u5220\u9664\uFF0C\u672A\u5220\u9664\u8FDC\u7AEF\u6587\u4EF6\u3002" });
          }
        });
        this.watcher.on("error", () => this.emit("watchError", { message: "\u672C\u5730\u6587\u4EF6\u76D1\u542C\u5F02\u5E38\uFF0C\u8BF7\u505C\u6B62\u540E\u91CD\u542F\u540C\u6B65\u3002" }));
        await new Promise((resolve3) => this.watcher.once("ready", resolve3));
      }
      this.chain = this.chain.then(async () => {
        const names = [...this.mappedNames(), ...await this.localAdditions()];
        const total = names.length;
        let completed = 0;
        for (const name of names) {
          this.startupProgress = {
            phase: "reconciling",
            completed,
            total,
            percent: total ? Math.round(completed / total * 100) : 100,
            detail: name,
            determinate: total > 0
          };
          onProgress?.(this.startupProgress);
          await this.reconcile(name);
          completed++;
        }
        if (this.fs.isRemote && typeof this.fs.scanDocs === "function") {
          const scanned = await this.fs.scanDocs(this.root, names).catch(() => null);
          if (scanned) {
            for (const [name, entry] of scanned) this.remoteFileSigs.set(name, entry);
          }
        }
        this.startupProgress = { phase: "reconciling", completed: total, total, percent: 100, detail: null, determinate: true };
        onProgress?.(this.startupProgress);
      });
      await this.chain;
      this.startupProgress = null;
      this.scheduleRemoteCheck();
      return this.snapshot();
    } catch (e) {
      this.startupProgress = null;
      await this.stop();
      throw e;
    }
  }
  enqueue(name) {
    if (this.stopped || this.files[name]?.state === "uncertain") return;
    clearTimeout(this.pending.get(name));
    if (this.files[name]?.state !== "conflict") this.record(name, { state: "pending" });
    const timer = setTimeout(() => {
      this.pending.delete(name);
      this.chain = this.chain.then(() => this.reconcile(name));
    }, this.debounceMs);
    this.pending.set(name, timer);
  }
  scheduleRemoteCheck() {
    if (this.stopped) return;
    this.pollTimer = setTimeout(() => {
      this.chain = this.chain.then(async () => {
        if (Date.now() >= this.nextDeletionScan) {
          this.nextDeletionScan = Date.now() + 12e3;
          await this.deletions.scan();
          if (typeof this.remote.projectName === "string" && this.remote.projectName) {
            if (this.knownProjectName && this.remote.projectName !== this.knownProjectName) {
              const from = this.knownProjectName;
              const to = this.remote.projectName;
              this.knownProjectName = to;
              this.emit("remoteRename", { from, to });
            } else if (!this.knownProjectName) {
              this.knownProjectName = this.remote.projectName;
            }
          }
          if (this.fs.isRemote) {
            for (const name of await this.localAdditions()) await this.reconcile(name);
          }
        }
        const names = this.mappedNames();
        const changedRemoteLocal = /* @__PURE__ */ new Set();
        if (this.fs.isRemote && typeof this.fs.scanDocs === "function" && names.length) {
          const scanned = await this.fs.scanDocs(this.root, names).catch(() => null);
          if (scanned) {
            for (const name of names) {
              const prev = this.remoteFileSigs.get(name);
              const curr = scanned.get(name);
              if (!curr) continue;
              if (curr.state === "missing") {
                if (prev?.state === "file" && !["conflict", "uncertain"].includes(this.files[name]?.state)) {
                  this.record(name, { state: "local_deleted", message: "\u672C\u5730\u5DF2\u5220\u9664\uFF0C\u672A\u5220\u9664\u8FDC\u7AEF\u6587\u4EF6\u3002" });
                }
              } else if (!prev || prev.state !== curr.state || prev.sig !== curr.sig) {
                changedRemoteLocal.add(name);
              }
              this.remoteFileSigs.set(name, curr);
            }
          }
        }
        for (const name of changedRemoteLocal) {
          if (this.stopped) break;
          await this.reconcile(name, { remoteCheck: false });
        }
        const docs = [...this.remote.docs.keys()];
        const count = Math.min(5, docs.length);
        for (let index = 0; index < count && !this.stopped; index++) {
          const name = docs[this.pollIndex % docs.length];
          this.pollIndex++;
          if (!this.pending.has(name) && !changedRemoteLocal.has(name)) {
            await this.reconcile(name, { remoteCheck: true });
          }
        }
      }).catch(() => {
      }).finally(() => this.scheduleRemoteCheck());
    }, this.pollMs);
    this.pollTimer.unref?.();
  }
  async reconcile(name, { remoteCheck = false } = {}) {
    if (this.stopped || this.deletions.blocked(name) || this.files[name]?.state === "uncertain") return;
    try {
      const asset = this.isAsset(name);
      const creating = asset ? !this.remote.files.has(name) : !this.remote.docs.has(name);
      if (creating && (remoteCheck || !this.canCreate(name) || this.files[name]?.state === "conflict")) return;
      const local = asset ? await this.fs.readBinary(this.root, name) : await this.fs.readTextSnapshot(this.root, name);
      const value = asset ? local.buffer : local.text;
      let current;
      if (creating) {
        this.record(name, { state: "syncing" });
        current = asset ? await this.remote.syncFile(name, value) : await this.remote.createDocument(name, value);
        if (current && hash(asset ? current : current.text) !== hash(value)) throw new SyncError("uncertain", "\u8FDC\u7AEF\u56DE\u8BFB\u4E0D\u4E00\u81F4\uFF0C\u5DF2\u6682\u505C\u6B64\u6587\u4EF6\u3002");
        await this.deletions.remember(this.remote.folders ?? /* @__PURE__ */ new Map());
      }
      current ??= asset ? await this.remote.readFile(name) : await this.remote.read(name);
      this.deletions.rememberFile(name);
      const localHash = hash(value);
      const remoteHash = hash(asset ? current : current.text);
      const base = this.baseline[name];
      let next = localHash;
      if (localHash !== remoteHash) {
        if (this.files[name]?.state === "conflict") return;
        if (!base || localHash !== base && remoteHash !== base) {
          throw new SyncError("conflict", base ? "\u672C\u5730\u4E0E\u8FDC\u7AEF\u5747\u5DF2\u4FEE\u6539\uFF0C\u8BF7\u5408\u5E76\u5185\u5BB9\u540E\u518D\u7EE7\u7EED\u3002" : "\u672C\u5730\u4E0E\u8FDC\u7AEF\u5185\u5BB9\u4E0D\u540C\uFF0C\u4E14\u6CA1\u6709\u5171\u540C\u57FA\u7EBF\uFF0C\u8BF7\u5148\u624B\u52A8\u5BF9\u9F50\u3002");
        }
        if (localHash === base) {
          this.record(name, { state: "pulling" });
          if (asset) await this.fs.replaceBinary(this.root, name, local, current);
          else await this.fs.replaceText(this.root, name, local, current.text);
          next = remoteHash;
        } else {
          if (remoteCheck) return;
          this.record(name, { state: "syncing" });
          const confirmed = asset ? await this.remote.syncFile(name, value, current) : await this.remote.write(name, value, current);
          if (hash(asset ? confirmed : confirmed.text) !== localHash) throw new SyncError("uncertain", "\u8FDC\u7AEF\u56DE\u8BFB\u4E0D\u4E00\u81F4\uFF0C\u5DF2\u6682\u505C\u6B64\u6587\u4EF6\u3002");
        }
      }
      if (base !== next) {
        this.baseline[name] = next;
        try {
          await this.persist();
        } catch (error) {
          if (base) this.baseline[name] = base;
          else delete this.baseline[name];
          throw error;
        }
      }
      if (this.files[name]?.state !== "synced") {
        this.record(name, { state: "synced", at: (/* @__PURE__ */ new Date()).toISOString() });
      }
    } catch (error) {
      if (error.code === "ENOENT") {
        if (!["local_deleted", "missing_local"].includes(this.files[name]?.state)) this.record(name, { state: "missing_local" });
        return;
      }
      this.record(name, { state: ["conflict", "uncertain"].includes(error.code) ? error.code : "error", code: error.code || "sync_failed", message: error instanceof SyncError ? error.message : "\u6587\u4EF6\u540C\u6B65\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u767B\u5F55\u72B6\u6001\u3001\u6587\u4EF6\u6743\u9650\u548C\u7F51\u7EDC\u3002" });
    }
  }
  async stop() {
    this.stopped = true;
    this.startupProgress = null;
    this.activeBatch.clear();
    this.remoteFileSigs.clear();
    clearTimeout(this.pollTimer);
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    await this.watcher?.close();
    this.watcher = null;
    await this.chain;
    await this.remote.close();
    return this.snapshot();
  }
};

// src/login-flow.mjs
import { randomUUID as randomUUID3 } from "node:crypto";
var HOSTS = /* @__PURE__ */ new Set(["latex.cstcloud.cn", "aai.cstcloud.net", "passport.escience.cn"]);
var VIEWPORT = { width: 480, height: 720 };
var KEYS = /* @__PURE__ */ new Set(["Enter", "Tab", "Shift+Tab", "Backspace", "Delete", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Control+A"]);
function safeLoginURL(value, site = SITE) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (site === SITE) {
      return url.protocol === "https:" && !url.port && HOSTS.has(url.hostname);
    }
    if (site === OVERLEAF) {
      return url.protocol === "https:" && !url.port && url.origin === OVERLEAF;
    }
    const target = new URL(site);
    if (url.origin === target.origin) return true;
    return url.protocol === "https:";
  } catch {
    return false;
  }
}
function siteStorage(state, site = SITE) {
  const host = new URL(site).hostname;
  return {
    cookies: state.cookies.filter((cookie) => {
      const domain = cookie.domain.replace(/^\./, "");
      return host === domain || host.endsWith("." + domain);
    }),
    origins: state.origins.filter((origin) => origin.origin === site)
  };
}
var LoginFlow = class {
  constructor({ sessionFile, site = SITE, chromium = null, verify = authenticated, save = savePrivate }) {
    this.sessionFile = sessionFile;
    this.site = site;
    this.chromium = chromium;
    this.verify = verify;
    this.save = save;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.id = null;
    this.lastCheck = 0;
    this.phase = "idle";
    this.probe = null;
    this.callbackRetries = 0;
  }
  async begin() {
    if (this.context) return this.poll(this.id);
    this.id = randomUUID3();
    this.phase = "waiting";
    try {
      const browserType = this.chromium || await loadChromium();
      this.browser = await launchBrowser({ headless: true }, browserType);
      this.context = await this.browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
      await this.context.route("**/*", (route) => {
        const req = route.request();
        return req.isNavigationRequest() && !req.frame().parentFrame() && !safeLoginURL(req.url(), this.site) ? route.abort("blockedbyclient") : route.continue();
      });
      this.context.on("page", (page) => {
        this.page = page;
      });
      this.page = await this.context.newPage();
      await this.page.goto(this.site + (this.site === SITE ? "/oidc/login" : "/login"), { waitUntil: "domcontentloaded", timeout: 3e4 });
      return await this.poll(this.id);
    } catch (error) {
      await this.close();
      if (error?.code === "playwright_missing") throw error;
      throw Error("\u65E0\u6CD5\u6253\u5F00\u767B\u5F55\u7A97\u53E3\uFF0C\u8BF7\u786E\u8BA4 Chromium \u5DF2\u5B89\u88C5\u4E14\u7F51\u7EDC\u53EF\u8BBF\u95EE\u6240\u9009\u7AD9\u70B9\u3002");
    }
  }
  valid(id) {
    if (id !== this.id || !this.context) throw Error("\u767B\u5F55\u7A97\u53E3\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u3002");
  }
  async poll(id) {
    this.valid(id);
    if (!this.page || this.page.isClosed()) this.page = this.context.pages().filter((page) => !page.isClosed()).at(-1);
    if (!this.page || !safeLoginURL(this.page.url(), this.site)) throw Error("\u5F53\u524D\u9875\u9762\u4E0D\u5728\u5DF2\u786E\u8BA4\u7684\u5B98\u65B9\u8BA4\u8BC1\u57DF\u540D\u5185\uFF0C\u5DF2\u505C\u6B62\u8F93\u5165\u3002");
    const url = new URL(this.page.url());
    const isCallback = url.origin === this.site && /^\/(?:oidc|oauth)\/callback(?:\/|$)/i.test(url.pathname);
    const isApp = url.origin === this.site && /^\/project(?:\/|$)/i.test(url.pathname);
    const isLoginStart = url.origin === this.site && /^\/(?:oidc|oauth)\/login(?:\/|$)/i.test(url.pathname);
    const canProbe = url.origin === this.site && !isCallback && !isLoginStart;
    if (canProbe && !this.probe && (isApp || Date.now() - this.lastCheck > 1500)) {
      this.lastCheck = Date.now();
      this.probe = this.verify(this.context, this.site).catch(() => false);
    }
    if (this.probe) {
      const pending = /* @__PURE__ */ Symbol("pending");
      let timer;
      const waitMs = isApp ? 1500 : 40;
      const verified = await Promise.race([this.probe, new Promise((resolve3) => {
        timer = setTimeout(() => resolve3(pending), waitMs);
      })]);
      clearTimeout(timer);
      if (verified !== pending) this.probe = null;
      if (verified === true) {
        try {
          await this.save(this.sessionFile, siteStorage(await this.context.storageState(), this.site));
        } catch {
          await this.close();
          throw Error("\u767B\u5F55\u5DF2\u5B8C\u6210\uFF0C\u4F46\u65E0\u6CD5\u5B89\u5168\u4FDD\u5B58\u4F1A\u8BDD\uFF0C\u8BF7\u68C0\u67E5\u672C\u5730\u6587\u4EF6\u6743\u9650\u3002");
        }
        const flowId = this.id;
        await this.close();
        this.phase = "authenticated";
        return { phase: "authenticated", flowId };
      }
      if (isApp) {
        return { phase: "waiting", flowId: this.id, origin: url.origin, viewport: VIEWPORT };
      }
    }
    const checkJsonError = async () => {
      if (typeof this.page.evaluate !== "function") return false;
      return await this.page.evaluate(
        () => document.contentType === "application/json" || (document.body?.innerText || "").includes("Invalid authorization request state")
      ).catch(() => false);
    };
    if (isCallback) {
      if (await checkJsonError()) {
        if (this.callbackRetries < 2) {
          this.callbackRetries++;
          await this.page.goto(this.site + (this.site === SITE ? "/oidc/login" : "/login"), { waitUntil: "domcontentloaded", timeout: 3e4 }).catch(() => {
          });
          return { phase: "waiting", flowId: this.id, origin: this.site, viewport: VIEWPORT };
        }
        throw Error("\u8BA4\u8BC1\u72B6\u6001\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u5173\u95ED\u767B\u5F55\u7A97\u53E3\u540E\u91CD\u8BD5\u3002");
      }
      return { phase: "waiting", flowId: this.id, origin: this.site, viewport: VIEWPORT };
    }
    const isTransient = async () => {
      try {
        const current = new URL(this.page.url());
        if (current.origin === this.site && (/^\/(?:oidc|oauth)\/callback(?:\/|$)/i.test(current.pathname) || /^\/project(?:\/|$)/i.test(current.pathname))) {
          return true;
        }
        return await checkJsonError();
      } catch {
      }
      return false;
    };
    if (isApp || await isTransient()) {
      return { phase: "waiting", flowId: this.id, origin: this.site, viewport: VIEWPORT };
    }
    let image;
    try {
      image = await this.page.screenshot({ type: "jpeg", quality: 92, timeout: 2e3 });
    } catch {
      throw Error("\u767B\u5F55\u9875\u9762\u6B63\u5728\u8DF3\u8F6C\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
    }
    if (await isTransient()) {
      return { phase: "waiting", flowId: this.id, origin: this.site, viewport: VIEWPORT };
    }
    return { phase: "waiting", flowId: this.id, origin: url.origin, viewport: VIEWPORT, image: "data:image/jpeg;base64," + image.toString("base64") };
  }
  async input({ flowId, kind, x: x2, y, text, key, deltaY } = {}) {
    this.valid(flowId);
    if (!this.page || !safeLoginURL(this.page.url(), this.site)) throw Error("\u5DF2\u505C\u6B62\u5411\u672A\u77E5\u57DF\u540D\u53D1\u9001\u8F93\u5165\u3002");
    const url = new URL(this.page.url());
    if (url.origin === this.site && /^\/project(?:\/|$)/.test(url.pathname)) return { accepted: false };
    if (kind === "click" && Number.isFinite(x2) && Number.isFinite(y) && x2 >= 0 && y >= 0 && x2 < VIEWPORT.width && y < VIEWPORT.height) await this.page.mouse.click(x2, y);
    else if (kind === "text" && typeof text === "string" && text.length <= 2048) await this.page.keyboard.insertText(text);
    else if (kind === "key" && KEYS.has(key)) await this.page.keyboard.press(key);
    else if (kind === "scroll" && Number.isFinite(deltaY)) await this.page.mouse.wheel(0, Math.max(-800, Math.min(800, deltaY)));
    else throw Error("\u4E0D\u652F\u6301\u7684\u767B\u5F55\u7A97\u53E3\u64CD\u4F5C\u3002");
    return { accepted: true };
  }
  async close() {
    const browser = this.browser;
    this.probe = null;
    this.browser = this.context = this.page = null;
    if (browser) await browser.close().catch(() => {
    });
    if (this.phase !== "authenticated") this.phase = "idle";
  }
};

// src/workspace-routing.mjs
import path5 from "node:path";
import { homedir as homedir3 } from "node:os";
import { readFile as readFile4 } from "node:fs/promises";
function remoteHostsFile(env = process.env) {
  return env.LATEX_SYNC_REMOTE_HOSTS_FILE || path5.join(stateDir(), "remote-hosts.json");
}
function serverKey(target) {
  return target.sshPort ? `${target.sshHost}:${target.sshPort}` : target.sshHost;
}
function validateHostTarget(input) {
  const sshHost = typeof input?.sshHost === "string" ? input.sshHost.trim() : typeof input?.name === "string" ? input.name.trim() : "";
  if (!sshHost || sshHost.length > 128 || sshHost.startsWith("-") || !/^[A-Za-z0-9._@:-]+$/.test(sshHost)) {
    throw Error("\u8BF7\u8F93\u5165\u6709\u6548\u7684 SSH \u4E3B\u673A\u522B\u540D\u6216 user@host\uFF08\u4E0D\u80FD\u4EE5 - \u5F00\u5934\uFF0C\u4E0D\u80FD\u5305\u542B\u7A7A\u683C\uFF09\u3002");
  }
  let sshPort;
  if (input?.sshPort !== void 0 && input?.sshPort !== null && String(input.sshPort).trim() !== "") {
    sshPort = Number(input.sshPort);
    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
      throw Error("SSH \u7AEF\u53E3\u5FC5\u987B\u4E3A 1 \u5230 65535 \u4E4B\u95F4\u7684\u6574\u6570\u3002");
    }
  }
  const label = typeof input?.label === "string" ? input.label.trim().slice(0, 60) : "";
  return {
    sshHost,
    ...sshPort ? { sshPort } : {},
    ...label ? { label } : {}
  };
}
async function listSshConfigHosts(sshConfigPath = path5.join(homedir3(), ".ssh", "config")) {
  let text;
  try {
    text = await readFile4(sshConfigPath, "utf8");
  } catch {
    return [];
  }
  const found = /* @__PURE__ */ new Set();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const match = /^Host\s+(.+)$/i.exec(line);
    if (!match) continue;
    for (const token of match[1].split(/\s+/)) {
      if (!token || /[*?!]/.test(token) || token.startsWith("-") || token.length > 128) continue;
      if (/^[A-Za-z0-9._@:-]+$/.test(token)) found.add(token);
    }
  }
  return [...found].sort((a, b) => a.localeCompare(b));
}
function emptyConfig() {
  return {
    mode: "auto",
    selectedServer: "",
    servers: {},
    hosts: {},
    pairedRepositories: {}
  };
}
async function loadRemoteHosts(file = remoteHostsFile()) {
  const empty = emptyConfig();
  let raw;
  try {
    raw = JSON.parse(await readFile4(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return empty;
    throw error;
  }
  const mode = ["auto", "local", "remote"].includes(raw?.mode) ? raw.mode : "auto";
  const selectedServer = typeof raw?.selectedServer === "string" ? raw.selectedServer : "";
  const servers = {};
  if (raw?.servers && typeof raw.servers === "object" && !Array.isArray(raw.servers)) {
    for (const [id, entry] of Object.entries(raw.servers)) {
      if (typeof id !== "string" || !id) continue;
      try {
        servers[id] = validateHostTarget(entry);
      } catch {
      }
    }
  }
  const hosts = {};
  if (raw?.hosts && typeof raw.hosts === "object" && !Array.isArray(raw.hosts)) {
    for (const [hostId, entry] of Object.entries(raw.hosts)) {
      if (typeof hostId !== "string" || !hostId) continue;
      try {
        hosts[hostId] = validateHostTarget(entry);
      } catch {
      }
    }
  }
  const pairedRepositories = {};
  if (raw?.pairedRepositories && typeof raw.pairedRepositories === "object" && !Array.isArray(raw.pairedRepositories)) {
    for (const [repoId, hostId] of Object.entries(raw.pairedRepositories)) {
      if (typeof repoId === "string" && repoId && typeof hostId === "string" && hostId) {
        pairedRepositories[repoId] = hostId;
      }
    }
  }
  return { mode, selectedServer, servers, hosts, pairedRepositories };
}
function listConfiguredServers(config) {
  const byId = /* @__PURE__ */ new Map();
  const seenKeys = /* @__PURE__ */ new Set();
  for (const [id, entry] of Object.entries(config.servers || {})) {
    byId.set(id, { id, ...entry });
    seenKeys.add(serverKey(entry));
  }
  for (const entry of Object.values(config.hosts || {})) {
    const key = serverKey(entry);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    byId.set(key, { id: key, ...entry });
  }
  return [...byId.values()];
}
function matchWorkspace(context, workspaces = [], projects = [], pairedRepositories = {}) {
  const id = context?.workspaceId;
  if (!id) return null;
  const exact = workspaces.find((row) => row.id === id);
  if (exact) return exact;
  const splitAt = id.indexOf("::");
  const workspacePath = splitAt >= 0 ? id.slice(splitAt + 2).replaceAll("\\", "/") : null;
  if (!workspacePath) return null;
  const projectId2 = id.slice(0, splitAt);
  const projectMatch = projects.find((row) => row.id === projectId2 && row.hostId);
  if (projectMatch && workspacePath.startsWith("/")) {
    return { name: context.displayName || projectMatch.name, path: workspacePath, hostId: projectMatch.hostId };
  }
  const pairedHost = pairedRepositories?.[projectId2];
  if (pairedHost && workspacePath.startsWith("/")) {
    return { name: context.displayName, path: workspacePath, hostId: pairedHost };
  }
  const matches = workspaces.filter((row) => row.path?.replaceAll("\\", "/") === workspacePath);
  return matches.length === 1 ? matches[0] : null;
}
function createWorkspaceRouter(orca, options = {}) {
  const configFile = options.configFile || remoteHostsFile();
  const sshConfigFile = options.sshConfigFile;
  const fsFactory = options.createSshFs || createSshFs;
  let cachedId, cachedRow;
  const resetCache = () => {
    cachedId = void 0;
    cachedRow = void 0;
  };
  return {
    async resolve() {
      const context = await orca.host.call("workspace.readContext");
      if (!context?.workspaceId) throw Error("\u8BF7\u5148\u5728 Orca \u4E2D\u9009\u4E2D\u5DE5\u4F5C\u533A\u3002");
      const config = await loadRemoteHosts(configFile).catch(emptyConfig);
      if (cachedId !== context.workspaceId || !cachedRow) {
        const workspaces = !orca.host?.has || orca.host.has("workspace.list") ? (await orca.host.call("workspace.list", {}))?.workspaces || [] : [];
        let row = matchWorkspace(context, workspaces, [], config.pairedRepositories);
        if (!row && orca.host?.has && orca.host.has("project.list")) {
          const projects = (await orca.host.call("project.list", {}).catch(() => null))?.projects || [];
          row = matchWorkspace(context, workspaces, projects, config.pairedRepositories);
        }
        cachedRow = row;
        cachedId = context.workspaceId;
      }
      if (!cachedRow) throw Error("\u65E0\u6CD5\u8BC6\u522B\u5F53\u524D\u5DE5\u4F5C\u533A\u7684\u4E3B\u673A\u3002");
      const detectedHostId = cachedRow.hostId || "local";
      if (detectedHostId === "local") {
        return {
          id: context.workspaceId,
          name: cachedRow.name,
          path: cachedRow.path,
          hostId: detectedHostId,
          host: "\u672C\u673A",
          target: null,
          unconfigured: false,
          routing: { mode: "local", selectedServer: "", servers: [] }
        };
      }
      const entry = config.hosts[detectedHostId];
      const target = entry ? { hostId: detectedHostId, ...entry } : null;
      const scopedServers = target ? [{ id: serverKey(target), ...entry }] : [];
      return {
        id: context.workspaceId,
        name: cachedRow.name,
        path: cachedRow.path,
        hostId: detectedHostId,
        host: target ? target.label || target.sshHost : detectedHostId,
        target,
        unconfigured: !target,
        routing: {
          mode: target ? "remote" : "auto",
          selectedServer: target ? serverKey(target) : "",
          servers: scopedServers
        }
      };
    },
    async listConfig() {
      const config = await loadRemoteHosts(configFile).catch(emptyConfig);
      return {
        mode: config.mode,
        selectedServer: config.selectedServer || "",
        servers: listConfiguredServers(config),
        sshPresets: await listSshConfigHosts(sshConfigFile)
      };
    },
    async selectMode(input) {
      const mode = input?.mode;
      if (!["auto", "local", "remote"].includes(mode)) throw Error("\u65E0\u6548\u7684\u8FDE\u63A5\u6A21\u5F0F\u3002");
      const config = await loadRemoteHosts(configFile).catch(emptyConfig);
      const servers = listConfiguredServers(config);
      if (mode === "remote") {
        const serverId = typeof input?.serverId === "string" ? input.serverId : "";
        if (!servers.some((item) => item.id === serverId)) throw Error("\u8BF7\u9009\u62E9\u5DF2\u4FDD\u5B58\u7684\u8FDC\u7A0B\u670D\u52A1\u5668\u3002");
        config.selectedServer = serverId;
      } else {
        config.selectedServer = "";
      }
      config.mode = mode;
      await savePrivate(configFile, config);
      resetCache();
      return { mode: config.mode, selectedServer: config.selectedServer, servers };
    },
    async configureHost(hostId, input) {
      const target = validateHostTarget(input);
      const config = await loadRemoteHosts(configFile).catch(emptyConfig);
      const id = typeof input?.id === "string" && input.id.trim() || serverKey(target);
      config.servers[id] = target;
      const bindHostId = typeof input?.bindHostId === "string" ? input.bindHostId : hostId;
      if (bindHostId && bindHostId !== "local" && input?.bindWorkspace !== false) {
        config.hosts[bindHostId] = target;
      }
      config.mode = "auto";
      config.selectedServer = "";
      await savePrivate(configFile, config);
      resetCache();
      return { id, target, mode: config.mode, selectedServer: config.selectedServer, servers: listConfiguredServers(config) };
    },
    async removeHost(hostId, serverId) {
      const config = await loadRemoteHosts(configFile).catch(emptyConfig);
      let changed = false;
      if (serverId && Object.hasOwn(config.servers, serverId)) {
        delete config.servers[serverId];
        if (config.selectedServer === serverId) {
          config.selectedServer = "";
          if (config.mode === "remote") config.mode = "auto";
        }
        changed = true;
      }
      if (hostId && Object.hasOwn(config.hosts, hostId)) {
        delete config.hosts[hostId];
        changed = true;
      }
      if (changed) {
        await savePrivate(configFile, config);
        resetCache();
      }
      return { removed: changed, mode: config.mode, selectedServer: config.selectedServer, servers: listConfiguredServers(config) };
    },
    async testTarget(input) {
      const validated = validateHostTarget(input);
      return fsFactory(validated).testConnection();
    },
    createFs(target) {
      return fsFactory(target);
    },
    close() {
    }
  };
}

// src/force-sync.mjs
import path6 from "node:path";
var excluded = (name) => name.split("/").some((part) => /^(?:\.git|node_modules|Thumbs\.db|desktop\.ini)$/i.test(part) || part.startsWith(".latex-sync-"));
async function planForceSync(fs, root, remote, direction, onProgress) {
  const identity = await fs.folderIdentity(root);
  if (!identity || root === fs.dirname(root)) throw new SyncError("force_root", "\u8BF7\u9009\u62E9\u6709\u6548\u7684\u9879\u76EE\u76EE\u5F55\u3002");
  const local = /* @__PURE__ */ new Map();
  const online = /* @__PURE__ */ new Map();
  const add = (map, name, entry) => {
    fs.resolveFile(root, validateRelative(name));
    if (!excluded(name)) map.set(name, entry);
  };
  const visit = (entries) => {
    for (const entry of entries) {
      add(local, entry.path, { kind: entry.kind });
      if (entry.kind === "dir") visit(entry.children);
    }
  };
  const listing = await fs.listTree(root, Infinity, { strict: true });
  visit(listing.entries);
  for (const [name, id] of remote.folders) add(online, name, { kind: "dir", id });
  for (const [name, id] of remote.docs) add(online, name, { kind: "doc", id });
  for (const [name, file] of remote.files) add(online, name, { kind: "file", id: file.id });
  const reads = [
    ...[...local].filter(([, entry]) => entry.kind !== "dir").map(([name, entry]) => ({ name, entry, isLocal: true })),
    ...[...online].filter(([, entry]) => entry.kind !== "dir").map(([name, entry]) => ({ name, entry, isLocal: false }))
  ];
  const batchSize = 4;
  for (let index = 0; index < reads.length; index += batchSize) {
    const batch = reads.slice(index, index + batchSize);
    onProgress?.({ completed: index, total: reads.length, detail: batch[0].name });
    const results = await Promise.allSettled(batch.map(async ({ name, entry, isLocal }) => {
      if (isLocal) {
        const remoteKind = online.get(name)?.kind;
        entry.kind = remoteKind === "doc" || remoteKind !== "file" && SYNC_DOC_RE.test(name) ? "doc" : "file";
        entry.hash = hash(entry.kind === "doc" ? (await fs.readTextSnapshot(root, name)).text : (await fs.readBinary(root, name)).buffer);
      } else {
        entry.hash = hash(entry.kind === "doc" ? (await remote.read(name)).text : await remote.readFile(name));
      }
    }));
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  const [source, target] = direction === "push" ? [local, online] : [online, local];
  const removes = [...target.keys()].filter((name) => !source.has(name) || source.get(name).kind === "dir" !== (target.get(name).kind === "dir")).sort();
  const deletions = removes.filter((name) => !removes.some((parent) => name.startsWith(parent + "/"))).map((name) => ({ action: "remove", name, kind: target.get(name).kind }));
  if (direction === "push") {
    const excludedRemote = [...remote.folders.keys(), ...remote.docs.keys(), ...remote.files.keys()].filter(excluded);
    if (deletions.some((item) => item.kind === "dir" && excludedRemote.some((name) => name.startsWith(item.name + "/")))) {
      throw new SyncError("force_protected", "\u5F85\u5220\u9664\u7684\u8FDC\u7AEF\u76EE\u5F55\u542B\u6709\u53D7\u4FDD\u62A4\u7684\u6587\u4EF6\uFF0C\u65E0\u6CD5\u5F3A\u5236\u540C\u6B65\u8BE5\u76EE\u5F55\u3002");
    }
  }
  const operations = deletions.filter((item) => source.has(item.name));
  for (const name of [...source.keys()].sort()) {
    const entry = source.get(name);
    const previous = target.get(name);
    if (entry.kind === "dir" ? previous?.kind === "dir" : previous?.hash === entry.hash) continue;
    operations.push({ action: previous && previous.kind !== "dir" && entry.kind !== "dir" ? "replace" : "add", name, kind: entry.kind });
  }
  operations.push(...deletions.filter((item) => !source.has(item.name)));
  const fingerprint = JSON.stringify([identity, [...local].sort(), [...online].sort()]);
  return { operations, fingerprint, local, online };
}
async function applyForceSync(fs, root, remote, direction, plan, onProgress) {
  const recovery = [];
  const stale = () => new SyncError("force_changed", "\u540C\u6B65\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
  for (const [index, { action, name, kind }] of plan.operations.entries()) {
    onProgress(index, plan.operations.length, name);
    const targetPath = fs.resolveFile(root, name);
    const local = plan.local.get(name);
    const online = plan.online.get(name);
    if (action === "remove") {
      if (direction === "push") {
        if (kind === "dir") {
          await remote.removeFolder(online.id);
          for (const map of [remote.folders, remote.docs, remote.files]) {
            for (const key of map.keys()) if (key === name || key.startsWith(name + "/")) map.delete(key);
          }
        } else {
          await remote.removeEntry(kind, online.id);
          remote.docs.delete(name);
          remote.files.delete(name);
        }
      } else {
        recovery.push(await fs.quarantine(targetPath));
      }
      continue;
    }
    if (kind === "dir") {
      if (direction === "pull") await fs.mkdir(targetPath);
      else {
        const parent = path6.posix.dirname(name);
        const id = await remote.createFolder(path6.posix.basename(name), parent === "." ? remote.rootFolderId : remote.folders.get(parent));
        remote.folders.set(name, id);
      }
      continue;
    }
    const document2 = kind === "doc";
    if (direction === "push") {
      const value = document2 ? (await fs.readTextSnapshot(root, name)).text : (await fs.readBinary(root, name)).buffer;
      if (hash(value) !== local.hash) throw stale();
      if (action === "add") {
        const result = document2 ? await remote.createDocument(name, value) : await remote.syncFile(name, value);
        if (result === null) throw stale();
      } else {
        const current = document2 ? await remote.read(name) : await remote.readFile(name);
        if (hash(document2 ? current.text : current) !== online.hash) throw stale();
        if (document2) await remote.write(name, value, current);
        else await remote.syncFile(name, value, current);
      }
    } else {
      const value = document2 ? (await remote.read(name)).text : await remote.readFile(name);
      if (hash(value) !== online.hash) throw stale();
      if (action === "add") {
        if (document2) await fs.writeText(root, name, value, { exclusive: true });
        else await fs.writeBinary(root, name, value, { exclusive: true });
      } else {
        const current = document2 ? await fs.readTextSnapshot(root, name) : await fs.readBinary(root, name);
        if (hash(document2 ? current.text : current.buffer) !== local.hash) throw stale();
        if (document2) await fs.replaceText(root, name, current, value);
        else await fs.replaceBinary(root, name, current, value);
      }
    }
  }
  return recovery;
}

// src/binding-history.mjs
import path7 from "node:path";
import { readFile as readFile5, readdir as readdir5, stat as stat6 } from "node:fs/promises";
var maxEntries = 100;
var defaultLocalFs2 = createLocalFs();
function bindingStateFile(projectUrl, root, hostKey = "local") {
  const id = projectId(projectUrl);
  const bindingId = new URL(projectUrl).origin === SITE ? id : projectUrl.replace(/\/$/, "");
  const key = hostKey && hostKey !== "local" ? `${hostKey}
${bindingId}
${root}` : `${bindingId}
${root}`;
  return path7.join(stateDir(), "bindings", hash(key) + ".json");
}
function entryId(url, localDir, hostKey = "local") {
  const isRemote = hostKey && hostKey !== "local";
  const directory = isRemote ? path7.posix.resolve(localDir) : path7.resolve(localDir);
  const normalizedDir = !isRemote && process.platform === "win32" ? directory.toLowerCase() : directory;
  return hash((isRemote ? `${hostKey}
` : "") + url.replace(/\/$/, "") + "\n" + normalizedDir);
}
async function readHistory() {
  try {
    const value = JSON.parse(await readFile5(path7.join(stateDir(), "binding-history.json"), "utf8"));
    if (!Array.isArray(value)) return [];
    return value.filter((item) => typeof item?.projectUrl === "string" && typeof item.localDir === "string" && (path7.isAbsolute(item.localDir) || path7.posix.isAbsolute(item.localDir)) && typeof item.name === "string" && Number.isFinite(item.usedAt));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}
async function persist(entries) {
  const seen = /* @__PURE__ */ new Set();
  const unique = [];
  for (const entry of [...entries].sort((a, b) => b.usedAt - a.usedAt)) {
    const id = entryId(entry.projectUrl, entry.localDir, entry.hostKey || "local");
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(entry);
    if (unique.length >= maxEntries) break;
  }
  await savePrivate(path7.join(stateDir(), "binding-history.json"), unique);
  return unique;
}
async function rememberBinding(project, localDir, previousDir, hostKey = "local") {
  const isRemote = hostKey && hostKey !== "local";
  const validPath = typeof localDir === "string" && (isRemote ? path7.posix.isAbsolute(localDir) : path7.isAbsolute(localDir));
  if (!project || !validPath) return;
  const history = await readHistory();
  const previous = previousDir ? entryId(project.url, previousDir, hostKey) : null;
  const resolved = isRemote ? path7.posix.resolve(localDir) : path7.resolve(localDir);
  const entry = {
    projectUrl: project.url,
    localDir: resolved,
    name: project.name,
    usedAt: Date.now(),
    ...isRemote ? { hostKey } : {}
  };
  await persist([entry, ...history.filter((item) => entryId(item.projectUrl, item.localDir, item.hostKey || "local") !== previous)]);
}
async function forgetBinding(projectUrl, localDir, hostKey = "local") {
  const isRemote = hostKey && hostKey !== "local";
  const validPath = typeof localDir === "string" && (isRemote ? path7.posix.isAbsolute(localDir) : path7.isAbsolute(localDir));
  if (typeof projectUrl !== "string" || !validPath) return;
  const history = await readHistory();
  const target = entryId(projectUrl, localDir, hostKey);
  const next = history.filter((item) => entryId(item.projectUrl, item.localDir, item.hostKey || "local") !== target);
  if (next.length !== history.length) await persist(next);
}
async function pruneBindings(site, projects, fs = defaultLocalFs2) {
  const hostKey = fs.hostKey || "local";
  const history = await readHistory();
  const kept = [];
  for (const item of history) {
    if ((item.hostKey || "local") !== hostKey || !item.projectUrl.startsWith(site + "/project/")) {
      kept.push(item);
      continue;
    }
    const projectExists = projects.some((row) => row.url === item.projectUrl);
    const folderExists = (await fs.stat(item.localDir).catch(() => null))?.isDirectory === true;
    if (projectExists && folderExists) kept.push(item);
  }
  if (kept.length !== history.length) await persist(kept);
  return history.length - kept.length;
}
async function recoverHistory(projects) {
  const directory = path7.join(stateDir(), "bindings");
  const filenames = await readdir5(directory).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  const recovered = [];
  for (const filename of filenames) {
    if (!/^[a-f\d]{64}\.json$/.test(filename)) continue;
    const file = path7.join(directory, filename);
    try {
      const { root } = JSON.parse(await readFile5(file, "utf8"));
      if (typeof root !== "string" || !path7.isAbsolute(root)) continue;
      const project = projects.find((item) => path7.basename(bindingStateFile(item.url, root)) === filename);
      if (!project || !(await stat6(root)).isDirectory()) continue;
      recovered.push({ projectUrl: project.url, localDir: root, name: project.name, usedAt: (await stat6(file)).mtimeMs });
    } catch {
    }
  }
  return recovered;
}
async function listBindings(site, projects, settings, fs = defaultLocalFs2) {
  const hostKey = fs.hostKey || "local";
  const isRemote = hostKey !== "local";
  const stored = await readHistory();
  const known = new Set(stored.map((item) => entryId(item.projectUrl, item.localDir, item.hostKey || "local")));
  const extra = isRemote ? [] : (await recoverHistory(projects)).filter((item) => !known.has(entryId(item.projectUrl, item.localDir, "local")));
  const current = projects.find((project) => project.url === settings.projectUrl);
  const validCurrentDir = fs.isAbsolute(settings.localDir || "");
  if (current && validCurrentDir && !known.has(entryId(current.url, settings.localDir, hostKey))) {
    extra.unshift({
      projectUrl: current.url,
      localDir: fs.resolve(settings.localDir),
      name: current.name,
      usedAt: Date.now(),
      ...isRemote ? { hostKey } : {}
    });
  }
  const entries = extra.length ? await persist([...stored, ...extra]) : stored;
  const currentId = settings.projectUrl && validCurrentDir ? entryId(settings.projectUrl, settings.localDir, hostKey) : "";
  return Promise.all(entries.filter((item) => (item.hostKey || "local") === hostKey && item.projectUrl.startsWith(site + "/project/")).map(async (item) => {
    const project = projects.find((row) => row.url === item.projectUrl);
    const id = entryId(item.projectUrl, item.localDir, hostKey);
    const folderAvailable = (await fs.stat(item.localDir).catch(() => null))?.isDirectory === true;
    return {
      ...item,
      id,
      name: project?.name ?? item.name,
      current: id === currentId,
      available: Boolean(project && folderAvailable),
      reason: !project ? "project" : !folderAvailable ? "folder" : null
    };
  }));
}

// src/worker.mjs
var dispose;
var execFileAsync = promisify(execFile);
async function resolveOrcaCli() {
  const bundled = path8.join(path8.dirname(process.execPath), "resources", "bin", process.platform === "win32" ? "orca.exe" : "orca");
  try {
    await access(bundled);
    return bundled;
  } catch {
    return "orca";
  }
}
async function assertDirEmpty(fs, directory, code = "upload_input") {
  const empty = await fs.isDirEmpty(directory);
  if (!empty) throw new SyncError(code, "\u672C\u5730\u76EE\u6807\u76EE\u5F55\u4E0D\u662F\u7A7A\u6587\u4EF6\u5939\u3002");
}
function validFolderName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 && name.trim() === name && !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && !name.endsWith(".") && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}
async function checkFolderMove(fs, from, to) {
  const source = await fs.lstat(from);
  if (!source.isDirectory) throw new SyncError("rename_input", "The bound path must be a regular folder.");
  if (from === to) return;
  const worktreeLink = await fs.lstat(fs.join(from, ".git")).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (worktreeLink?.isFile) throw new SyncError("rename_input", "Move this linked Git worktree in Git or Orca first, then bind its new folder.");
  const target = await fs.lstat(to).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const sameWindowsFolder = target && !fs.isRemote && process.platform === "win32" && from.toLowerCase() === to.toLowerCase() && source.dev === target.dev && source.ino === target.ino;
  if (target && !sameWindowsFolder) throw new SyncError("rename_input", "A file or folder already exists at the new path.");
}
function normalizeFsPath(p) {
  const unified = String(p || "").replaceAll("\\", "/").replace(/\/+$/, "");
  return process.platform === "win32" ? unified.toLowerCase() : unified;
}
async function findMatchingWorkspaces(orca, fullPath) {
  if (orca.host?.has && !orca.host.has("workspace.list")) return [];
  const workspaces = (await orca.host.call("workspace.list", {}).catch(() => null))?.workspaces || [];
  const normalizedTarget = normalizeFsPath(fullPath);
  return workspaces.filter((ws) => ws?.id && ws?.path).map((ws) => ({ ws, norm: normalizeFsPath(ws.path) })).filter(({ norm }) => normalizedTarget === norm || normalizedTarget.startsWith(norm + "/")).sort((a, b) => b.norm.length - a.norm.length);
}
async function waitForMatchingWorkspaces(orca, fullPath, attempts = 6, delayMs = 150) {
  for (let i2 = 0; i2 < attempts; i2++) {
    const matches = await findMatchingWorkspaces(orca, fullPath);
    if (matches.length) return matches;
    if (i2 + 1 < attempts) await new Promise((resolve3) => setTimeout(resolve3, delayMs));
  }
  return [];
}
async function registerLocalFolderInOrca(orca, folderPath) {
  const cli = await resolveOrcaCli();
  const { ELECTRON_RUN_AS_NODE: _ignored, ...cleanEnv } = process.env;
  await execFileAsync(cli, ["repo", "add", "--path", path8.resolve(folderPath), "--kind", "folder", "--json"], {
    env: cleanEnv,
    timeout: 15e3,
    windowsHide: true
  });
}
async function openInOrcaEditor(orca, fullPath, boundRoot, fallbackWorkspace, isRemote) {
  if (!orca.host?.has || !orca.host.has("editor.open")) {
    throw new SyncError("file_open", "\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u5728 Orca \u6807\u7B7E\u9875\u4E2D\u6253\u5F00\u6587\u4EF6\u3002");
  }
  const tryOpenMatches = async (matches2) => {
    let err2;
    for (const { ws, norm } of matches2) {
      const relPath = String(fullPath).replaceAll("\\", "/").slice(norm.length + 1);
      const attempts = relPath ? [{ workspaceId: ws.id, path: relPath }, { workspaceId: ws.id, path: fullPath }] : [{ workspaceId: ws.id, path: fullPath }];
      for (const params of attempts) {
        try {
          await orca.host.call("editor.open", params);
          return params;
        } catch (error) {
          err2 = error;
        }
      }
    }
    return { err: err2 };
  };
  let matches = isRemote ? [] : await findMatchingWorkspaces(orca, fullPath);
  if (!matches.length && fallbackWorkspace?.id && fallbackWorkspace?.path) {
    const norm = normalizeFsPath(fallbackWorkspace.path);
    const targetNorm = normalizeFsPath(fullPath);
    if (targetNorm === norm || targetNorm.startsWith(norm + "/")) {
      matches = [{ ws: { id: fallbackWorkspace.id, path: fallbackWorkspace.path }, norm }];
    }
  }
  let outcome = matches.length ? await tryOpenMatches(matches) : {};
  if (outcome.workspaceId) return outcome;
  if (!isRemote && boundRoot && path8.isAbsolute(boundRoot)) {
    try {
      await registerLocalFolderInOrca(orca, boundRoot);
      matches = await waitForMatchingWorkspaces(orca, fullPath);
      if (matches.length) {
        outcome = await tryOpenMatches(matches);
        if (outcome.workspaceId) return outcome;
      }
    } catch (error) {
      orca.log?.(`orca repo add failed for ${boundRoot}: ${error?.message || "unknown"}`);
    }
  }
  const contextId = fallbackWorkspace?.id || (await orca.host.call("workspace.readContext").catch(() => null))?.workspaceId;
  let lastError = outcome.err;
  if (contextId) {
    try {
      await orca.host.call("editor.open", { workspaceId: contextId, path: fullPath });
      return { workspaceId: contextId, path: fullPath };
    } catch (error) {
      lastError = error;
    }
  }
  orca.log?.(`editor.open failed for ${fullPath}: ${lastError?.code || lastError?.message || "unknown"}`);
  if (lastError?.code === "capability_denied" || lastError?.code === "consent_required") {
    throw new SyncError("file_open", "Orca \u672A\u6388\u4E88\u6253\u5F00\u7F16\u8F91\u5668\u6807\u7B7E\u9875\u7684\u6743\u9650\uFF0C\u8BF7\u91CD\u65B0\u5BA1\u6279\u52A0\u8F7D\u63D2\u4EF6\u3002");
  }
  throw new SyncError("file_open", "\u65E0\u6CD5\u5728 Orca \u65B0\u6807\u7B7E\u9875\u6253\u5F00\u8BE5\u6587\u4EF6\uFF0C\u8BF7\u786E\u8BA4\u6587\u4EF6\u5B58\u5728\u4E14\u76EE\u5F55\u4F4D\u4E8E\u5F53\u524D\u5DE5\u4F5C\u533A\u3002");
}
async function readRemoteBindings() {
  try {
    const data = JSON.parse(await readFile6(path8.join(stateDir(), "host-bindings.json"), "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch (error) {
    if (error.code === "ENOENT") return {};
    return {};
  }
}
async function writeRemoteBinding(hostKey, patch) {
  const all = await readRemoteBindings();
  all[hostKey] = { ...all[hostKey] || { localDir: "", projectUrl: "", enabled: false }, ...patch };
  await savePrivate(path8.join(stateDir(), "host-bindings.json"), all);
  return all[hostKey];
}
function createController(orca, { open: open3 = openSession, Login = LoginFlow, projectsFrom = listProjects, Remote = OverleafRemote, Engine = SyncEngine, pull = initializeLocal, upload = importProject, renameRemote = renameProject, workspaceRouter, localFs = createLocalFs() } = {}) {
  const runners = /* @__PURE__ */ new Map();
  const remoteResume = /* @__PURE__ */ new Map();
  let flow, settingsTimer;
  let account = { phase: "unknown", message: "\u6B63\u5728\u68C0\u67E5\u767B\u5F55\u72B6\u6001\u2026" };
  let projects = [];
  let customSites = [];
  let uploadPlan;
  let forcePreview;
  let operation = null;
  let manualDeletion = null;
  let site = SITE;
  let internal = false;
  let tail = Promise.resolve();
  const serial = (action) => {
    const task = tail.then(action);
    tail = task.catch(() => {
    });
    return task;
  };
  const config = () => orca.settings.get();
  const sessionPath = async (origin = site) => {
    const settings = await config();
    const custom = origin === SITE ? settings.sessionFile : origin === OVERLEAF ? settings.overleafSessionFile : "";
    return String(custom || defaultSession(origin));
  };
  const fsForWorkspace = (workspace) => workspace?.target && workspaceRouter?.createFs ? workspaceRouter.createFs(workspace.target) : localFs;
  const getHostBinding = async (fs) => {
    if (!fs.isRemote) {
      const settings = await config();
      return { localDir: settings.localDir || "", projectUrl: settings.projectUrl || "", enabled: Boolean(settings.enabled) };
    }
    const all = await readRemoteBindings();
    const entry = all[fs.hostKey] || {};
    return { localDir: entry.localDir || "", projectUrl: entry.projectUrl || "", enabled: Boolean(entry.enabled) };
  };
  const setHostBinding = async (fs, patch) => {
    if (!fs.isRemote) {
      internal = true;
      try {
        for (const [name, value] of Object.entries(patch)) await orca.settings.set(name, value);
      } finally {
        internal = false;
      }
      return;
    }
    await writeRemoteBinding(fs.hostKey, patch);
  };
  const setGlobalSettings = async (values) => {
    internal = true;
    try {
      for (const [name, value] of Object.entries(values)) await orca.settings.set(name, value);
    } finally {
      internal = false;
    }
  };
  const keyFor = (binding, settings) => JSON.stringify([binding.localDir, binding.projectUrl, settings.sessionFile, settings.overleafSessionFile]);
  const snapshot = async (fs = localFs) => {
    const binding = await getHostBinding(fs);
    const runner = runners.get(fs.hostKey);
    return {
      site,
      customSites: [...customSites],
      account,
      projects,
      binding,
      sync: runner?.engine?.snapshot() || { running: false, files: {}, progress: null },
      operation: operation ? { ...operation } : null
    };
  };
  const runOperation = async (action, phase, fn) => {
    const id = randomUUID4();
    operation = { id, action, phase, percent: 4, completed: 0, total: 0, detail: null, determinate: true };
    const update = (patch) => {
      if (operation?.id !== id) return;
      const nextPercent = typeof patch.percent === "number" ? Math.max(operation.percent, Math.min(100, Math.round(patch.percent))) : operation.percent;
      operation = { ...operation, ...patch, percent: nextPercent };
    };
    const range = (from, to, phaseName) => (event) => {
      const total = event?.total || 0;
      const completed = event?.completed || 0;
      const ratio = total > 0 ? completed / total : typeof event?.percent === "number" ? event.percent / 100 : 0;
      update({
        phase: phaseName || event?.phase || operation?.phase,
        percent: from + (to - from) * Math.max(0, Math.min(1, ratio)),
        completed,
        total,
        detail: event?.detail ?? null,
        determinate: total > 0 || typeof event?.percent === "number" ? true : event?.determinate ?? true
      });
    };
    try {
      return await fn({ update, range });
    } finally {
      if (operation?.id === id) operation = null;
    }
  };
  const stopHost = async (hostKey = "local") => {
    const runner = runners.get(hostKey);
    if (!runner) return;
    runners.delete(hostKey);
    await runner.engine?.stop().catch(() => {
    });
    await runner.connection?.close().catch(() => {
    });
  };
  const stopAll = async () => {
    for (const hostKey of [...runners.keys()]) await stopHost(hostKey);
  };
  const saveBinding = (project, localDir, previousDir, hostKey = "local") => rememberBinding(project, localDir, previousDir, hostKey).catch((error) => {
    console.warn("Could not save binding history:", error.code || error.name);
  });
  const syncRemoteRename = async (fs, url, rawName, previousName) => {
    const name = typeof rawName === "string" ? rawName.trim() : "";
    if (!name) return;
    projects = projects.map((item) => item.url === url ? { ...item, name } : item);
    const binding = await getHostBinding(fs);
    if (binding.projectUrl !== url || !binding.localDir || !fs.isAbsolute(binding.localDir)) return;
    const from = fs.resolve(binding.localDir);
    const parent = fs.dirname(from);
    if (from === parent || !validFolderName(name) || name.length > 100) return;
    const currentBase = fs.basename(from);
    const matchesPrevious = !previousName || currentBase === previousName || !fs.isRemote && process.platform === "win32" && currentBase.toLowerCase() === previousName.toLowerCase();
    const to = fs.join(parent, name);
    if (!matchesPrevious || from === to) {
      await saveBinding(projects.find((item) => item.url === url), from, void 0, fs.hostKey);
      return;
    }
    try {
      await checkFolderMove(fs, from, to);
    } catch {
      return;
    }
    const resume = Boolean(binding.enabled);
    await setHostBinding(fs, { enabled: false });
    await stopHost(fs.hostKey);
    try {
      await checkFolderMove(fs, from, to);
      await fs.rename(from, to);
      await setHostBinding(fs, { localDir: to });
      const previous = await readFile6(bindingStateFile(url, from, fs.hostKey), "utf8").catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      const state = previous && JSON.parse(previous);
      const baseline = state?.root === from ? state.baseline : {};
      await savePrivate(bindingStateFile(url, to, fs.hostKey), { root: to, baseline });
      await saveBinding(projects.find((item) => item.url === url), to, from, fs.hostKey);
    } catch {
    }
    if (resume) {
      try {
        await start(fs);
        await setHostBinding(fs, { enabled: true });
      } catch {
        await stopHost(fs.hostKey);
      }
    }
  };
  const refresh = async (fs = localFs) => {
    let current;
    const previousProjects = projects;
    try {
      current = await open3(await sessionPath());
      projects = await projectsFrom(current.context, site);
      account = { phase: "authenticated", message: `\u5DF2\u767B\u5F55 \xB7 ${projects.length} \u4E2A\u9879\u76EE`, checkedAt: (/* @__PURE__ */ new Date()).toISOString() };
    } catch (error) {
      projects = [];
      account = error.code === "ENOENT" || error.code === "login_required" ? { phase: "signed_out", message: `\u8BF7\u5148\u767B\u5F55 ${siteDisplayName(site)}\u3002` } : { phase: "unknown", message: "\u6682\u65F6\u65E0\u6CD5\u8BFB\u53D6\u9879\u76EE\u5217\u8868\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u91CD\u65B0\u767B\u5F55\u3002" };
    } finally {
      await current?.close();
    }
    const binding = await getHostBinding(fs);
    if (binding.projectUrl) {
      const prev = previousProjects.find((item) => item.url === binding.projectUrl);
      const next = projects.find((item) => item.url === binding.projectUrl);
      if (prev && next && prev.name !== next.name) {
        await syncRemoteRename(fs, next.url, next.name, prev.name);
      }
    }
    return snapshot(fs);
  };
  const start = async (fs = localFs, expectedDocs, onProgress) => {
    const settings = await config();
    const binding = await getHostBinding(fs);
    const activeKey = keyFor(binding, settings);
    const existing = runners.get(fs.hostKey);
    if (existing?.engine && existing.activeKey === activeKey) return;
    await stopHost(fs.hostKey);
    projectId(String(binding.projectUrl || ""));
    const origin = new URL(binding.projectUrl).origin;
    if (!binding.localDir || !fs.isAbsolute(binding.localDir)) throw Error("\u8BF7\u586B\u5199\u76EE\u5F55\u7684\u7EDD\u5BF9\u8DEF\u5F84\u3002");
    const root = fs.resolve(binding.localDir);
    const boundUrl = binding.projectUrl;
    const connection = await open3(await sessionPath(origin));
    const engine = new Engine({ root, remote: new Remote(connection.context, boundUrl), stateFile: bindingStateFile(boundUrl, root, fs.hostKey), fs });
    engine.on?.("remoteRename", ({ from, to }) => {
      void serial(() => syncRemoteRename(fs, boundUrl, to, from)).catch(() => {
      });
    });
    runners.set(fs.hostKey, { engine, connection, activeKey });
    try {
      await engine.start(expectedDocs, onProgress ? { onProgress } : void 0);
    } catch (e) {
      await stopHost(fs.hostKey);
      throw e;
    }
  };
  const actions = {
    "app.status": async (_input, fs) => {
      const value = await snapshot(fs);
      if (fs.isRemote && value.binding.enabled && !runners.has(fs.hostKey) && Date.now() >= (remoteResume.get(fs.hostKey) ?? 0)) {
        remoteResume.set(fs.hostKey, Infinity);
        void serial(async () => {
          if ((await getHostBinding(fs)).enabled) await start(fs);
        }).catch(() => {
        }).finally(() => {
          remoteResume.set(fs.hostKey, Date.now() + 3e4);
        });
      }
      return value;
    },
    "site.select": async (input, fs) => {
      let target;
      try {
        target = normalizeSiteOrigin(input?.site);
      } catch (error) {
        throw new SyncError("site_input", error.message);
      }
      if (!Object.hasOwn(SITE_NAMES, target)) {
        registerCustomSite(target);
        if (!customSites.includes(target)) customSites = await saveCustomSites([...customSites, target]);
      }
      if (site === target) return snapshot(fs);
      await flow?.close();
      flow = null;
      uploadPlan = null;
      await setGlobalSettings({ site: target });
      site = target;
      projects = [];
      return refresh(fs);
    },
    "site.addCustom": async (input, fs) => {
      let target;
      try {
        target = normalizeSiteOrigin(input?.url);
      } catch (error) {
        throw new SyncError("site_input", error.message);
      }
      if (!Object.hasOwn(SITE_NAMES, target)) {
        registerCustomSite(target);
        if (!customSites.includes(target)) customSites = await saveCustomSites([...customSites, target]);
      }
      await flow?.close();
      flow = null;
      uploadPlan = null;
      await setGlobalSettings({ site: target });
      site = target;
      projects = [];
      return refresh(fs);
    },
    "site.removeCustom": async (input, fs) => {
      const target = typeof input?.url === "string" ? input.url.trim() : "";
      if (!target || Object.hasOwn(SITE_NAMES, target)) throw new SyncError("site_input", "\u5185\u7F6E\u7AD9\u70B9\u4E0D\u53EF\u5220\u9664\u3002");
      customSites = await saveCustomSites(customSites.filter((item) => item !== target));
      unregisterCustomSite(target);
      if (site === target) {
        await flow?.close();
        flow = null;
        uploadPlan = null;
        await setGlobalSettings({ site: SITE });
        site = SITE;
        projects = [];
        return refresh(fs);
      }
      return snapshot(fs);
    },
    "projects.refresh": (_input, fs) => refresh(fs),
    "auth.begin": async (_input, fs) => {
      uploadPlan = null;
      if (!flow?.context) {
        const binding = await getHostBinding(fs);
        if (binding.projectUrl?.startsWith(site + "/")) {
          await setHostBinding(fs, { enabled: false });
          await stopHost(fs.hostKey);
        }
        flow = new Login({ sessionFile: await sessionPath(), site });
      }
      account = { phase: "waiting", message: "\u8BF7\u5728\u4E34\u65F6\u5B98\u7F51\u7A97\u53E3\u5B8C\u6210\u767B\u5F55\u3002" };
      const value = await flow.begin();
      if (value.phase === "authenticated") {
        flow = null;
        return { ...value, app: await refresh(fs) };
      }
      return value;
    },
    "auth.poll": async (input, fs) => {
      if (!flow) throw Error("\u767B\u5F55\u7A97\u53E3\u5DF2\u5173\u95ED\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u3002");
      const value = await flow.poll(input?.flowId);
      if (value.phase === "authenticated") {
        flow = null;
        return { ...value, app: await refresh(fs) };
      }
      return value;
    },
    "auth.input": (input) => {
      if (!flow) throw Error("\u767B\u5F55\u7A97\u53E3\u5DF2\u5173\u95ED\u3002");
      return flow.input(input);
    },
    "auth.cancel": async (_input, fs) => {
      await flow?.close();
      flow = null;
      return refresh(fs);
    },
    "auth.logout": async (_input, fs) => {
      uploadPlan = null;
      const binding = await getHostBinding(fs);
      if (binding.projectUrl?.startsWith(site + "/")) {
        await setHostBinding(fs, { enabled: false });
        await stopHost(fs.hostKey);
      }
      await flow?.close();
      flow = null;
      const file = await sessionPath();
      try {
        await readSession(file);
        await rm2(file);
      } catch (e) {
        if (e.code !== "ENOENT") throw Error("\u65E0\u6CD5\u6E05\u9664\u6B64\u63D2\u4EF6\u4F1A\u8BDD\uFF0C\u8BF7\u68C0\u67E5\u4F1A\u8BDD\u6587\u4EF6\u6743\u9650\u3002");
      }
      account = { phase: "signed_out", message: "\u5DF2\u9000\u51FA\u6B64\u63D2\u4EF6\u4F1A\u8BDD\u3002" };
      projects = [];
      return snapshot(fs);
    },
    "directories.list": async (input, fs) => {
      if (account.phase !== "authenticated") throw Error("\u8BF7\u5148\u767B\u5F55\u518D\u6D4F\u89C8\u76EE\u5F55\u3002");
      const requested = input?.directory;
      if (requested != null && (typeof requested !== "string" || !fs.isAbsolute(requested) || requested.length > 4096)) {
        throw Error("\u8BF7\u586B\u5199\u76EE\u5F55\u7684\u7EDD\u5BF9\u8DEF\u5F84\u3002");
      }
      return fs.listDir(requested);
    },
    "directories.create": async (input, fs) => {
      if (account.phase !== "authenticated") throw Error("\u8BF7\u5148\u767B\u5F55\u518D\u6D4F\u89C8\u76EE\u5F55\u3002");
      const { directory, name } = input ?? {};
      if (typeof directory !== "string" || !fs.isAbsolute(directory) || directory.length > 4096) {
        throw Error("\u8BF7\u586B\u5199\u76EE\u5F55\u7684\u7EDD\u5BF9\u8DEF\u5F84\u3002");
      }
      if (!validFolderName(name)) throw Error("\u8BF7\u8F93\u5165\u6709\u6548\u7684\u6587\u4EF6\u5939\u540D\u79F0\u3002");
      const folder = fs.join(directory, name);
      try {
        await fs.mkdir(folder);
      } catch (error) {
        if (error.code === "EEXIST") throw Error("\u540C\u540D\u6587\u4EF6\u6216\u6587\u4EF6\u5939\u5DF2\u5B58\u5728\u3002");
        throw Error("\u65E0\u6CD5\u65B0\u5EFA\u6587\u4EF6\u5939\uFF0C\u8BF7\u68C0\u67E5\u76EE\u5F55\u6743\u9650\u3002");
      }
      return { directory: folder };
    },
    "project.bind": async (input, fs) => {
      const project = projects.find((p) => p.id === input?.projectId);
      if (account.phase !== "authenticated" || !project) throw Error("\u8BF7\u5148\u767B\u5F55\u5E76\u9009\u62E9\u9879\u76EE\u3002");
      if (typeof input.localDir !== "string" || !fs.isAbsolute(input.localDir) || input.localDir.length > 4096) throw Error("\u8BF7\u586B\u5199\u76EE\u5F55\u7684\u7EDD\u5BF9\u8DEF\u5F84\u3002");
      const localDir = fs.resolve(input.localDir);
      await assertDirEmpty(fs, localDir, "pull_not_empty");
      return runOperation("pull", "connecting", async ({ update, range }) => {
        await setHostBinding(fs, { enabled: false });
        await stopHost(fs.hostKey);
        let current, remote;
        try {
          update({ phase: "connecting", percent: 8 });
          current = await open3(await sessionPath());
          remote = new Remote(current.context, project.url);
          const pullOptions = input.overwrite === true ? { overwrite: true } : { skipExisting: true };
          await pull(remote, localDir, { ...pullOptions, onProgress: range(12, 78, "pulling"), fs });
        } finally {
          await remote?.close();
          await current?.close();
        }
        await setHostBinding(fs, { projectUrl: project.url, localDir, enabled: true });
        update({ phase: "starting_sync", percent: 80, detail: null });
        await start(fs, void 0, range(80, 96, "starting_sync"));
        await saveBinding(project, localDir, void 0, fs.hostKey);
        update({ phase: "starting_sync", percent: 100, detail: null });
        return snapshot(fs);
      });
    },
    "binding.history": async (input, fs) => {
      if (account.phase !== "authenticated") throw new SyncError("history_signin", "Sign in to view binding history.");
      if (input?.prune === true) await pruneBindings(site, projects, fs);
      const list = await listBindings(site, projects, await getHostBinding(fs), fs);
      return input?.onlyAvailable === true ? list.filter((item) => item.available) : list;
    },
    "binding.useHistory": async (input, fs) => {
      if (account.phase !== "authenticated") throw new SyncError("history_signin", "Sign in to use binding history.");
      const previous = await getHostBinding(fs);
      const entry = (await listBindings(site, projects, previous, fs)).find((item) => item.id === input?.id);
      if (!entry?.available) throw new SyncError("history_unavailable", "The project or local folder is unavailable.");
      if (entry.current) return snapshot(fs);
      return runOperation("switch", "switching", async ({ update, range }) => {
        const resume = Boolean(previous.enabled);
        const oldBinding = { projectUrl: previous.projectUrl || "", localDir: previous.localDir || "" };
        update({ phase: "switching", percent: 15 });
        await setHostBinding(fs, { enabled: false });
        await stopHost(fs.hostKey);
        try {
          update({ phase: "switching", percent: 35 });
          await setHostBinding(fs, { projectUrl: entry.projectUrl, localDir: entry.localDir });
          if (resume) {
            update({ phase: "starting_sync", percent: 45 });
            await start(fs, void 0, range(45, 95, "starting_sync"));
            await setHostBinding(fs, { enabled: true });
          }
        } catch {
          await stopHost(fs.hostKey);
          await setHostBinding(fs, oldBinding);
          if (resume) {
            try {
              await start(fs);
              await setHostBinding(fs, { enabled: true });
            } catch {
              await stopHost(fs.hostKey);
              throw new SyncError("history_switch", "Could not switch bindings. The previous binding was restored with sync stopped.");
            }
          }
          throw new SyncError("history_switch", "Could not switch bindings. The previous binding was restored.");
        }
        await saveBinding(projects.find((project) => project.url === entry.projectUrl), entry.localDir, void 0, fs.hostKey);
        update({ phase: "switching", percent: 100 });
        return snapshot(fs);
      });
    },
    "project.renameBound": async (input, fs) => {
      const binding = await getHostBinding(fs);
      const project = projects.find((item) => item.url === binding.projectUrl);
      if (account.phase !== "authenticated" || !project || input?.projectUrl !== project.url || input?.localDir !== binding.localDir || !fs.isAbsolute(binding.localDir || "")) {
        throw new SyncError("rename_input", "The binding changed. Reopen the rename dialog.");
      }
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (!validFolderName(name) || name.length > 100) {
        throw new SyncError("rename_input", "Enter a name of up to 100 characters that is also valid as a folder name.");
      }
      const from = fs.resolve(binding.localDir);
      const parent = fs.dirname(from);
      if (from === parent) throw new SyncError("rename_input", "A drive or filesystem root cannot be renamed.");
      const to = fs.join(parent, name);
      const move = from !== to;
      await checkFolderMove(fs, from, to);
      if (!move && project.name === name) return { app: await snapshot(fs), warning: null };
      return runOperation("rename", "renaming", async ({ update, range }) => {
        update({ phase: "connecting", percent: 12 });
        const current = await open3(await sessionPath());
        let warning = null, moved = false, remoteConfirmed = false, resume = false;
        try {
          const latest = (await projectsFrom(current.context, site)).find((item) => item.id === project.id);
          if (!latest) throw new SyncError("rename_input", "The bound project is no longer available.");
          resume = Boolean(binding.enabled);
          update({ phase: "renaming", percent: 28 });
          await setHostBinding(fs, { enabled: false });
          await stopHost(fs.hostKey);
          if (move) {
            await checkFolderMove(fs, from, to);
            try {
              await fs.rename(from, to);
            } catch {
              throw new SyncError("rename_input", "Could not rename the local folder. Close applications using it and try again.");
            }
            moved = true;
            await setHostBinding(fs, { localDir: to });
          }
          update({ phase: "renaming", percent: 55 });
          if (latest.name !== name) {
            try {
              await renameRemote(current.context, project.url, name);
            } catch (error) {
              if (error.code !== "rename_uncertain") throw error;
              const verified = (await projectsFrom(current.context, site).catch(() => [])).find((item) => item.id === project.id);
              if (verified?.name !== name) {
                warning = "The remote rename is unconfirmed. Check the project name online before resuming sync.";
                resume = false;
              }
            }
          }
          if (!warning) remoteConfirmed = true;
          if (remoteConfirmed) projects = projects.map((item) => item.id === project.id ? { ...item, name } : item);
          update({ phase: "renaming", percent: 75 });
          if (moved) {
            const previous = await readFile6(bindingStateFile(project.url, from, fs.hostKey), "utf8").catch((error) => {
              if (error.code !== "ENOENT") throw error;
              return null;
            });
            const state = previous && JSON.parse(previous);
            const baseline = state?.root === from ? state.baseline : {};
            await savePrivate(bindingStateFile(project.url, to, fs.hostKey), { root: to, baseline });
          }
        } catch (error) {
          if (remoteConfirmed || warning) {
            resume = false;
            warning = "The folder was renamed, but sync could not be restored. Check the binding before starting sync.";
          } else if (moved) {
            try {
              await checkFolderMove(fs, to, from);
              await fs.rename(to, from);
              await setHostBinding(fs, { localDir: from });
            } catch {
              resume = false;
              warning = "The remote rename failed and the local folder could not be restored automatically. Check the saved folder path.";
            }
          }
          if (!warning) {
            if (resume) {
              try {
                await start(fs);
                await setHostBinding(fs, { enabled: true });
              } catch {
                await stopHost(fs.hostKey);
                throw new SyncError("rename_input", "Rename failed. Sync could not be restarted.");
              }
            }
            if (error.code === "rename_rejected") throw new SyncError("rename_input", error.message);
            throw error;
          }
        } finally {
          await current.close().catch(() => {
          });
        }
        if (resume) {
          update({ phase: "starting_sync", percent: 80 });
          try {
            await start(fs, void 0, range(80, 96, "starting_sync"));
            await setHostBinding(fs, { enabled: true });
          } catch {
            await stopHost(fs.hostKey);
            warning = "The names were updated, but sync could not restart. Click Start Sync to retry.";
          }
        }
        const finalDir = (await getHostBinding(fs)).localDir;
        if (finalDir === to) await saveBinding(projects.find((item) => item.id === project.id), to, move ? from : void 0, fs.hostKey);
        update({ phase: "renaming", percent: 100 });
        return { app: await snapshot(fs), warning };
      });
    },
    "project.uploadPreview": async (input, fs) => {
      uploadPlan = null;
      if (account.phase !== "authenticated") throw new SyncError("upload_login", "\u8BF7\u5148\u767B\u5F55\u6240\u9009\u7AD9\u70B9\u3002");
      return runOperation("preview", "scanning", async ({ update }) => {
        if (typeof input?.localDir !== "string" || !fs.isAbsolute(input.localDir) || input.localDir.length > 4096) {
          throw new SyncError("upload_input", "\u8BF7\u9009\u62E9\u8981\u65B0\u5EFA\u9879\u76EE\u7684\u672C\u5730\u76EE\u5F55\u3002");
        }
        const root = fs.resolve(input.localDir);
        const requestedName = typeof input?.name === "string" ? input.name.trim() : "";
        if (requestedName && projects.some((item) => item.name.trim().toLowerCase() === requestedName.toLowerCase())) {
          throw new SyncError("upload_input", "\u8FDC\u7AEF\u5DF2\u5B58\u5728\u540C\u540D\u9879\u76EE\uFF0C\u76EE\u6807\u9879\u76EE\u4E0D\u662F\u7A7A\u6587\u4EF6\u5939\u3002");
        }
        const plan = await planUpload(root, { allowEmpty: true, fs });
        if (plan.starter) await assertDirEmpty(fs, root, "upload_input");
        const token = randomUUID4();
        uploadPlan = { ...plan, token, hostKey: fs.hostKey };
        update({ phase: "scanning", percent: 100, completed: 1, total: 1, determinate: true });
        return {
          token,
          root: plan.root,
          name: requestedName || fs.basename(plan.root),
          files: plan.starter ? ["main.tex"] : plan.files.map((file) => file.name),
          bytes: plan.bytes,
          starter: plan.starter
        };
      });
    },
    "project.upload": async (input, fs) => {
      if (account.phase !== "authenticated") throw new SyncError("upload_login", "\u8BF7\u5148\u767B\u5F55\u6240\u9009\u7AD9\u70B9\u3002");
      const plan = uploadPlan;
      if (!plan || plan.token !== input?.token || plan.hostKey !== fs.hostKey) throw new SyncError("upload_input", "\u8BF7\u91CD\u65B0\u9884\u89C8\u8981\u65B0\u5EFA\u7684\u9879\u76EE\u76EE\u5F55\u3002");
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (!name || name.length > 100 || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) {
        throw new SyncError("upload_input", "\u9879\u76EE\u540D\u79F0\u987B\u4E3A 1 \u5230 100 \u4E2A\u5B57\u7B26\uFF0C\u4E14\u4E0D\u80FD\u5305\u542B\u6587\u4EF6\u540D\u4FDD\u7559\u5B57\u7B26\u3002");
      }
      if (plan.starter) await assertDirEmpty(fs, plan.root, "upload_input");
      if (projects.some((item) => item.name.trim().toLowerCase() === name.toLowerCase())) {
        throw new SyncError("upload_input", "\u8FDC\u7AEF\u5DF2\u5B58\u5728\u540C\u540D\u9879\u76EE\uFF0C\u76EE\u6807\u9879\u76EE\u4E0D\u662F\u7A7A\u6587\u4EF6\u5939\u3002");
      }
      uploadPlan = null;
      return runOperation("create", "packaging", async ({ update, range }) => {
        const zip = await buildProjectZip(plan, {
          fs,
          onProgress: (event) => {
            if (event.phase === "compressing") {
              update({ phase: "packaging", percent: 26, completed: event.total, total: event.total, detail: null });
            } else {
              range(5, 24, "packaging")(event);
            }
          }
        });
        update({ phase: "uploading", percent: 30, completed: 0, total: 0, detail: null });
        const current = await open3(await sessionPath());
        let project;
        let nameWarning;
        try {
          project = await upload(current.context, name, zip, site, {
            onProgress: (event) => {
              if (event.phase === "authenticating") update({ phase: "uploading", percent: 34 });
              else if (event.phase === "uploading") update({ phase: "uploading", percent: 45 });
              else if (event.phase === "uploaded") update({ phase: "uploading", percent: 72 });
            }
          });
          const findImported = async () => (await projectsFrom(current.context, site)).find((item) => item.id === project.id);
          try {
            const imported = await findImported();
            if (!imported) throw new Error("Imported project is missing from the site project list");
            project = imported;
            if (project.name !== name) {
              await renameRemote(current.context, project.url, name);
              project = await findImported() ?? project;
            }
            if (project.name !== name) throw new Error("Requested name was not confirmed by the site");
          } catch {
            nameWarning = "\u9879\u76EE\u5DF2\u521B\u5EFA\uFF0C\u4F46\u672A\u80FD\u786E\u8BA4\u8FDC\u7AEF\u9879\u76EE\u540D\u4E0E\u8F93\u5165\u4E00\u81F4\u3002\u8BF7\u5728\u7AD9\u70B9\u6838\u5BF9\u9879\u76EE\u540D\u3002";
          }
        } finally {
          await current.close().catch(() => {
          });
        }
        projects = [...projects.filter((p) => p.id !== project.id), project].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
        account = { ...account, message: `\u5DF2\u767B\u5F55 \xB7 ${projects.length} \u4E2A\u9879\u76EE` };
        let warning;
        try {
          await setHostBinding(fs, { enabled: false });
          await stopHost(fs.hostKey);
          if (plan.starter) {
            update({ phase: "pulling", percent: 75 });
            const connection = await open3(await sessionPath());
            let remote;
            try {
              remote = new Remote(connection.context, project.url);
              await pull(remote, plan.root, { skipExisting: true, onProgress: range(75, 84, "pulling"), fs });
            } finally {
              await remote?.close();
              await connection.close();
            }
          }
          await setHostBinding(fs, { projectUrl: project.url, localDir: plan.root });
          update({ phase: "starting_sync", percent: 85, detail: null });
          const expectedDocs = plan.starter ? ["main.tex"] : plan.files.map((file) => file.name).filter((name2) => SYNC_DOC_RE.test(name2));
          await start(fs, expectedDocs, range(85, 98, "starting_sync"));
          await setHostBinding(fs, { enabled: true });
        } catch (error) {
          await stopHost(fs.hostKey);
          warning = error.code === "import_documents" ? "\u9879\u76EE\u5DF2\u521B\u5EFA\uFF0C\u4F46\u5BFC\u5165\u540E\u7684 TeX \u8DEF\u5F84\u4E0E\u672C\u5730\u4E0D\u4E00\u81F4\uFF0C\u540C\u6B65\u672A\u542F\u52A8\u3002\u8BF7\u6838\u5BF9\u8FDC\u7AEF\u6587\u4EF6\u7ED3\u6784\u3002" : "\u9879\u76EE\u5DF2\u521B\u5EFA\uFF0C\u4F46\u81EA\u52A8\u540C\u6B65\u672A\u542F\u52A8\u3002\u8BF7\u68C0\u67E5\u7F51\u7EDC\u548C\u76EE\u5F55\u6743\u9650\u540E\uFF0C\u5BF9\u5DF2\u521B\u5EFA\u7684\u9879\u76EE\u624B\u52A8\u7ED1\u5B9A\u3002";
        }
        const binding = await getHostBinding(fs);
        if (binding.projectUrl === project.url && binding.localDir === plan.root) await saveBinding(project, plan.root, void 0, fs.hostKey);
        update({ phase: "starting_sync", percent: 100, detail: null });
        return { app: await snapshot(fs), project, warning: [nameWarning, warning].filter(Boolean).join(" ") || null };
      });
    },
    "sync.forcePreview": async (input, fs, workspace) => {
      forcePreview = null;
      const binding = await getHostBinding(fs);
      if (!["push", "pull"].includes(input?.direction) || !binding.localDir || !binding.projectUrl || binding.projectUrl !== input.projectUrl || new URL(binding.projectUrl).origin !== site) {
        throw new SyncError("force_input", "\u8BF7\u5148\u9009\u4E2D\u5E76\u7ED1\u5B9A\u8981\u5F3A\u5236\u540C\u6B65\u7684\u9879\u76EE\u3002");
      }
      return runOperation("force_preview", "scanning", async ({ range }) => {
        const connection = await open3(await sessionPath());
        const remote = new Remote(connection.context, binding.projectUrl);
        try {
          await remote.connect({ allowEmpty: true, allDocuments: true });
          const plan = await planForceSync(fs, binding.localDir, remote, input.direction, range(10, 98, "scanning"));
          const token = randomUUID4();
          forcePreview = { token, host: fs.hostKey, workspace: workspace?.id, binding, site, direction: input.direction, fingerprint: plan.fingerprint };
          return { token, operations: plan.operations };
        } finally {
          await remote.close().finally(() => connection.close());
        }
      });
    },
    "sync.forceApply": async (input, fs, workspace) => {
      const preview = forcePreview;
      const binding = await getHostBinding(fs);
      if (!preview || input?.token !== preview.token || preview.host !== fs.hostKey || preview.workspace !== workspace?.id || preview.site !== site || JSON.stringify(preview.binding) !== JSON.stringify(binding)) {
        throw new SyncError("force_input", "\u9879\u76EE\u7ED1\u5B9A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      }
      forcePreview = null;
      return runOperation("force", "scanning", async ({ update, range }) => {
        const connection = await open3(await sessionPath());
        const remote = new Remote(connection.context, binding.projectUrl);
        let recovery;
        let applied = 0;
        try {
          await remote.connect({ allowEmpty: true, allDocuments: true });
          await stopHost(fs.hostKey);
          const plan = await planForceSync(fs, binding.localDir, remote, preview.direction, range(8, 35, "scanning"));
          if (plan.fingerprint !== preview.fingerprint) throw new SyncError("force_changed", "\u9884\u89C8\u540E\u6587\u4EF6\u53D1\u751F\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
          await setHostBinding(fs, { enabled: false });
          recovery = await applyForceSync(fs, binding.localDir, remote, preview.direction, plan, (completed, total, detail) => {
            applied = completed + 1;
            update({ phase: preview.direction === "pull" ? "pulling" : "uploading", completed, total, percent: 35 + Math.round(completed / total * 45), detail });
          });
          update({ phase: "verifying", percent: 80, completed: 0, total: 0, detail: null });
          await remote.refreshForceTree();
          const verified = await planForceSync(fs, binding.localDir, remote, preview.direction, range(80, 94, "verifying"));
          if (verified.operations.length) throw new SyncError("force_changed", "\u6267\u884C\u540E\u4E24\u7AEF\u4ECD\u6709\u5DEE\u5F02\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
          await savePrivate(bindingStateFile(binding.projectUrl, binding.localDir, fs.hostKey), { root: fs.resolve(binding.localDir), baseline: {} });
        } catch (error) {
          if (!applied && binding.enabled) await start(fs).catch(() => {
          });
          if (applied) throw new SyncError("force_failed", `\u5F3A\u5236\u540C\u6B65\u5728\u7B2C ${applied} \u9879\u4E2D\u65AD\u3002\u5148\u524D\u7684\u6539\u52A8\u53EF\u80FD\u5DF2\u751F\u6548\uFF0C\u81EA\u52A8\u540C\u6B65\u5DF2\u6682\u505C\u3002\u8BF7\u6838\u5BF9\u540E\u91CD\u65B0\u9884\u89C8\u3002`);
          throw error;
        } finally {
          await remote.close().finally(() => connection.close());
        }
        let resumed = !binding.enabled;
        if (binding.enabled) {
          try {
            update({ phase: "starting_sync", percent: 95, completed: 0, total: 0, detail: null });
            await start(fs, void 0, range(95, 99, "starting_sync"));
            await setHostBinding(fs, { enabled: true });
            resumed = true;
          } catch {
            await stopHost(fs.hostKey);
          }
        }
        return { app: await snapshot(fs), recovery, resumed };
      });
    },
    "sync.start": async (_input, fs) => runOperation("sync_start", "starting_sync", async ({ update, range }) => {
      await start(fs, void 0, range(10, 96, "starting_sync"));
      await setHostBinding(fs, { enabled: true });
      update({ phase: "starting_sync", percent: 100, detail: null });
      return snapshot(fs);
    }),
    "sync.stop": async (_input, fs) => {
      await setHostBinding(fs, { enabled: false });
      await stopHost(fs.hostKey);
      return snapshot(fs);
    },
    "sync.resolveDeletion": async (input, fs) => {
      const runner = runners.get(fs.hostKey);
      if (!runner?.engine || typeof input?.id !== "string" || !["keep", "remove"].includes(input.decision)) {
        throw new SyncError("delete_decision", "This deletion request is no longer current.");
      }
      let result;
      const binding = await getHostBinding(fs);
      try {
        result = await runner.engine.resolveDeletion(input.id, input.decision === "remove", input.files);
      } catch (error) {
        throw new SyncError("delete_decision", error.message);
      }
      if (result.root) {
        await setHostBinding(fs, { enabled: false });
        await stopHost(fs.hostKey);
        if (result.removed) {
          await forgetBinding(binding.projectUrl, binding.localDir, fs.hostKey).catch(() => {
          });
          await setHostBinding(fs, { projectUrl: "", localDir: "" });
          projects = projects.filter((project) => project.url !== binding.projectUrl);
        }
      }
      return { app: await snapshot(fs), ...result };
    },
    "project.files": async (_input, fs) => {
      const binding = await getHostBinding(fs);
      if (!binding.localDir || !fs.isAbsolute(binding.localDir)) return { root: "", entries: [], truncated: false };
      const root = fs.resolve(binding.localDir);
      const info = await fs.stat(root).catch(() => null);
      if (!info?.isDirectory) return { root, entries: [], truncated: false };
      return fs.listTree(root);
    },
    "project.openFile": async (input, fs, workspace) => {
      const binding = await getHostBinding(fs);
      if (!binding.localDir || !fs.isAbsolute(binding.localDir)) throw new SyncError("file_input", "\u5C1A\u672A\u7ED1\u5B9A\u76EE\u5F55\u3002");
      const rel = typeof input?.path === "string" ? input.path : "";
      const root = fs.resolve(binding.localDir);
      const fullPath = fs.resolveFile(root, rel);
      const info = await fs.lstat(fullPath).catch(() => null);
      if (!info?.isFile || info.isSymbolicLink) throw new SyncError("file_input", "\u6587\u4EF6\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u6253\u5F00\u3002");
      await openInOrcaEditor(orca, fullPath, root, workspace, fs.isRemote);
      return { opened: "host", path: rel, fullPath };
    },
    "project.saveFile": async (input, fs) => {
      const binding = await getHostBinding(fs);
      if (!binding.localDir || !fs.isAbsolute(binding.localDir)) throw new SyncError("file_input", "\u5C1A\u672A\u7ED1\u5B9A\u76EE\u5F55\u3002");
      const rel = typeof input?.path === "string" ? input.path : "";
      if (typeof input?.content !== "string") throw new SyncError("file_input", "\u6587\u4EF6\u5185\u5BB9\u65E0\u6548\u3002");
      const root = fs.resolve(binding.localDir);
      const fullPath = fs.resolveFile(root, rel);
      const info = await fs.lstat(fullPath).catch(() => null);
      if (!info?.isFile || info.isSymbolicLink) throw new SyncError("file_input", "\u6587\u4EF6\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u4FDD\u5B58\u3002");
      await fs.writeText(root, rel, input.content, { exclusive: false });
      return { saved: true, path: rel };
    },
    "project.deleteLocal": async (input, fs) => {
      const binding = await getHostBinding(fs);
      const project = projects.find((item) => item.url === binding.projectUrl);
      if (account.phase !== "authenticated" || !project || !binding.localDir || !fs.isAbsolute(binding.localDir)) {
        throw new SyncError("delete_input", "\u5C1A\u672A\u7ED1\u5B9A\u53EF\u5220\u9664\u7684\u9879\u76EE\u76EE\u5F55\u3002");
      }
      if (input?.projectUrl && input.projectUrl !== project.url || input?.localDir && input.localDir !== binding.localDir) {
        throw new SyncError("delete_input", "\u7ED1\u5B9A\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002");
      }
      const root = fs.resolve(binding.localDir);
      if (root === fs.dirname(root)) throw new SyncError("delete_input", "\u4E0D\u80FD\u5220\u9664\u78C1\u76D8\u6216\u7CFB\u7EDF\u6839\u76EE\u5F55\u3002");
      const info = await fs.lstat(root).catch(() => null);
      if (!info?.isDirectory || info.isSymbolicLink) throw new SyncError("delete_input", "\u7ED1\u5B9A\u76EE\u5F55\u4E0D\u5B58\u5728\u6216\u4E0D\u662F\u666E\u901A\u6587\u4EF6\u5939\u3002");
      const worktreeLink = await fs.lstat(fs.join(root, ".git")).catch(() => null);
      if (worktreeLink?.isFile) throw new SyncError("delete_input", "\u8BF7\u5148\u5728 Git \u6216 Orca \u4E2D\u79FB\u9664\u8BE5 worktree\uFF0C\u518D\u5220\u9664\u76EE\u5F55\u3002");
      await setHostBinding(fs, { enabled: false });
      await stopHost(fs.hostKey);
      const recoveryPath = await fs.quarantine(root);
      const id = randomUUID4();
      manualDeletion = { id, hostKey: fs.hostKey, projectUrl: project.url, projectName: project.name, localDir: root, recoveryPath };
      return {
        app: await snapshot(fs),
        recoveryPath,
        deletion: { id, manual: true, side: "local", relative: "", projectName: project.name, localDir: root, recoveryPath }
      };
    },
    "project.resolveManualDeletion": async (input, fs) => {
      const pending = manualDeletion;
      if (!pending || pending.id !== input?.id || !["keep", "remove"].includes(input?.decision)) {
        throw new SyncError("delete_decision", "\u6B64\u5220\u9664\u8BF7\u6C42\u5DF2\u5931\u6548\u3002");
      }
      manualDeletion = null;
      let removed = false;
      if (input.decision === "remove") {
        const current = await open3(await sessionPath(new URL(pending.projectUrl).origin));
        let remote;
        try {
          remote = new Remote(current.context, pending.projectUrl);
          await remote.trashProject();
          removed = true;
        } catch (error) {
          throw new SyncError("delete_decision", error.message || "\u8FDC\u7AEF\u670D\u52A1\u672A\u786E\u8BA4\u5220\u9664\u3002");
        } finally {
          await remote?.close();
          await current.close();
        }
        projects = projects.filter((item) => item.url !== pending.projectUrl);
      }
      await forgetBinding(pending.projectUrl, pending.localDir, pending.hostKey).catch(() => {
      });
      await setHostBinding(fs, { projectUrl: "", localDir: "", enabled: false });
      return { app: await snapshot(fs), removed, recoveryPath: pending.recoveryPath };
    },
    "sync.status": (_input, fs) => snapshot(fs),
    "host.list": async () => {
      throw Error("\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u8FDC\u7A0B\u4E3B\u673A\u8DEF\u7531\u914D\u7F6E\u3002");
    },
    "host.select": async () => {
      throw Error("\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u8FDC\u7A0B\u4E3B\u673A\u8DEF\u7531\u914D\u7F6E\u3002");
    },
    "host.configure": async () => {
      throw Error("\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u8FDC\u7A0B\u4E3B\u673A\u8DEF\u7531\u914D\u7F6E\u3002");
    },
    "host.test": async () => {
      throw Error("\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u8FDC\u7A0B\u4E3B\u673A\u8DEF\u7531\u914D\u7F6E\u3002");
    },
    "host.remove": async () => {
      throw Error("\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u8FDC\u7A0B\u4E3B\u673A\u8DEF\u7531\u914D\u7F6E\u3002");
    }
  };
  const hostManagementMethods = /* @__PURE__ */ new Set(["host.list", "host.select", "host.configure", "host.test", "host.remove"]);
  const workspaceMeta = (workspace) => ({
    id: workspace.id,
    name: workspace.name,
    path: workspace.path,
    host: workspace.host,
    hostId: workspace.hostId,
    remote: Boolean(workspace.target || workspace.hostId && workspace.hostId !== "local"),
    unconfigured: Boolean(workspace.unconfigured),
    target: workspace.target ? {
      sshHost: workspace.target.sshHost,
      sshPort: workspace.target.sshPort ?? null,
      label: workspace.target.label ?? ""
    } : null,
    routing: workspace.routing || { mode: "auto", selectedServer: "", servers: [] }
  });
  for (const [name, fn] of Object.entries(actions)) orca.panels.handle(name, async (request) => {
    let input = request;
    let workspace;
    let fs = localFs;
    if (workspaceRouter) {
      try {
        workspace = await workspaceRouter.resolve();
      } catch (error) {
        return { ok: false, error: error.message };
      }
      if (name !== "app.status" && !hostManagementMethods.has(name) && request?.workspaceId !== workspace.id) {
        return { ok: false, error: "\u5DE5\u4F5C\u533A\u5DF2\u5207\u6362\uFF0C\u8BF7\u7B49\u5F85\u9762\u677F\u52A0\u8F7D\u540E\u91CD\u8BD5\u3002" };
      }
      input = request?.input ?? void 0;
      if (hostManagementMethods.has(name)) {
        try {
          if (name === "host.list") return { ok: true, value: { ...await workspaceRouter.listConfig(), activeHostId: workspace.hostId } };
          if (name === "host.select") return { ok: true, value: await workspaceRouter.selectMode(input) };
          if (name === "host.configure") return { ok: true, value: await workspaceRouter.configureHost(workspace.hostId, input) };
          if (name === "host.test") return { ok: true, value: await workspaceRouter.testTarget(input) };
          if (name === "host.remove") {
            const hostId = input?.unbindWorkspace ? workspace.hostId : input?.hostId;
            return { ok: true, value: await workspaceRouter.removeHost(hostId, input?.serverId) };
          }
        } catch (error) {
          return { ok: false, error: error.message };
        }
      }
      if (workspace.unconfigured) {
        if (name === "app.status") {
          return {
            ok: true,
            value: {
              site,
              customSites: [...customSites],
              account: { phase: "unconfigured", message: "\u5F53\u524D\u8FDC\u7A0B\u4E3B\u673A\u5C1A\u672A\u914D\u7F6E SSH \u8FDE\u63A5\u3002" },
              projects: [],
              binding: { localDir: "", projectUrl: "" },
              sync: { running: false, files: {}, progress: null },
              operation: null,
              workspace: workspaceMeta(workspace)
            }
          };
        }
        return { ok: false, error: "\u5F53\u524D\u8FDC\u7A0B\u4E3B\u673A\u5C1A\u672A\u914D\u7F6E SSH \u8FDE\u63A5\u3002" };
      }
      fs = fsForWorkspace(workspace);
    }
    const run = async () => {
      try {
        const value = await fn(input, fs, workspace);
        if (workspace && name === "app.status") {
          return { ok: true, value: { ...value, workspace: workspaceMeta(workspace) } };
        }
        return { ok: true, value };
      } catch (error) {
        const safeMessages = ["\u8BF7\u586B\u5199\u76EE\u5F55\u7684\u7EDD\u5BF9\u8DEF\u5F84\u3002", "\u8BF7\u586B\u5199\u672C\u5730\u76EE\u5F55\u7684\u7EDD\u5BF9\u8DEF\u5F84\u3002", "\u8BF7\u5148\u767B\u5F55\u5E76\u9009\u62E9\u9879\u76EE\u3002", "\u8BF7\u5148\u767B\u5F55\u518D\u6D4F\u89C8\u76EE\u5F55\u3002", "\u65E0\u6CD5\u8BFB\u53D6\u6B64\u76EE\u5F55\uFF0C\u8BF7\u68C0\u67E5\u8BBF\u95EE\u6743\u9650\u6216\u9009\u62E9\u5176\u4ED6\u76EE\u5F55\u3002", "\u65E0\u6CD5\u8BFB\u53D6\u6B64\u8FDC\u7A0B\u76EE\u5F55\uFF0C\u8BF7\u68C0\u67E5\u8BBF\u95EE\u6743\u9650\u6216\u9009\u62E9\u5176\u4ED6\u76EE\u5F55\u3002", "\u8BF7\u8F93\u5165\u6709\u6548\u7684\u6587\u4EF6\u5939\u540D\u79F0\u3002", "\u540C\u540D\u6587\u4EF6\u6216\u6587\u4EF6\u5939\u5DF2\u5B58\u5728\u3002", "\u65E0\u6CD5\u65B0\u5EFA\u6587\u4EF6\u5939\uFF0C\u8BF7\u68C0\u67E5\u76EE\u5F55\u6743\u9650\u3002", "\u767B\u5F55\u7A97\u53E3\u5DF2\u5173\u95ED\u3002", "\u767B\u5F55\u7A97\u53E3\u5DF2\u5173\u95ED\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u3002", "\u8BA4\u8BC1\u72B6\u6001\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u5173\u95ED\u767B\u5F55\u7A97\u53E3\u540E\u91CD\u8BD5\u3002"];
        const explicitError = error instanceof SyncError && /^(upload_|rename_|delete_|history_|file_|pull_|site_)/.test(error.code);
        return { ok: false, error: safeMessages.includes(error.message) || explicitError ? error.message : "\u64CD\u4F5C\u672A\u5B8C\u6210\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u3001\u767B\u5F55\u72B6\u6001\u6216\u76EE\u5F55\u6743\u9650\u540E\u91CD\u8BD5\u3002" };
      }
    };
    return ["auth.input", "app.status"].includes(name) ? run() : serial(run);
  });
  const subscription = orca.settings.onDidChange(() => {
    if (internal) return;
    clearTimeout(settingsTimer);
    settingsTimer = setTimeout(() => {
      void serial(async () => {
        if ((await config()).enabled) await start(localFs);
        else await stopHost("local");
      }).catch(() => {
      });
    }, 200);
  });
  return {
    bootstrap: () => serial(async () => {
      customSites = await loadCustomSites().catch(() => []);
      const settings = await config();
      if (typeof settings.site === "string") {
        try {
          const savedSite = normalizeSiteOrigin(settings.site);
          if (isKnownSite(savedSite)) site = savedSite;
        } catch {
        }
      }
      await refresh(localFs);
      if (settings.enabled) await start(localFs).catch(() => {
      });
    }),
    dispose: async () => {
      clearTimeout(settingsTimer);
      subscription?.dispose();
      workspaceRouter?.close();
      await tail;
      await flow?.close();
      await stopAll();
    }
  };
}
function activate(orca) {
  const controller = createController(orca, { workspaceRouter: createWorkspaceRouter(orca) });
  dispose = controller.dispose;
  void controller.bootstrap().catch((error) => console.warn("\u521D\u59CB\u5316\u540C\u6B65\u670D\u52A1\u5931\u8D25\uFF1A", error.code || error.name));
}
async function deactivate() {
  await dispose?.().catch(() => {
  });
}
export {
  createController,
  deactivate,
  activate as default
};
/*! Bundled license information:

chokidar/esm/index.js:
  (*! chokidar - MIT License (c) 2012 Paul Miller (paulmillr.com) *)
*/
