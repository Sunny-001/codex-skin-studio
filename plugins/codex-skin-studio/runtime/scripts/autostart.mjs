import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  PLUGIN_ROOT,
  RUNTIME_ROOT,
  STATE_ROOT,
  ensureStateRoot,
} from "./common.mjs";

const POWERSHELL = path.join(
  process.env.SystemRoot || "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe"
);
const AUTOSTART_SOURCE = path.join(RUNTIME_ROOT, "scripts", "autostart.ps1");
const WATCHER_SOURCE = path.join(RUNTIME_ROOT, "scripts", "watcher.mjs");
const STABLE_AUTOSTART = path.join(STATE_ROOT, "autostart.ps1");
const STABLE_WATCHER = path.join(STATE_ROOT, "watcher.mjs");
const PLUGIN_POINTER = path.join(STATE_ROOT, "plugin-root.txt");

export function buildStartupCommand(scriptPath = STABLE_AUTOSTART) {
  return `"${POWERSHELL}" -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File "${scriptPath}"`;
}

function copyAtomic(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`;
  fs.copyFileSync(source, temporary);
  try {
    fs.renameSync(temporary, destination);
  } catch {
    fs.copyFileSync(source, destination);
    fs.rmSync(temporary, { force: true });
  }
}

function runAutostart(action) {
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
        STABLE_AUTOSTART,
        action,
      ],
      { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        let parsed = null;
        try {
          parsed = JSON.parse(String(stdout || "").trim());
        } catch {}
        resolve({
          ok: !error && Boolean(parsed?.ok),
          parsed,
          output: `${stdout || ""}${stderr || ""}`.trim(),
        });
      }
    );
  });
}

export async function ensurePersistence({ startWatcher = true } = {}) {
  if (process.platform !== "win32") {
    return { ok: false, supported: false };
  }
  ensureStateRoot();
  fs.writeFileSync(PLUGIN_POINTER, `${PLUGIN_ROOT}\n`, "utf8");
  copyAtomic(WATCHER_SOURCE, STABLE_WATCHER);
  copyAtomic(AUTOSTART_SOURCE, STABLE_AUTOSTART);

  const install = await runAutostart("install");
  if (!install.ok) {
    throw new Error(install.parsed?.error || install.output || "无法注册 Codex Skin Studio 自动恢复项。");
  }
  if (!startWatcher) {
    return { ok: true, registered: true, watcherStarted: false };
  }
  const started = await runAutostart("start");
  if (!started.ok) {
    throw new Error(started.parsed?.error || started.output || "无法启动 Codex Skin Studio 后台恢复。");
  }
  return {
    ok: true,
    registered: true,
    watcherStarted: Boolean(started.parsed?.started),
    watcherPid: started.parsed?.pid ?? null,
  };
}

export async function removePersistence() {
  if (process.platform !== "win32" || !fs.existsSync(STABLE_AUTOSTART)) {
    return { ok: true, removed: true };
  }
  const result = await runAutostart("remove");
  if (!result.ok) {
    throw new Error(result.parsed?.error || result.output || "无法移除 Codex Skin Studio 自动恢复项。");
  }
  return { ok: true, removed: true };
}
