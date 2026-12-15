import { spawn } from "node:child_process";
import path from "node:path";
import { RUNTIME_ROOT } from "./common.mjs";

const INJECTOR = path.join(RUNTIME_ROOT, "scripts", "injector.mjs");

function validatedLoopbackUrl(value, port, expectedPath) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("CDP endpoint returned an invalid WebSocket URL.");
  }
  if (url.protocol !== "ws:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      Number(url.port) !== port || url.pathname !== expectedPath || url.search || url.hash) {
    throw new Error("CDP WebSocket URL is outside the verified loopback endpoint.");
  }
  return url.toString();
}

export async function getBrowserIdentity(cdpPort, timeoutMs = 1800) {
  try {
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const match = /^\/devtools\/browser\/([A-Za-z0-9._-]{1,200})$/.exec(
      new URL(payload?.webSocketDebuggerUrl ?? "").pathname
    );
    if (!match || typeof payload?.Browser !== "string") return null;
    const webSocketDebuggerUrl = validatedLoopbackUrl(
      payload.webSocketDebuggerUrl,
      cdpPort,
      `/devtools/browser/${match[1]}`
    );
    return {
      browserId: match[1],
      browser: payload.Browser,
      webSocketDebuggerUrl,
    };
  } catch {
    return null;
  }
}

export async function getPageTargets(cdpPort, timeoutMs = 1800) {
  try {
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return [];
    const targets = await response.json();
    if (!Array.isArray(targets)) return [];
    return targets.filter((target) => {
      if (!target || target.type !== "page" || !/^app:\/\//.test(String(target.url ?? ""))) return false;
      try {
        validatedLoopbackUrl(
          target.webSocketDebuggerUrl,
          cdpPort,
          `/devtools/page/${target.id}`
        );
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

export function runInjector(mode, { cdpPort, browserId, themeDir, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    const args = [
      INJECTOR,
      `--${mode}`,
      "--port",
      String(cdpPort),
      "--browser-id",
      browserId,
      "--theme-dir",
      themeDir,
      "--timeout-ms",
      String(timeoutMs),
    ];
    const child = spawn(process.execPath, args, {
      windowsHide: true,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => child.kill(), Math.max(15000, timeoutMs + 12000));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      let parsed = null;
      try {
        parsed = JSON.parse(stdout.trim());
      } catch {}
      const installed = mode === "remove"
        ? Boolean(parsed?.targets?.length && parsed.targets.every((target) => target.result === true))
        : Boolean(
            parsed?.targets?.some((target) =>
              target?.result?.installed && target?.result?.stylePresent && target?.result?.pass
            )
          );
      resolve({
        ok: code === 0 && (mode === "verify" ? Boolean(parsed?.targets?.some((target) => target.result?.pass)) : installed),
        code,
        installed,
        output: `${stdout}${stderr}`.trim(),
        parsed,
      });
    });
  });
}
