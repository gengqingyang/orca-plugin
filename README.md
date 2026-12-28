# Orca 小插件

仓库根目录下的每个插件都是独立工程，分别维护源码、依赖、版本、测试和可安装目录。安装时请选择表中的单个插件目录。

| 插件 | 用途 | 安装目录 | 使用和开发 |
| --- | --- | --- | --- |
| [工作区终端](terminal/) | 在 Orca 右侧栏打开当前本地工作区的 macOS 登录式 zsh | [terminal/plugin/](terminal/plugin/) | [使用说明](terminal/USAGE.md) · [开发与测试](terminal/README.md) |

## 安装与更新

克隆后在仓库根目录运行以下命令。仓库已经包含构建好的终端插件，使用时无需安装 npm 依赖。

```sh
git clone git@github.com:gengqingyang/orca-plugin.git
cd orca-plugin
/Applications/Orca.app/Contents/Resources/bin/orca plugin inspect "$PWD/terminal/plugin" --json
/Applications/Orca.app/Contents/Resources/bin/orca plugin install "$PWD/terminal/plugin" --json
```

安装前请核对来源和权限。若收到 `approval_required`，只在信任代码并接受权限时执行 Orca 本次返回的批准命令。该终端插件会以当前用户权限运行本机 shell 并加载个人启动配置。

**更新前请保存终端中的工作。** 对已从上面目录安装的插件，在干净的仓库根目录执行以下命令。`git pull` 更新本地代码，第二条命令只让 Orca 重新复制指定插件。

```sh
git pull --ff-only
/Applications/Orca.app/Contents/Resources/bin/orca plugin update local.workspace-zsh --json
```

Orca 会沿用安装时记录的来源目录。若之前从其他位置安装，请先核对来源。移动仓库不会自动改写已有安装的来源。

## 开发与新增插件

在插件自己的目录中安装依赖、修改、构建和测试。以工作区终端为例，先查看 [开发环境要求](terminal/README.md)，再运行 `cd terminal`、`npm ci --ignore-scripts` 和 `npm run verify`。仓库根目录无需安装依赖。

新增插件时，在根目录新建一个同级文件夹。为它选择独立的插件 ID 和版本，将源码、配置、依赖锁文件、测试、使用说明、所需许可和可安装包放在该目录内。用 Orca CLI 校验其安装目录后，在上表添加入口。请勿提交本机配置、测试输出或凭据。
