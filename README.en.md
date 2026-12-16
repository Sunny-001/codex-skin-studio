# Codex Skin Studio

Codex Skin Studio is a theme manager for Codex Desktop distributed entirely as
a Git-hosted Codex plugin marketplace. After installation, a **Theme Manager**
entry appears in the Codex sidebar. It opens a local panel that can browse the
Dream Skin community gallery, securely download and validate a theme, and
apply it without a separate installer or desktop shortcut.

## One-sentence install

Send this to Codex:

> Read `https://gitee.com/sunny_001/codex-skin-studio/blob/master/AGENTS_INSTALL.md`, install
> Codex Skin Studio as instructed, and open Theme Manager.

Codex uses its native plugin commands:

```powershell
codex plugin marketplace add https://gitee.com/sunny_001/codex-skin-studio.git --json
codex plugin add codex-skin-studio@codex-skin-studio --json
```

The commands follow the repository default branch. The plugin starts its local manager with the Node runtime bundled inside the
official Codex desktop package. If Codex is not already running in a managed
session, it schedules a managed restart through the registered Store
AppUserModelId after the current response.

The managed session uses an isolated Chromium profile. The first time that
profile opens, Codex may require one sign-in. The sign-in is then retained for
later managed launches. If Theme Manager does not open after sign-in, ask
Codex to open Theme Manager again.

After Theme Manager is opened for the first time, the plugin registers a
removable per-user background recovery entry under
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` with the value name
`CodexSkinStudio`. It creates no desktop shortcut and requires no administrator
rights. When Codex is launched normally after a full exit, or after a Windows
restart, the helper restores the managed session within a few seconds, brings
back the sidebar **Theme Manager** button, and reapplies the active theme.

## Usage

Send this to Codex at any time:

> Open Codex Theme Manager

The manager includes:

- **Saved**: locally installed themes.
- **Online Gallery**: the Dream Skin community gallery with server-side search.
- One-click import and application.
- Instant switching in a managed session.
- A confirmation dialog for the first managed restart.
- **Restore native appearance** removes the theme, sidebar button, and the
  per-user recovery entry. Asking Codex to open Theme Manager again re-enables
  automatic recovery.

The local server listens only on `127.0.0.1:9470`. State is stored under
`%LOCALAPPDATA%\CodexSkinStudio`.

## Compatibility

The plugin bundles an MIT-licensed compatible rendering runtime derived from
Codex Dream Skin. A separate Dream Skin installation is not required. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The managed session uses an isolated profile and loopback-only CDP. It never
modifies `WindowsApps`, `app.asar`, or Codex signatures.

After a full Codex exit and a normal relaunch, the background helper restores
the managed session and sidebar button automatically.

## Limitations

- Windows Store `OpenAI.Codex` only.
- Chromium requires a non-default profile for loopback CDP, so the isolated
  managed profile requires a one-time Codex sign-in.
- The online gallery depends on the public `dreamskin.cc` API.
- Codex DOM changes may require selector updates.
- Future Codex versions may disable remote debugging for production builds.
- Automatic recovery depends on the per-user startup entry. If security
  software disables it, ask Codex to open Theme Manager again.

## License

MIT. Third-party attribution is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
