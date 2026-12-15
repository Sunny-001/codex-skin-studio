---
name: codex-skin-studio
description: Open and manage the Codex Skin Studio theme manager in Codex Desktop. Use when the user asks to show or open theme management, browse the Dream Skin online gallery, change the Codex appearance, switch a saved theme, or restore the native Codex appearance.
---

# Codex Skin Studio

Codex Skin Studio runs entirely from the installed plugin. It uses the Node runtime bundled with the official Windows Codex package and does not require a separate installer, desktop shortcut, scheduled task, or Dream Skin installation.

## Open theme management

When the user asks to open theme management, manage themes, or change themes, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "<plugin-root>\skills\codex-skin-studio\scripts\launch.ps1" open
```

Resolve `<plugin-root>` from the installed `codex-skin-studio` plugin directory. Do not guess a user-specific path.

The command:

- starts the local manager on `127.0.0.1:9470` when needed;
- returns immediately when the current Codex session is already managed;
- otherwise schedules a managed Codex restart about 6 seconds later.

After the command returns, give the user a short confirmation. If it scheduled a restart, the Codex window may reopen after the current turn; the conversation is preserved. Do not restart Codex with any other command.

The first managed launch may show Codex sign-in because Chromium requires a
non-default profile for loopback CDP. Ask the user to sign in once. After the
normal Codex interface appears, the manager should open automatically; if it
does not, run `launch.ps1 open` again. Later managed launches reuse that
sign-in.

## Sidebar and gallery workflow

Once the managed Codex session starts, the injected **主题管理** sidebar button opens the manager in a Codex right-side browser tab. The manager also opens automatically after a managed restart requested by this skill.

- **已保存** shows local themes.
- **在线画廊** shows the Dream Skin community gallery through the local loopback service.
- Selecting a theme applies it immediately in a managed session.
- If the session is not managed, confirm the restart dialog and Codex will reopen automatically.
- **恢复 Codex 原生外观** removes the active theme and sidebar launcher.

## Status and shutdown

Run `launch.ps1 status` to inspect the manager state.

Run `launch.ps1 stop` to stop the local manager process.

## Safety rules

- Do not modify files under `WindowsApps`, `app.asar`, or Codex signatures.
- Do not create desktop or Start Menu shortcuts.
- Do not connect CDP to arbitrary processes or non-loopback addresses.
- Use the manager UI for theme selection and downloads. Theme archives are validated locally before they are applied.
- Do not install or invoke a separate Dream Skin application.
