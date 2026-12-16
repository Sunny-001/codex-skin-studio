import { execFile } from "node:child_process";
import path from "node:path";
import { getPaths, STATE_ROOT } from "./common.mjs";

const POWERSHELL = path.join(
  process.env.SystemRoot || "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe"
);

export function runCodexControl(args, timeoutMs = 120000) {
  const controlScript = getPaths().codexControl;
  const environment = {
    ...process.env,
    CODEX_SKIN_STUDIO_STATE: process.env.CODEX_SKIN_STUDIO_STATE || STATE_ROOT,
  };
  return new Promise((resolve) => {
    execFile(
      POWERSHELL,
      ["-NoProfile", "-ExecutionPolicy", "RemoteSigned", "-File", controlScript, ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: environment },
      (error, stdout, stderr) => {
        const output = `${stdout || ""}${stderr || ""}`.trim();
        let parsed = null;
        try {
          parsed = JSON.parse(stdout.trim());
        } catch {}
        resolve({ ok: !error, code: error?.code ?? 0, output, parsed });
      }
    );
  });
}

export async function discoverCodex() {
  const result = await runCodexControl(["discover"], 30000);
  if (!result.ok || !result.parsed?.ok) {
    throw new Error(result.parsed?.error || result.output || "无法定位官方 Codex 安装。");
  }
  return result.parsed;
}

export async function getCodexProcessStatus() {
  const result = await runCodexControl(["status"], 30000);
  if (!result.ok || !result.parsed?.ok) {
    throw new Error(result.parsed?.error || result.output || "无法检查 Codex 进程状态。");
  }
  return {
    running: Boolean(result.parsed.running),
    processCount: Number(result.parsed.processCount || 0),
    pids: Array.isArray(result.parsed.pids) ? result.parsed.pids : [],
  };
}

export async function verifyCodexEndpoint(cdpPort) {
  const result = await runCodexControl(["verify", "-Port", String(cdpPort)], 15000);
  return Boolean(result.ok && result.parsed?.verified);
}

export async function restartManagedCodex(cdpPort, profileDir) {
  const result = await runCodexControl(
    ["restart", "-Port", String(cdpPort), "-ProfileDir", profileDir],
    90000
  );
  if (!result.ok || !result.parsed?.ok) {
    throw new Error(result.parsed?.error || result.output || "托管 Codex 启动失败。");
  }
  return result.parsed;
}
