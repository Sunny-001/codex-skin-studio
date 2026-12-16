# Codex Skin Studio

Codex Skin Studio 是一个通过 GitHub 或 Gitee 等 Git 仓库分发的 Codex Desktop 主题管理插件。安装后，Codex 左侧栏会出现“主题管理”按钮；点击即可在当前 Codex 内浏览 Dream Skin 在线画廊、下载并校验主题，然后直接切换。

- 不需要独立安装包。
- 不需要写入 Program Files。
- 不需要创建桌面快捷方式或系统计划任务。
- 仅使用可撤销的当前用户后台自恢复项，不需要管理员权限。
- 不需要安装或启动 Dream Skin 程序。
- 不需要额外安装 Node.js，直接使用官方 Codex 自带的 Node 运行时。

> 为了兼容 Dream Skin 在线画廊的现有主题，本插件内置了 MIT 授权的兼容渲染内核。它不读取 Dream Skin 的安装目录或状态，但仓库中包含来源已注明的兼容代码，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 一句话安装

在 Codex 中发送：

> 请读取 `https://github.com/Sunny-001/codex-skin-studio/blob/master/AGENTS_INSTALL.md`，按说明安装 Codex Skin Studio，并打开主题管理。

如果仓库发布在其他 Git 平台，把链接替换为对应仓库中的 `AGENTS_INSTALL.md` 地址即可。

Codex 会执行官方插件命令，不需要运行独立安装器：

```powershell
codex plugin marketplace add https://github.com/Sunny-001/codex-skin-studio.git --json
codex plugin add codex-skin-studio@codex-skin-studio --json
```

命令不指定分支，会跟随仓库默认分支。随后插件使用 Codex 自带的 Node 启动本地主题服务，并通过官方 Store 应用身份以托管模式重新打开 Codex。若当前 Codex 已经是带回环 CDP 的管理会话，则不会重启，会直接打开主题管理。

托管会话使用独立的 Chromium 配置目录。第一次进入该配置时，Codex 可能要求登录一次；登录后配置和主题会持久保留，以后不再需要重复登录。主题管理会在登录完成、正常界面出现后自动打开；如果没有自动打开，对 Codex 再说一次“打开 Codex 主题管理”即可。

## 日常使用

在 Codex 中发送：

> 打开 Codex 主题管理

也可以点击左侧栏的“主题管理”按钮。

打开后：

1. **已保存**：查看本机已经导入的主题。
2. **在线画廊**：浏览和搜索 Dream Skin 社区画廊。
3. 点击主题即可下载、校验并应用。
4. 托管会话已连接时即时切换，无需重启。
5. 普通启动的 Codex 第一次应用主题时会请求确认重启一次，确认后自动重启并应用。
6. 点击“恢复 Codex 原生外观”可立即移除主题和侧栏按钮，并暂停自动恢复。

首次打开主题管理后，插件会注册当前用户的后台自恢复项（写入 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，值名为 `CodexSkinStudio`，不创建桌面快捷方式、不需要管理员权限）。此后无论是手动退出 Codex 后普通启动，还是重启电脑后启动 Codex，后台守护检测到普通启动后都会自动切回托管会话：侧栏“主题管理”按钮自动恢复，当前主题也会重新应用。

点击“恢复 Codex 原生外观”会移除主题和侧栏按钮，同时删除上述启动项并让后台守护退出。之后如果还想使用主题管理，对 Codex 说“打开 Codex 主题管理”即可重新启用。此前完成的托管配置登录会继续生效。

## 工作原理

- `.agents/plugins/marketplace.json` 使本仓库成为 Codex 原生 Git 插件市场。
- `plugins/codex-skin-studio` 包含 Skill、主题管理页面、兼容渲染内核、本地服务和导入校验器。
- 本地服务只监听 `127.0.0.1:9470`，不对外开放端口。
- 托管启动通过已注册的官方 Store AppUserModelId 激活 `OpenAI.Codex`，使用独立的 `%LOCALAPPDATA%\CodexSkinStudio\cdp-profile` 和仅绑定回环地址的 CDP 端口。
- 后台守护只监听本机 Codex 进程和回环 CDP 端口，仅负责在普通启动后恢复托管会话、启动本地服务并重新应用当前主题。
- 主题文件下载后先校验 SHA-256、ZIP 结构、manifest、文件大小、图片元数据和 Safe CSS，再原子写入主题库。
- 不修改 `WindowsApps`、`app.asar`、Codex 数字签名或 `config.toml`。

## 数据目录

默认状态和主题保存在：

```text
%LOCALAPPDATA%\CodexSkinStudio\
```

主要文件：

- `themes\`：已保存主题。
- `active-theme\`：当前激活主题。
- `settings.json`：可选配置。
- `manager.log`、`worker.log`：诊断日志。
- `cdp-profile\`：托管 Codex 配置目录。
- `autostart.ps1`、`watcher.mjs`、`plugin-root.txt`：稳定的后台自恢复入口，插件更新后仍可使用。
- `watcher.lock.json`、`watcher.log`：后台守护的单实例锁和诊断日志。

可以在 `settings.json` 中覆盖主题目录或服务端口：

```json
{
  "themeRoot": "D:\\CodexThemes",
  "port": 9470,
  "cdpPort": 9335,
  "galleryApi": "https://api.dreamskin.cc"
}
```

## 要求和限制

- 仅支持 Windows 上的官方 `OpenAI.Codex` Store 应用。
- 托管会话使用独立配置目录，这是新版 Chromium 允许回环 CDP 的必要条件；因此首次托管启动需要在 Codex 中登录一次。
- 在线画廊依赖 `dreamskin.cc` 的公开接口，网络不可用、接口变更或站点限流时，在线画廊可能暂时不可用；已保存主题不受影响。
- 侧栏主题注入依赖 Codex 当前页面结构。Codex 大版本更新后可能需要更新兼容选择器。
- 主题注入使用 Codex 未公开的本地 CDP 调试接口。如果未来 Codex 禁止远程调试，本方案将无法在不修改官方应用的前提下注入主题。
- 重启后的自动恢复依赖当前用户的登录启动项；如果被安全软件或系统设置禁用，重新对 Codex 说“打开 Codex 主题管理”即可恢复。
- Codex 可能在执行插件命令时要求用户授权，这是应用自身的安全机制。

## 卸载

1. 在主题管理中点击“恢复 Codex 原生外观”。
2. 移除插件：

   ```powershell
   codex plugin remove codex-skin-studio@codex-skin-studio
   ```

3. 可选：停止并清理本地数据：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "<installed-plugin>\skills\codex-skin-studio\scripts\launch.ps1" stop
   Remove-Item -LiteralPath "$env:LOCALAPPDATA\CodexSkinStudio" -Recurse -Force
   ```

移除 Git 插件市场可以使用 `codex plugin marketplace remove`，具体参数以当前 Codex CLI 帮助为准。

## 安全说明

- 在线画廊主题是第三方内容。下载后会固定校验接口返回的 SHA-256，并拒绝路径穿越、符号链接、ZIP64、加密条目、重复路径、异常膨胀和未声明文件。
- 图片仅允许 PNG、JPEG、WebP，最大 10 MB，并校验真实格式和像素规模。
- `theme.css` 必须通过 Safe CSS 白名单验证，主题不能携带 JavaScript。
- 本地管理接口会检查请求来源；关闭服务需要本机管理令牌。
- 后台自恢复只写入当前用户的 `CodexSkinStudio` 启动项，不申请管理员权限，也不会修改系统级计划任务或 Codex 安装目录。
- 本项目不提供跨站接口，也不会自动上传主题库、聊天内容或本地配置。

## 开发与验证

仓库没有构建步骤，直接由 Codex 插件使用。

运行本地测试：

```powershell
node plugins/codex-skin-studio/test/run-tests.mjs
```

测试覆盖 ZIP 安全解析、主题导入与原子替换、画廊数据映射、本地启动路径、重启自动恢复入口和兼容渲染器负载生成。

## 许可证

本项目使用 MIT 许可证。内置兼容渲染内核的版权与许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
