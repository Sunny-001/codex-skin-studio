import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const STATE_ROOT = path.resolve(process.env.CODEX_SKIN_STUDIO_STATE || path.dirname(SELF));
const LOCK_PATH = path.join(STATE_ROOT, "watcher.lock.json");
const PLUGIN_POINTER = path.join(STATE_ROOT, "plugin-root.txt");
const NATIVE_FLAG = path.join(STATE_ROOT, "native-mode");
const SETTINGS_PATH = path.join(STATE_ROOT, "settings.json");
const LOG_PATH = path.join(STATE_ROOT, "watcher.log");
const POWERSHELL = path.join(
  process.env.SystemRoot || "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe"
);
const TASKLIST = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tasklist.exe");
const POLL_MS = 1500;
const START_GRACE_MS = 2200;
const SHUTDOWN_GRACE_MS = 8000;
const LOCK_STALE_MS = 15000;

let stopping = false;
let ownedLock = false;

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function log(message) {
  try {
    fs.mkdirSync(STATE_ROOT, { recursive: true });
    fs.appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${message}\n`, "utf8");
  } catch {}
}

function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function readSettings() {
  const stored = readJson(SETTINGS_PATH, {});
  const parsePort = (value, fallback) => {
    const port = Number(value ?? fallback);
    return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : fallback;
  };
  return {
    cdpPort: parsePort(stored?.cdpPort, 9335),
  };
}

function processAlive(processId) {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function acquireLock() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const descriptor = fs.openSync(LOCK_PATH, "wx");
      fs.writeFileSync(
        descriptor,
        JSON.stringify({
          pid: process.pid,
          startedAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
        })
      );
      fs.closeSync(descriptor);
      ownedLock = true;
      return true;
    } catch (error) {
      if (error?.code !== "EEXIST") return false;
      const lock = readJson(LOCK_PATH, null);
      const heartbeat = Date.parse(lock?.heartbeatAt || "");
      if (lock?.pid && processAlive(lock.pid) && Date.now() - heartbeat < LOCK_STALE_MS) {
        return false;
      }
      try {
        fs.rmSync(LOCK_PATH, { force: true });
      } catch {
        return false;
      }
    }
  }
  return false;
}

function heartbeatLock() {
  if (!ownedLock) return;
  try {
    const temporary = `${LOCK_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(
      temporary,
      JSON.stringify({
        pid: process.pid,
        startedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
      })
    );
    fs.renameSync(temporary, LOCK_PATH);
  } catch {}
}

function releaseLock() {
  if (!ownedLock) return;
  ownedLock = false;
  try {
    const lock = readJson(LOCK_PATH, null);
    if (lock?.pid === process.pid) fs.rmSync(LOCK_PATH, { force: true });
  } catch {}
}

function validPluginRoot(root) {
  return Boolean(
    root &&
      fs.existsSync(path.join(root, "runtime", "scripts", "open.mjs")) &&
      fs.existsSync(path.join(root, "skills", "codex-skin-studio", "scripts", "launch.ps1"))
  );
}

function findInstalledPluginRoot() {
  try {
    const pointer = fs.readFileSync(PLUGIN_POINTER, "utf8").trim();
    if (validPluginRoot(pointer)) return pointer;
  } catch {}

  const codexHome = process.env.CODEX_HOME || path.join(process.env.USERPROFILE || "", ".codex");
  const cacheRoot = path.join(codexHome, "plugins", "cache", "codex-skin-studio");
  const candidates = [];
  const pending = [{ directory: cacheRoot, depth: 0 }];
  while (pending.length > 0 && candidates.length < 24) {
    const current = pending.pop();
    if (current.depth > 7) continue;
    let entries;
    try {
      entries = fs.readdirSync(current.directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const child = path.join(current.directory, entry.name);
      if (validPluginRoot(child)) {
        let modifiedAt = 0;
        try {
          modifiedAt = fs.statSync(path.join(child, "runtime", "scripts", "open.mjs")).mtimeMs;
        } catch {}
        candidates.push({ root: child, modifiedAt });
      }
      if (entry.name !== "node_modules" && entry.name !== ".git") {
        pending.push({ directory: child, depth: current.depth + 1 });
      }
    }
  }
  candidates.sort((left, right) => right.modifiedAt - left.modifiedAt);
  const latest = candidates[0]?.root || "";
  if (latest) {
    try {
      fs.writeFileSync(PLUGIN_POINTER, `${latest}\n`, "utf8");
    } catch {}
  }
  return latest;
}

function runRecover(reason) {
  const pluginRoot = findInstalledPluginRoot();
  if (!pluginRoot) return Promise.resolve({ ok: false, skipped: true });
  const launcher = path.join(
    pluginRoot,
    "skills",
    "codex-skin-studio",
    "scripts",
    "launch.ps1"
  );
  log(`Recovering managed Codex: ${reason}`);
  return new Promise((resolve) => {
    execFile(
      POWERSHELL,
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "RemoteSigned",
        "-WindowStyle",
        "Hidden",
        "-File",
        launcher,
        "recover",
      ],
      { windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          log(`Recovery command failed: ${`${stderr || stdout || error.message}`.trim()}`);
          resolve({ ok: false });
          return;
        }
        log(`Recovery command completed: ${String(stdout || "").trim().slice(0, 500)}`);
        resolve({ ok: true });
      }
    );
  });
}

async function fetchJson(url, timeoutMs = 1500) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function getBrowserIdentity(cdpPort) {
  const payload = await fetchJson(`http://127.0.0.1:${cdpPort}/json/version`, 1200);
  try {
    const url = new URL(payload?.webSocketDebuggerUrl ?? "");
    const match = /^\/devtools\/browser\/([A-Za-z0-9._-]{1,200})$/.exec(url.pathname);
    if (url.protocol !== "ws:" || Number(url.port) !== cdpPort || !match) return null;
    return { browserId: match[1] };
  } catch {
    return null;
  }
}

function listCodexProcessIds() {
  return new Promise((resolve) => {
    execFile(
      TASKLIST,
      ["/FI", "IMAGENAME eq ChatGPT.exe", "/FO", "CSV", "/NH"],
      { windowsHide: true, timeout: 3000 },
      (error, stdout) => {
        if (error) {
          resolve([]);
          return;
        }
        const processIds = [];
        for (const line of String(stdout).split(/\r?\n/)) {
          const match = /^"ChatGPT\.exe","(\d+)"/i.exec(line.trim());
          if (match) processIds.push(Number(match[1]));
        }
        processIds.sort((left, right) => left - right);
        resolve(processIds);
      }
    );
  });
}

async function watchLoop(selfHash) {
  let lastBrowserId = null;
  let shutdownGraceUntil = 0;
  let pendingProcessSet = "";
  let pendingSince = 0;
  let attemptedProcessSet = "";
  let lastSelfCheck = Date.now();

  while (!stopping) {
    if (fs.existsSync(NATIVE_FLAG)) {
      log("Native appearance mode is active; watcher stopping.");
      return;
    }

    const { cdpPort } = readSettings();
    const identity = await getBrowserIdentity(cdpPort);
    if (identity) {
      pendingProcessSet = "";
      pendingSince = 0;
      attemptedProcessSet = "";
      shutdownGraceUntil = 0;
      if (identity.browserId !== lastBrowserId) {
        lastBrowserId = identity.browserId;
        await runRecover("managed session detected");
      }
    } else {
      if (lastBrowserId) {
        lastBrowserId = null;
        shutdownGraceUntil = Date.now() + SHUTDOWN_GRACE_MS;
        pendingProcessSet = "";
        pendingSince = 0;
        attemptedProcessSet = "";
      }
      if (Date.now() >= shutdownGraceUntil) {
        const processSet = (await listCodexProcessIds()).join(",");
        if (!processSet) {
          pendingProcessSet = "";
          pendingSince = 0;
          attemptedProcessSet = "";
        } else if (processSet !== attemptedProcessSet) {
          if (processSet !== pendingProcessSet) {
            pendingProcessSet = processSet;
            pendingSince = Date.now();
          } else if (Date.now() - pendingSince >= START_GRACE_MS) {
            attemptedProcessSet = processSet;
            await runRecover("normal Codex launch detected");
          }
        }
      }
    }

    heartbeatLock();
    await sleep(POLL_MS);

    if (Date.now() - lastSelfCheck >= 30000) {
      lastSelfCheck = Date.now();
      let currentHash = null;
      try {
        currentHash = crypto.createHash("sha256").update(fs.readFileSync(SELF)).digest("hex");
      } catch {}
      if (currentHash && currentHash !== selfHash) {
        stopping = true;
        releaseLock();
        const replacement = spawn(process.execPath, [SELF], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          env: process.env,
        });
        replacement.on("error", (error) => {
          log(`Could not start updated watcher: ${error?.message || error}`);
        });
        replacement.unref();
        return;
      }
    }
  }
}

async function main() {
  fs.mkdirSync(STATE_ROOT, { recursive: true });
  if (!acquireLock()) return;
  const selfHash = crypto.createHash("sha256").update(fs.readFileSync(SELF)).digest("hex");
  const stop = () => {
    stopping = true;
  };
  const heartbeatTimer = setInterval(heartbeatLock, 3000);
  heartbeatTimer.unref();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    await watchLoop(selfHash);
  } catch (error) {
    log(`Watcher stopped with an error: ${error?.message || error}`);
  } finally {
    clearInterval(heartbeatTimer);
    releaseLock();
  }
}

main();
