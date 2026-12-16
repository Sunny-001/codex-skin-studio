# Agent Install Contract

Use these steps when a user provides the URL of this repository and asks
Codex to install and open Codex Skin Studio.

1. Derive the repository root from the supplied address:

   - `https://github.com/OWNER/REPO`
   - `https://github.com/OWNER/REPO/blob/main/AGENTS_INSTALL.md`
   - `https://gitee.com/OWNER/REPO`
   - `https://gitee.com/OWNER/REPO/blob/master/AGENTS_INSTALL.md`

   Do not pass a `blob` file URL directly to the marketplace command. For
   GitHub, either `OWNER/REPO` or the full HTTPS URL works. For Gitee and other
   hosts, use the full repository HTTPS URL, for example
   `https://gitee.com/sunny_001/codex-skin-studio.git`.
2. Add the marketplace with the Codex CLI:

   ```powershell
   codex plugin marketplace add "<repository-url>" --json
   ```

   Do not add `--ref main`. Repositories may use `master` or another default
   branch; omitting `--ref` follows the repository default branch.

3. Install the plugin:

   ```powershell
   codex plugin add codex-skin-studio@codex-skin-studio --json
   ```

4. Read `installedPath` from the `plugin add --json` result and locate
   `skills\codex-skin-studio\scripts\launch.ps1` inside it. If the CLI did not
   return a path, search under `%USERPROFILE%\.codex\plugins\cache` for
   `codex-skin-studio`.
5. Run the launcher from the installed plugin directory:

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "<launch.ps1>" open
   ```

6. Report the launcher's result to the user. If the result says a restart was
   scheduled, Codex will reopen in managed mode after the current response.
   Do not run a separate restart command.
7. If this is the first managed launch, Codex may ask the user to sign in to
   the isolated managed profile once. After signing in, run the same launcher
   `open` command again if the manager did not open by itself. Later managed
   launches reuse that sign-in and do not require another login.
8. The launcher registers a current-user background recovery entry so the next
   normal Codex launch restores the managed session, active theme, and sidebar
   button automatically. It uses only the per-user `CodexSkinStudio` value
   under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`; it does not need
   administrator rights or a desktop shortcut. “恢复 Codex 原生外观” removes it.

Do not download an installer, write to Program Files, create shortcuts, modify
WindowsApps, create system scheduled tasks, modify `app.asar`, or install a
separate Dream Skin application.
