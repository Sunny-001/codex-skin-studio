import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");
const RUNTIME = path.join(PLUGIN_ROOT, "runtime");
const ASSETS = path.join(RUNTIME, "assets");
const STATE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "codex-skin-studio-state-"));
const THEME_ROOT = path.join(STATE_ROOT, "themes");

process.env.CODEX_SKIN_STUDIO_STATE = STATE_ROOT;
process.env.CODEX_SKIN_STUDIO_THEME_ROOT = THEME_ROOT;
process.env.CODEX_SKIN_STUDIO_PORT = "19470";
process.env.CODEX_SKIN_STUDIO_CDP_PORT = "19335";

const { readZipEntries } = await import("../runtime/scripts/zip.mjs");
const store = await import("../runtime/scripts/theme-store.mjs");
const { ACTIVE_THEME_DIR } = await import("../runtime/scripts/common.mjs");
const { buildStartupCommand } = await import("../runtime/scripts/autostart.mjs");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function createZip(files, externalOverrides = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    const compressed = zlib.deflateRawSync(data);
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(externalOverrides[file.name] || 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, end]);
}

function hash(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function makeThemeFiles(overrides = {}) {
  const starter = path.join(ASSETS, "starter-theme");
  const theme = JSON.parse(fs.readFileSync(path.join(starter, "theme.json"), "utf8"));
  theme.id = overrides.id || "test-community-theme";
  theme.name = overrides.name || "Test Community Theme";
  const json = Buffer.from(`${JSON.stringify(theme, null, 2)}\n`);
  const css = Buffer.from(
    overrides.css ||
      '[data-ds-part="main"] { background-color: var(--ds-theme-color-background); }\n'
  );
  const image = fs.readFileSync(path.join(starter, "background.png"));
  const files = [
    Buffer.from(overrides.json || json),
    css,
    image,
  ];
  const names = ["theme.json", "theme.css", "background.png"];
  const manifest = {
    packageVersion: 1,
    themeId: theme.id,
    version: "1.0.0",
    skinApiVersion: 1,
    minClientVersion: "1.5.0",
    platforms: ["windows"],
    files: names.map((name, index) => ({
      path: name,
      bytes: files[index].length,
      sha256: hash(files[index]),
    })),
  };
  return [
    { name: "theme.json", data: files[0] },
    { name: "theme.css", data: files[1] },
    { name: "background.png", data: files[2] },
    { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2)) },
    ...ordinaryExtraFiles(overrides),
  ];
}

function ordinaryExtraFiles(overrides) {
  return overrides.extra || [];
}

let passed = 0;

async function test(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    console.error(error.stack || error);
    process.exitCode = 1;
  }
}

try {
  await test("valid ZIP entries are read", () => {
    const zip = createZip([{ name: "a.txt", data: "hello" }]);
    const entries = readZipEntries(zip);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].path, "a.txt");
    assert.equal(entries[0].data.toString(), "hello");
  });

  await test("ZIP path traversal is rejected", () => {
    const zip = createZip([{ name: "../escape.txt", data: "no" }]);
    assert.throws(() => readZipEntries(zip), /path traversal/i);
  });

  await test("ZIP symbolic links are rejected", () => {
    const zip = createZip(
      [{ name: "link", data: "target" }],
      { link: 0xa1ff0000 }
    );
    assert.throws(() => readZipEntries(zip), /symbolic links/i);
  });

  await test("starter theme is seeded and validated", async () => {
    store.ensureThemeRoot(THEME_ROOT);
    const themes = store.listThemes(THEME_ROOT);
    assert.ok(themes.some((theme) => theme.key === "studio-midnight"));
    const active = await store.prepareActiveTheme(THEME_ROOT, "studio-midnight");
    assert.equal(active.id, "studio-midnight");
    assert.ok(fs.existsSync(path.join(ACTIVE_THEME_DIR, "theme.json")));
  });

  await test("valid theme archive imports and replaces atomically", async () => {
    const archive = createZip(makeThemeFiles());
    const first = await store.importThemeArchive({
      archive,
      preferredKey: "test-community-theme",
      themeRoot: THEME_ROOT,
    });
    assert.equal(first.key, "test-community-theme");
    const second = await store.importThemeArchive({
      archive,
      expectedSha256: hash(archive),
      preferredKey: "test-community-theme",
      themeRoot: THEME_ROOT,
    });
    assert.equal(second.name, "Test Community Theme");
    assert.ok(store.listThemes(THEME_ROOT).some((theme) => theme.key === "test-community-theme"));
    assert.equal(
      fs.readdirSync(THEME_ROOT).some((name) => name.startsWith(".backup-") || name.startsWith(".import-")),
      false
    );
  });

  await test("nested single-root theme archive is normalized", async () => {
    const files = makeThemeFiles({ id: "nested-theme", name: "Nested Theme" }).map((file) => ({
      name: `pack/${file.name}`,
      data: file.data,
    }));
    const archive = createZip(files);
    const imported = await store.importThemeArchive({
      archive,
      preferredKey: "nested-theme",
      themeRoot: THEME_ROOT,
    });
    assert.equal(imported.name, "Nested Theme");
  });

  await test("manifest hash mismatch is rejected", async () => {
    const files = makeThemeFiles();
    const manifest = JSON.parse(files.find((file) => file.name === "manifest.json").data.toString());
    manifest.files[0].sha256 = "0".repeat(64);
    files.find((file) => file.name === "manifest.json").data = Buffer.from(JSON.stringify(manifest));
    const archive = createZip(files);
    await assert.rejects(
      store.importThemeArchive({ archive, themeRoot: THEME_ROOT }),
      /SHA-256/
    );
  });

  await test("unknown files are rejected", async () => {
    const archive = createZip(
      makeThemeFiles({ extra: [{ name: "payload.js", data: "alert(1)" }] })
    );
    await assert.rejects(
      store.importThemeArchive({ archive, themeRoot: THEME_ROOT }),
      /额外文件/
    );
  });

  await test("unsafe CSS is rejected", async () => {
    const archive = createZip(
      makeThemeFiles({
        id: "unsafe-css",
        css: '@import url("https://example.com/evil.css");\n',
      })
    );
    await assert.rejects(
      store.importThemeArchive({ archive, themeRoot: THEME_ROOT }),
      /CSS|css|import|allowed|permitted/i
    );
  });

  await test("injector accepts the prepared active payload", () => {
    const result = spawnSync(
      process.execPath,
      [
        path.join(RUNTIME, "scripts", "injector.mjs"),
        "--check-payload",
        "--theme-dir",
        ACTIVE_THEME_DIR,
      ],
      { encoding: "utf8", env: process.env }
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.pass, true);
  });

  await test("browser UI and sidebar launcher scripts parse", () => {
    const html = fs.readFileSync(path.join(ASSETS, "ui.html"), "utf8");
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
    assert.ok(script, "ui.html is missing its inline script");
    new Function(script);
    const launcher = fs.readFileSync(path.join(ASSETS, "launcher.js"), "utf8");
    new Function(launcher.replaceAll("__LAUNCHER_VERSION__", "test").replaceAll("__MANAGER_URL__", "http://127.0.0.1:9470/"));
    assert.match(html, /在线画廊/);
    assert.match(launcher, /codex-skin-studio-launcher/);
  });

  await test("managed Codex launch uses the registered Store identity", () => {
    const source = fs.readFileSync(
      path.join(RUNTIME, "scripts", "codex-control.ps1"),
      "utf8"
    );
    assert.match(source, /Get-AppxPackageManifest/);
    assert.match(source, /ActivateApplication/);
    assert.match(source, /Start-CodexPackageApplication -Codex \$codex -Arguments/);
    assert.doesNotMatch(source, /Start-Process -FilePath \$codex\.executable/);
    assert.match(source, /'status'/);
    assert.match(source, /running = \(\$existing\.Count -gt 0\)/);
  });

  await test("background recovery survives normal Codex restarts", () => {
    const watcherPath = path.join(RUNTIME, "scripts", "watcher.mjs");
    const checked = spawnSync(process.execPath, ["--check", watcherPath], { encoding: "utf8" });
    assert.equal(checked.status, 0, checked.stderr || checked.stdout);

    const watcher = fs.readFileSync(watcherPath, "utf8");
    const open = fs.readFileSync(path.join(RUNTIME, "scripts", "open.mjs"), "utf8");
    const server = fs.readFileSync(path.join(RUNTIME, "scripts", "server.mjs"), "utf8");
    assert.match(watcher, /normal Codex launch detected/);
    assert.match(watcher, /watcher\.lock\.json/);
    assert.match(watcher, /native-mode/);
    assert.match(open, /async function recoverManagedCodex/);
    assert.match(open, /ensurePersistence\(\{ startWatcher: true \}\)/);
    assert.match(server, /await removePersistence\(\)/);
    assert.match(buildStartupCommand(), /-WindowStyle Hidden/);
    assert.match(buildStartupCommand(), /autostart\.ps1/);

    if (process.platform === "win32") {
      for (const scriptName of ["autostart.ps1", "codex-control.ps1"]) {
        const scriptPath = path.join(RUNTIME, "scripts", scriptName).replaceAll("'", "''");
        const parse = spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `$tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${scriptPath}',[ref]$tokens,[ref]$errors);if($errors.Count){$errors|ForEach-Object{$_.Message};exit 1}`,
          ],
          { encoding: "utf8" }
        );
        assert.equal(parse.status, 0, parse.stderr || parse.stdout);
      }
    }
  });

  await test("plugin and marketplace manifests are valid", () => {
    const marketplacePath = path.resolve(
      PLUGIN_ROOT,
      "..",
      "..",
      ".agents",
      "plugins",
      "marketplace.json"
    );
    const plugin = JSON.parse(
      fs.readFileSync(path.join(PLUGIN_ROOT, ".codex-plugin", "plugin.json"), "utf8")
    );
    assert.equal(plugin.name, "codex-skin-studio");
    assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
    assert.equal(plugin.interface.logo, "./assets/logo.png");
    if (fs.existsSync(marketplacePath)) {
      const marketplace = JSON.parse(fs.readFileSync(marketplacePath, "utf8"));
      assert.equal(marketplace.plugins[0].name, "codex-skin-studio");
    }
  });
} finally {
  await new Promise((resolve) => setTimeout(resolve, 50));
  fs.rmSync(STATE_ROOT, { recursive: true, force: true });
  console.log(`\n${passed} tests passed${process.exitCode ? " with failures" : ""}`);
}
