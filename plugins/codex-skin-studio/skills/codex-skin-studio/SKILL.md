---
name: codex-skin-studio
description: Open and manage the Codex Skin Studio theme manager in Codex Desktop. Use when the user asks to show or open theme management, browse the Dream Skin online gallery, change the Codex appearance, switch a saved theme, or restore the native Codex appearance.
---

# Codex Skin Studio

Codex Skin Studio runs entirely from the installed plugin. It uses the Node runtime bundled with the official Windows Codex package and does not require a separate installer, desktop shortcut, system scheduled task, administrator rights, or Dream Skin installation. It registers one removable per-user background recovery entry so themes and the sidebar button survive Codex restarts.

## Open theme management

When the user asks to open theme management, manage themes, or change themes, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "<plugin-root>\skills\codex-skin-studio\scripts\launch.ps1" open
```

Resolve `<plugin-root>` from the installed `codex-skin-studio` plugin directory. Do not guess a user-specific path.

The command:

- starts the local manager on `127.0.0.1:9470` when needed;
- registers the current-user background recovery entry when needed;
- returns immediately when the current Codex session is already managed;
- otherwise schedules a managed Codex restart about 6 seconds later.

After the command returns, give the user a short confirmation. If it scheduled a restart, the Codex window may reopen after the current turn; the conversation is preserved. Do not restart Codex with any other command.

The first managed launch may show Codex sign-in because Chromium requires a
non-default profile for loopback CDP. Ask the user to sign in once. After the
normal Codex interface appears, the manager should open automatically; if it
does not, run `launch.ps1 open` again. Later managed launches reuse that
sign-in.

## Automatic recovery after Codex restarts

The first successful open installs a hidden per-user background watcher. Its
startup entry is the `CodexSkinStudio` value under
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`; no desktop shortcut or
system scheduled task is created.

After a normal Codex relaunch or a Windows restart, the watcher detects a
non-managed official Codex process, restarts it in managed mode, starts the
local manager service if needed, reapplies the active theme, and lets the
service reinject the **主题管理** sidebar button automatically. The user does not
need to run the launcher again after each restart.

## Sidebar and gallery workflow

Once the managed Codex session starts, the injected **主题管理** sidebar button opens the manager in a Codex right-side browser tab. The manager also opens automatically after a managed restart requested by this skill.

- **已保存** shows local themes.
- **在线画廊** shows the Dream Skin community gallery through the local loopback service.
- Selecting a theme applies it immediately in a managed session.
- If the session is not managed, confirm the restart dialog and Codex will reopen automatically.
- **恢复 Codex 原生外观** removes the active theme and sidebar launcher, removes
  the per-user startup entry, and stops automatic recovery.
- Asking to open theme management again clears native mode and re-enables
  automatic recovery.

## Status and shutdown

Run `launch.ps1 status` to inspect the manager state.

Run `launch.ps1 stop` to stop the local manager process. Automatic recovery
remains armed and will start the service again when Codex is next launched.

## Safety rules

- Do not modify files under `WindowsApps`, `app.asar`, or Codex signatures.
- Do not create desktop or Start Menu shortcuts.
- Do not create system scheduled tasks or request administrator rights.
- Do not connect CDP to arbitrary processes or non-loopback addresses.
- Use the manager UI for theme selection and downloads. Theme archives are validated locally before they are applied.
- Do not install or invoke a separate Dream Skin application.
