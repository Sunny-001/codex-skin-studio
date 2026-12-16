import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  ACTIVE_THEME_DIR,
  MANAGER_STATE_PATH,
  OPEN_MANAGER_FLAG_PATH,
  SETTINGS_PATH,
  consumeOpenManagerRequest,
  clearNativeMode,
  ensureStateRoot,
  enterNativeMode,
  getPaths,
  isNativeMode,
  requestOpenManager,
  writeJsonAtomic,
} from "./common.mjs";
import {
  getBrowserIdentity,
  getPageTargets,
  runInjector,
} from "./injector-client.mjs";
import { verifyCodexEndpoint } from "./codex-control.mjs";
import {
  ensureThemeRoot,
  getActiveThemeName,
  getThemePreviewPath,
  importThemeArchive,
  listThemes,
  prepareActiveTheme,
} from "./theme-store.mjs";
import { MAX_ARCHIVE_BYTES } from "./zip.mjs";
import { ensurePersistence, removePersistence } from "./autostart.mjs";

const paths = getPaths();
const settings = paths.settings;
const PORT = settings.port;
const CDP_PORT = settings.cdpPort;
const HOST = "127.0.0.1";
const VERSION = JSON.parse(
  fs.readFileSync(path.join(paths.ui, "..", "..", "..", ".codex-plugin", "plugin.json"), "utf8")
).version;
const MANAGER_TOKEN = crypto.randomBytes(24).toString("hex");
const LAUNCHER_SOURCE = fs.readFileSync(paths.launcherSource, "utf8");
const LAUNCHER_HASH = crypto
  .createHash("sha256")
  .update(LAUNCHER_SOURCE)
  .digest("hex")
  .slice(0, 16);
const LAUNCHER_CODE = LAUNCHER_SOURCE
  .replaceAll("__LAUNCHER_VERSION__", LAUNCHER_HASH)
  .replaceAll("__MANAGER_URL__", `http://${HOST}:${PORT}/`);
const UI = fs.readFileSync(paths.ui, "utf8");
const GALLERY_ORIGIN = settings.galleryApi;
const GALLERY_CACHE_MS = 120000;
const galleryCache = new Map();
const launcherClients = new Map();
let busy = false;
let launcherRunning = false;
let shuttingDown = false;
let cdpOwnerVerifiedUntil = 0;

ensureStateRoot();
if (!fs.existsSync(SETTINGS_PATH)) {
  writeJsonAtomic(SETTINGS_PATH, {
    themeRoot: settings.themeRoot,
    port: settings.port,
    cdpPort: settings.cdpPort,
    galleryApi: settings.galleryApi,
  });
}
ensureThemeRoot(settings.themeRoot);

function json(response, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  response.end(body);
}

function sendError(response, status, message) {
  json(response, status, { ok: false, message: String(message || "请求失败。") });
}

function parseBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
      if (Buffer.byteLength(raw, "utf8") > 65536) {
        reject(new Error("请求内容过大。"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("请求 JSON 无效。"));
      }
    });
    request.on("error", reject);
  });
}

function sameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  return origin === `http://${HOST}:${PORT}`;
}

function hasManagerToken(request) {
  return request.headers["x-studio-token"] === MANAGER_TOKEN;
}

async function exclusive(work) {
  if (busy) {
    return { status: 409, payload: { ok: false, message: "另一个主题操作正在进行，请稍候。" } };
  }
  busy = true;
  try {
    return { status: 200, payload: await work() };
  } catch (error) {
    return { status: 500, payload: { ok: false, message: String(error?.message || error) } };
  } finally {
    busy = false;
  }
}

async function getVerifiedBrowserIdentity({ force = false } = {}) {
  const identity = await getBrowserIdentity(CDP_PORT);
  if (!identity) {
    cdpOwnerVerifiedUntil = 0;
    return null;
  }
  if (!force && Date.now() < cdpOwnerVerifiedUntil) return identity;
  if (!(await verifyCodexEndpoint(CDP_PORT))) {
    cdpOwnerVerifiedUntil = 0;
    return null;
  }
  cdpOwnerVerifiedUntil = Date.now() + 30000;
  return getBrowserIdentity(CDP_PORT);
}

async function isLive() {
  return Boolean(await getVerifiedBrowserIdentity());
}

async function getState() {
  const native = isNativeMode();
  return {
    ok: true,
    version: VERSION,
    active: native ? null : getActiveThemeName(),
    nativeMode: native,
    live: await isLive(),
    busy,
    themes: listThemes(settings.themeRoot),
    themeRoot: settings.themeRoot,
    managerUrl: `http://${HOST}:${PORT}/`,
  };
}

function findTheme(key) {
  if (typeof key !== "string" || path.basename(key) !== key || key.startsWith(".")) return null;
  return listThemes(settings.themeRoot).find((theme) => theme.key === key) || null;
}

async function getGalleryItem(id) {
  if (!/^ver_[a-z0-9]{8,64}$/i.test(id)) throw new Error("无效的主题 ID。");
  const response = await fetch(`${GALLERY_ORIGIN}/v1/themes/${encodeURIComponent(id)}`, {
    headers: { "user-agent": "Codex-Skin-Studio/1.0" },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`画廊元数据接口返回 ${response.status}。`);
  const payload = await response.json();
  if (!payload || payload.id !== id || typeof payload.name !== "string") {
    throw new Error("画廊返回了无效的主题元数据。");
  }
  return payload;
}

async function fetchGallery(limit, offset, query) {
  const cacheKey = `${limit}:${offset}:${query}`;
  const cached = galleryCache.get(cacheKey);
  if (cached && Date.now() - cached.at < GALLERY_CACHE_MS) return cached.data;
  const url = new URL(`${GALLERY_ORIGIN}/v1/themes`);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("offset", String(offset));
  if (query) url.searchParams.set("q", query);
  const response = await fetch(url, {
    headers: { "user-agent": "Codex-Skin-Studio/1.0" },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`画廊接口返回 ${response.status}。`);
  const payload = await response.json();
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const data = {
    total: Number.isSafeInteger(payload?.total) ? payload.total : items.length,
    items: items.map((item) => ({
      id: item.id,
      themeId: item.themeId || item.slug || "",
      slug: item.slug || item.themeId || "",
      name: item.name || "未命名主题",
      author: item.authorDisplayName || "",
      downloads: Number.isFinite(item.downloadCount) ? item.downloadCount : 0,
      bytes: Number.isFinite(item.packageBytes) ? item.packageBytes : 0,
      appearance: item.displayMeta?.appearance || "dark",
      accent: item.displayMeta?.colors?.accent || null,
      compatible: item.applyCompatible !== false,
      license: item.license || "",
      thumb: `/api/gallery-thumb/${encodeURIComponent(item.id)}`,
    })),
  };
  if (galleryCache.size > 96) galleryCache.clear();
  galleryCache.set(cacheKey, { at: Date.now(), data });
  return data;
}

async function proxyThumbnail(response, id) {
  if (!/^ver_[a-z0-9]{8,64}$/i.test(id)) return sendError(response, 400, "无效的主题 ID。");
  try {
    const upstream = await fetch(
      `${GALLERY_ORIGIN}/v1/themes/${encodeURIComponent(id)}/preview/thumbnail?variant=home`,
      { signal: AbortSignal.timeout(20000), headers: { "user-agent": "Codex-Skin-Studio/1.0" } }
    );
    if (!upstream.ok) return sendError(response, 404, "缩略图不存在。");
    const type = upstream.headers.get("content-type") || "image/jpeg";
    if (!/^image\/(?:jpeg|png|webp)$/i.test(type)) return sendError(response, 502, "缩略图类型无效。");
    const declared = Number(upstream.headers.get("content-length") || 0);
    if (declared > 8 * 1024 * 1024) return sendError(response, 413, "缩略图过大。");
    const buffer = Buffer.from(await upstream.arrayBuffer());
    if (buffer.length > 8 * 1024 * 1024) return sendError(response, 413, "缩略图过大。");
    response.writeHead(200, {
      "content-type": type,
      "content-length": buffer.length,
      "cache-control": "public, max-age=3600",
    });
    response.end(buffer);
  } catch {
    sendError(response, 502, "无法连接画廊缩略图服务。");
  }
}

function servePreview(response, key) {
  const filePath = getThemePreviewPath(settings.themeRoot, key);
  if (!filePath) return sendError(response, 404, "主题预览不存在。");
  try {
    const extension = path.extname(filePath).toLowerCase();
    const type = extension === ".png" ? "image/png" : extension === ".webp" ? "image/webp" : "image/jpeg";
    const buffer = fs.readFileSync(filePath);
    response.writeHead(200, {
      "content-type": type,
      "content-length": buffer.length,
      "cache-control": "private, max-age=120",
    });
    response.end(buffer);
  } catch {
    sendError(response, 404, "主题预览不存在。");
  }
}

async function applyPreparedTheme(theme) {
  clearNativeMode();
  await ensurePersistence({ startWatcher: false });
  await prepareActiveTheme(settings.themeRoot, theme.key);
  const identity = await getVerifiedBrowserIdentity({ force: true });
  if (!identity) {
    return {
      ok: false,
      needsRestart: true,
      theme,
      message: "主题已保存，但当前 Codex 不是托管会话，需要重启一次才能应用。",
    };
  }
  const injected = await runInjector("once", {
    cdpPort: CDP_PORT,
    browserId: identity.browserId,
    themeDir: ACTIVE_THEME_DIR,
    timeoutMs: 15000,
  });
  if (!injected.ok) {
    return {
      ok: false,
      needsRestart: true,
      theme,
      message: "当前皮肤会话未完成注入，需要重启 Codex 后重试。",
    };
  }
  await ensurePersistence({ startWatcher: true });
  return { ok: true, theme, message: `已切换到 ${theme.name}` };
}

async function applySavedTheme(key) {
  const theme = findTheme(key);
  if (!theme) throw new Error("主题不存在。");
  return applyPreparedTheme(theme);
}

async function downloadAndImportGalleryTheme(body) {
  const id = String(body.id || "");
  const metadata = await getGalleryItem(id);
  if (metadata.applyCompatible === false) throw new Error("该主题未声明兼容当前 Codex 渲染器。");
  if (!Number.isSafeInteger(metadata.packageBytes) || metadata.packageBytes > MAX_ARCHIVE_BYTES) {
    throw new Error("主题包超过 32 MB 安全限制。");
  }
  if (typeof metadata.packageSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(metadata.packageSha256)) {
    throw new Error("画廊没有提供有效的主题包 SHA-256。");
  }
  const response = await fetch(`${GALLERY_ORIGIN}/v1/themes/${encodeURIComponent(id)}/download`, {
    headers: { "user-agent": "Codex-Skin-Studio/1.0" },
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error(`主题下载失败（${response.status}）。`);
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_ARCHIVE_BYTES) throw new Error("主题包超过 32 MB 安全限制。");
  const archive = Buffer.from(await response.arrayBuffer());
  if (archive.length < 1 || archive.length > MAX_ARCHIVE_BYTES) {
    throw new Error("主题包为空或超过 32 MB 安全限制。");
  }
  const imported = await importThemeArchive({
    archive,
    expectedSha256: metadata.packageSha256,
    preferredKey: metadata.slug || metadata.themeId,
    themeRoot: settings.themeRoot,
  });
  const applied = await applySavedTheme(imported.key);
  if (applied.needsRestart) {
    return { ...applied, message: "主题已下载、校验并保存；需要重启一次 Codex 才能应用。" };
  }
  return { ...applied, theme: imported, message: `已导入并应用 ${imported.name}` };
}

function scheduleApplyAfterRestart() {
  const child = spawn(process.execPath, [paths.openScript, "--apply-after-restart", "3"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: process.env,
  });
  child.unref();
}

class CdpClient {
  constructor(url) {
    this.url = url;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async open() {
    const socket = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP connect timeout")), 4000);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("CDP connection failed"));
      }, { once: true });
    });
    this.socket = socket;
    socket.addEventListener("error", () => {});
    socket.addEventListener("message", (event) => {
      let message;
      try {
        const text = typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8");
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (!message.id || !this.pending.has(message.id)) return;
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message || "CDP error"));
      else pending.resolve(message.result);
    });
    socket.addEventListener("close", () => {
      if (this.socket === socket) this.socket = null;
      this.rejectPending(new Error("CDP disconnected"));
    });
  }

  rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  send(method, params = {}) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("CDP disconnected"));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("CDP request timeout"));
      }, 5000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    const socket = this.socket;
    this.socket = null;
    this.rejectPending(new Error("CDP connection closed"));
    try {
      socket?.close();
    } catch {}
  }
}

async function evaluateLauncherOnTargets(expression) {
  const targets = await getPageTargets(CDP_PORT);
  let changed = false;
  for (const target of targets) {
    let client = launcherClients.get(target.id);
    try {
      if (!client) {
        client = new CdpClient(target.webSocketDebuggerUrl);
        await client.open();
        launcherClients.set(target.id, client);
      }
      await client.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: false,
      });
      changed = true;
    } catch {
      client?.close();
      launcherClients.delete(target.id);
    }
  }
  return changed;
}

async function ensureLauncherInjected() {
  if (launcherRunning || shuttingDown) return;
  launcherRunning = true;
  try {
    if (isNativeMode()) return;
    if (!(await getVerifiedBrowserIdentity())) {
      for (const client of launcherClients.values()) client.close();
      launcherClients.clear();
      return;
    }
    const targets = await getPageTargets(CDP_PORT);
    const byId = new Map(targets.map((target) => [target.id, target]));
    for (const [id, client] of launcherClients) {
      const target = byId.get(id);
      if (!target || target.webSocketDebuggerUrl !== client.url) {
        client.close();
        launcherClients.delete(id);
      }
    }
    for (const target of targets) {
      let client = launcherClients.get(target.id);
      try {
        if (!client) {
          client = new CdpClient(target.webSocketDebuggerUrl);
          await client.open();
          launcherClients.set(target.id, client);
        }
        await client.send("Runtime.evaluate", {
          expression: LAUNCHER_CODE,
          returnByValue: true,
        });
      } catch {
        client?.close();
        launcherClients.delete(target.id);
      }
    }
    if (fs.existsSync(OPEN_MANAGER_FLAG_PATH)) {
      for (const target of targets) {
        const client = launcherClients.get(target.id);
        if (!client) continue;
        try {
          const button = await client.send("Runtime.evaluate", {
            expression: "Boolean(document.getElementById('codex-skin-studio-launcher'))",
            returnByValue: true,
          });
          if (button?.result?.value === true) {
            await client.send("Runtime.evaluate", {
              expression: "window.__codexSkinStudioManagerLauncher?.open?.()",
              returnByValue: true,
              awaitPromise: false,
            });
            consumeOpenManagerRequest();
            break;
          }
        } catch {}
      }
    }
  } finally {
    launcherRunning = false;
  }
}

async function restoreNative() {
  enterNativeMode();
  let persistenceError = null;
  try {
    await removePersistence();
  } catch (error) {
    persistenceError = String(error?.message || error);
    console.error(`Could not remove Codex Skin Studio startup entry: ${persistenceError}`);
  }
  const identity = await getVerifiedBrowserIdentity({ force: true });
  if (identity) {
    await runInjector("remove", {
      cdpPort: CDP_PORT,
      browserId: identity.browserId,
      themeDir: ACTIVE_THEME_DIR,
      timeoutMs: 15000,
    });
    await evaluateLauncherOnTargets("window.__codexSkinStudioManagerLauncher?.dispose?.()");
  }
  const message = persistenceError
    ? "已恢复 Codex 原生外观，但未能移除自动恢复启动项；可重新打开主题管理后再试一次。"
    : "已恢复 Codex 原生外观，并关闭重启后自动恢复；需要主题管理时再对 Codex 说“打开 Codex 主题管理”。";
  return {
    ok: true,
    message,
  };
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url || "/", `http://${HOST}:${PORT}`);
  try {
    if (request.method === "GET" && (requestUrl.pathname === "/" || requestUrl.pathname === "/index.html")) {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy":
          "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
      });
      response.end(UI);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/health") {
      json(response, 200, { ok: true, version: VERSION, port: PORT });
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/state") {
      json(response, 200, await getState());
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/gallery") {
      const limit = Math.min(Math.max(Number(requestUrl.searchParams.get("limit") || 24), 1), 60);
      const offset = Math.max(Number(requestUrl.searchParams.get("offset") || 0), 0);
      const query = String(requestUrl.searchParams.get("q") || "").trim().slice(0, 80);
      json(response, 200, {
        ok: true,
        ...(await fetchGallery(limit, offset, query)),
      });
      return;
    }
    if (request.method === "GET" && requestUrl.pathname.startsWith("/api/gallery-thumb/")) {
      await proxyThumbnail(response, decodeURIComponent(requestUrl.pathname.split("/").pop() || ""));
      return;
    }
    if (request.method === "GET" && requestUrl.pathname.startsWith("/api/preview/")) {
      servePreview(response, decodeURIComponent(requestUrl.pathname.split("/").pop() || ""));
      return;
    }
    if (request.method === "POST") {
      if (!sameOrigin(request) && !hasManagerToken(request)) {
        sendError(response, 403, "请求来源无效。");
        return;
      }
      const body = await parseBody(request);
      if (requestUrl.pathname === "/api/shutdown") {
        if (!hasManagerToken(request)) return sendError(response, 403, "缺少本地管理令牌。");
        json(response, 200, { ok: true, message: "正在停止本地主题服务。" });
        setTimeout(() => shutdown(), 30);
        return;
      }
      if (requestUrl.pathname === "/api/apply") {
        const outcome = await exclusive(() => applySavedTheme(body.key));
        json(response, outcome.status, outcome.payload);
        return;
      }
      if (requestUrl.pathname === "/api/gallery/apply") {
        const outcome = await exclusive(() => downloadAndImportGalleryTheme(body));
        json(response, outcome.status, outcome.payload);
        return;
      }
      if (requestUrl.pathname === "/api/enable") {
        const outcome = await exclusive(async () => {
          const theme = findTheme(body.key);
          if (!theme) throw new Error("主题不存在。");
          clearNativeMode();
          await ensurePersistence({ startWatcher: false });
          await prepareActiveTheme(settings.themeRoot, theme.key);
          requestOpenManager();
          scheduleApplyAfterRestart();
          return {
            ok: true,
            message: `Codex 将在约 3 秒后重启并应用 ${theme.name}。`,
          };
        });
        json(response, outcome.status, outcome.payload);
        return;
      }
      if (requestUrl.pathname === "/api/restore") {
        const outcome = await exclusive(restoreNative);
        json(response, outcome.status, outcome.payload);
        return;
      }
    }
    sendError(response, 404, "接口不存在。");
  } catch (error) {
    sendError(response, 500, error?.message || error);
  }
});

function cleanup() {
  shuttingDown = true;
  for (const client of launcherClients.values()) client.close();
  launcherClients.clear();
  const manager = readManagerState();
  if (manager?.pid === process.pid) {
    try {
      fs.rmSync(MANAGER_STATE_PATH, { force: true });
    } catch {}
  }
}

function readManagerState() {
  try {
    return JSON.parse(fs.readFileSync(MANAGER_STATE_PATH, "utf8"));
  } catch {
    return null;
  }
}

function shutdown() {
  if (shuttingDown) return;
  cleanup();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

server.on("error", (error) => {
  console.error(`Codex Skin Studio manager failed: ${error.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  writeJsonAtomic(MANAGER_STATE_PATH, {
    pid: process.pid,
    port: PORT,
    token: MANAGER_TOKEN,
    version: VERSION,
    startedAt: new Date().toISOString(),
  });
  console.log(`Codex Skin Studio manager: http://${HOST}:${PORT}`);
  ensureLauncherInjected();
  setInterval(ensureLauncherInjected, 1500).unref();
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", cleanup);
