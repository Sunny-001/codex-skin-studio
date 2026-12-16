import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACTIVE_THEME_DIR,
  MANAGER_STATE_PATH,
  RUNTIME_ROOT,
  STATE_ROOT,
  clearNativeMode,
  ensureStateRoot,
  getPaths,
  isNativeMode,
  readJson,
  readPluginVersion,
  requestOpenManager,
} from "./common.mjs";
import {
  getBrowserIdentity,
  getPageTargets,
  runInjector,
} from "./injector-client.mjs";
import {
  discoverCodex,
  getCodexProcessStatus,
  restartManagedCodex,
  verifyCodexEndpoint,
} from "./codex-control.mjs";
import { ensurePersistence } from "./autostart.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(RUNTIME_ROOT, "scripts", "server.mjs");
const LOG_PATH = path.join(STATE_ROOT, "worker.log");

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function log(message) {
  try {
    ensureStateRoot();
    fs.appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${message}\n`, "utf8");
  } catch {}
}

async function health(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function ensureServer() {
  const settings = getPaths().settings;
  const version = readPluginVersion();
  const current = await health(settings.port);
  if (current?.ok) {
    if (current.version === version) return { port: settings.port, reused: true };
    const manager = readJson(MANAGER_STATE_PATH, null);
    if (manager?.token) {
      try {
        await fetch(`http://127.0.0.1:${settings.port}/api/shutdown`, {
          method: "POST",
          headers: { "x-studio-token": manager.token, "content-type": "application/json" },
          body: "{}",
          signal: AbortSignal.timeout(3000),
        });
      } catch {}
      for (let attempt = 0; attempt < 30; attempt += 1) {
        if (!(await health(settings.port))) break;
        await sleep(150);
      }
    }
    if (await health(settings.port)) {
      throw new Error("检测到不同版本的 Codex Skin Studio 服务仍占用管理端口，请重新加载插件后重试。");
    }
  }

  ensureStateRoot();
  const logFd = fs.openSync(path.join(STATE_ROOT, "manager.log"), "a");
  const child = spawn(process.execPath, [SERVER], {
    cwd: path.dirname(SERVER),
    detached: true,
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  fs.closeSync(logFd);

  for (let attempt = 0; attempt < 60; attempt += 1) {
    const status = await health(settings.port);
    if (status?.ok) return { port: settings.port, reused: false };
    await sleep(200);
  }
  throw new Error("本地主题管理服务未能在预期时间内启动。请查看 manager.log。");
}

async function stopServer() {
  const settings = getPaths().settings;
  const manager = readJson(MANAGER_STATE_PATH, null);
  if (!manager?.token) return { ok: true, stopped: false };
  const response = await fetch(`http://127.0.0.1:${settings.port}/api/shutdown`, {
    method: "POST",
    headers: { "x-studio-token": manager.token, "content-type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(4000),
  }).catch(() => null);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (!(await health(settings.port))) return { ok: true, stopped: true };
    await sleep(150);
  }
  return { ok: Boolean(response?.ok), stopped: true };
}

async function waitForManagedRenderer(cdpPort, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let ownerVerified = false;
  while (Date.now() < deadline) {
    const identity = await getBrowserIdentity(cdpPort, 1200);
    if (identity) {
      if (!ownerVerified) ownerVerified = await verifyCodexEndpoint(cdpPort);
      if (!ownerVerified) {
        await sleep(500);
        continue;
      }
      const targets = await getPageTargets(cdpPort, 1200);
      if (targets.length > 0) return { identity, targets };
    }
    await sleep(500);
  }
  return null;
}

async function launchManagedCodex() {
  const settings = getPaths().settings;
  const profileDir = path.join(STATE_ROOT, "cdp-profile");
  return restartManagedCodex(settings.cdpPort, profileDir);
}

async function applyActiveThemeIfPresent() {
  if (isNativeMode() || !fs.existsSync(path.join(ACTIVE_THEME_DIR, "theme.json"))) return null;
  const settings = getPaths().settings;
  const ready = await waitForManagedRenderer(settings.cdpPort, 30000);
  if (!ready) return { ok: false, output: "托管 Codex 未在预期时间内暴露页面目标。" };
  const result = await runInjector("once", {
    cdpPort: settings.cdpPort,
    browserId: ready.identity.browserId,
    themeDir: ACTIVE_THEME_DIR,
    timeoutMs: 20000,
  });
  return result;
}

async function recoverManagedCodex() {
  if (isNativeMode()) return { ok: true, action: "native" };
  await discoverCodex();
  const settings = getPaths().settings;
  const verified = await verifyCodexEndpoint(settings.cdpPort);
  if (verified) {
    await ensureServer();
    await ensurePersistence({ startWatcher: false });
    const injected = await applyActiveThemeIfPresent();
    if (injected && !injected.ok) log(`Theme restore failed: ${injected.output}`);
    return { ok: true, action: "manager-ready" };
  }

  const status = await getCodexProcessStatus();
  if (!status.running) return { ok: true, action: "no-codex" };
  if (isNativeMode()) return { ok: true, action: "native" };

  await ensureServer();
  await ensurePersistence({ startWatcher: false });
  log("Normal Codex launch detected; restoring the managed session.");
  await launchManagedCodex();
  if (!isNativeMode()) {
    const injected = await applyActiveThemeIfPresent();
    if (injected && !injected.ok) log(`Theme restore failed: ${injected.output}`);
  }
  log("Managed session restored after a normal Codex launch.");
  return { ok: true, action: "restored" };
}

async function delayedLaunch(delaySeconds) {
  await sleep(Math.max(0, delaySeconds) * 1000);
  try {
    log("Starting a managed Codex restart.");
    await launchManagedCodex();
    const injected = await applyActiveThemeIfPresent();
    if (injected && !injected.ok) log(`Initial theme injection failed: ${injected.output}`);
    await ensurePersistence({ startWatcher: true });
    requestOpenManager();
    log("Managed Codex restart completed.");
    return { ok: true };
  } catch (error) {
    log(`Managed restart failed: ${error.message}`);
    return { ok: false, error: error.message };
  }
}

async function delayedApply(delaySeconds) {
  await sleep(Math.max(0, delaySeconds) * 1000);
  try {
    clearNativeMode();
    requestOpenManager();
    log("Restarting Codex to apply the selected theme.");
    await launchManagedCodex();
    const injected = await applyActiveThemeIfPresent();
    if (injected && !injected.ok) throw new Error(injected.output || "主题注入失败。");
    await ensurePersistence({ startWatcher: true });
    log("Theme applied after managed restart.");
    return { ok: true };
  } catch (error) {
    log(`Theme apply after restart failed: ${error.message}`);
    return { ok: false, error: error.message };
  }
}

async function scheduleWorker(flag, delaySeconds) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), flag, String(delaySeconds)], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: process.env,
  });
  child.unref();
}

function parseCommand(argv) {
  const args = [...argv];
  const flag = args[0] || "open";
  const delay = Number(args[1] ?? 3);
  return { flag, delay: Number.isFinite(delay) ? delay : 3 };
}

async function main() {
  const { flag, delay } = parseCommand(process.argv.slice(2));
  if (flag === "--delayed-launch") {
    process.exitCode = (await delayedLaunch(delay)).ok ? 0 : 1;
    return;
  }
  if (flag === "--apply-after-restart") {
    process.exitCode = (await delayedApply(delay)).ok ? 0 : 1;
    return;
  }
  if (flag === "recover") {
    const result = await recoverManagedCodex();
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (flag === "status") {
    const settings = getPaths().settings;
    const state = await fetch(`http://127.0.0.1:${settings.port}/api/state`, {
      signal: AbortSignal.timeout(2000),
    }).then((response) => response.json()).catch(() => null);
    console.log(JSON.stringify({ ok: true, managerRunning: Boolean(state), state }, null, 2));
    return;
  }
  if (flag === "stop") {
    console.log(JSON.stringify(await stopServer(), null, 2));
    return;
  }

  await discoverCodex();
  clearNativeMode();
  await ensurePersistence({ startWatcher: false });
  const server = await ensureServer();
  const paths = getPaths();
  const verified = await verifyCodexEndpoint(paths.settings.cdpPort);
  const identity = verified ? await getBrowserIdentity(paths.settings.cdpPort) : null;
  if (identity) {
    await ensurePersistence({ startWatcher: true });
    requestOpenManager();
    console.log(JSON.stringify({
      ok: true,
      action: "open-manager",
      live: true,
      managerUrl: `http://127.0.0.1:${server.port}/`,
      message: "主题管理即将在当前 Codex 中打开。",
    }, null, 2));
    return;
  }

  requestOpenManager();
  await scheduleWorker("--delayed-launch", "6");
  console.log(JSON.stringify({
    ok: true,
    action: "restart-scheduled",
    live: false,
    managerUrl: `http://127.0.0.1:${server.port}/`,
    message: "Codex 将在约 6 秒后以托管模式重启，并自动打开主题管理。当前对话会保留。",
  }, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
  process.exitCode = 1;
});
