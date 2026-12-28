# 工作区终端

在 Orca 右侧栏使用独立的本机 `/bin/zsh -li`。工作区按宿主提供的标识和本机目录匹配，可为每个工作区保留多个终端。插件 ID 为 `workspace-zsh`，本地安装标识为 `local.workspace-zsh`，版本见 [清单](plugin/orca-plugin.json)。

**安装目录为 [plugin/](plugin/)。** 安装、授权、更新方式和使用限制见 [中文指南](USAGE.md)。安装包内附 [第三方许可](plugin/THIRD-PARTY.txt)。

## 开发与验证

在 `terminal/` 目录下执行。使用 macOS、Orca 1.4.291 或更高版本、系统 `/usr/bin/ruby` 的 PTY 和 io/console、`/bin/zsh`、`/usr/bin/vim`、Node.js 24 和 npm。界面测试需要 Google Chrome，也可以用 `CHROME_PATH` 指定兼容的 Chromium 可执行文件。Powerline 轮廓测试需要本机字体覆盖 U+E0B0 至 U+E0B3，例如 Droid Sans Mono Dotted for Powerline。

```sh
npm ci --ignore-scripts
npm run verify
```

`npm run verify` 用本机 Orca CLI 生成 SDK 类型，依次执行 TypeScript 严格检查、构建、`plugin validate`、`plugin inspect`、`plugin check`、`plugin test` 和 Node 集成测试。安装包只由本目录下的源码和锁定依赖生成。测试在临时目录创建独立的 HOME、ZDOTDIR 和合成的 zsh 启动配置，使用真实 PTY 与独立浏览器配置。测试不会安装、加载或启用插件。

| 命令 | 用途 |
| --- | --- |
| `npm run types` | 在本地生成 `.orca/types/`，供类型检查使用 |
| `npm run typecheck` | 检查源码类型 |
| `npm run build` | 生成 [plugin/](plugin/) 下的运行文件、说明和第三方声明 |
| `npm test` | 对已经打包的插件运行 PTY、工作区、面板及 Powerline 测试 |

`plugin test` 对加入测试脚本的临时安装包副本运行官方测试工具。`plugin check` 不会渲染 HTML 面板，面板测试另用 Chromium 加载交付版页面，模拟 Orca 的事件与请求桥。`scripts/check-panel-sdk.mjs` 还会在临时副本中校验无效清单，预期包含被拒绝的字段。`evidence/` 和 `.tmp/` 都是本地输出，测试不依赖预先生成的结果。

## 工程结构

| 路径 | 职责 |
| --- | --- |
| [src/orca-plugin.json](src/orca-plugin.json) | 插件清单、版本、面板和权限 |
| [src/targets.ts](src/targets.ts)、[src/worker.ts](src/worker.ts) | 本地工作区识别、会话绑定、切换后拒绝旧请求 |
| [src/shell.ts](src/shell.ts)、[src/pty.rb](src/pty.rb) | 本机登录式 zsh、控制字符、窗口尺寸与有限内存回放 |
| [src/protocol.ts](src/protocol.ts) | 面板与工作进程的请求类型 |
| [src/panel.ts](src/panel.ts)、[页面](src/index.html)、[样式](src/panel.css) | xterm.js 渲染、工作区选择、输入焦点 |
| [src/iterm.json](src/iterm.json) | 编译进面板的 22 个 sRGB 色值 |
| [scripts/](scripts/) 和 [tests/](tests/) | 构建工具、CLI 检查、隔离测试 |

工作进程会复核主机、工作区 ID 和真实目录。每个 PTY 有独立标识，每次重新连接会使原连接失效。切换工作区时面板取消旧请求，丢弃迟到的响应。宿主没有为工作区切换和 PTY 写入提供原子锁，已经提交的操作无法撤回。

如需修改配色，可直接编辑 `src/iterm.json` 后重新构建与测试。[palette.swift](scripts/palette.swift) 是可选的本地取色工具，默认构建、测试和安装包都不运行它。它仅在 iTerm2 已运行且已有自动化许可时查询活动颜色，否则尝试默认颜色。

修改后请一并提交该插件的源码和重新生成的安装包。发布新版本时同步本目录的清单、包版本、锁文件和使用说明。
