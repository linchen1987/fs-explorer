# FS Explorer

一个集**文件浏览、Git 浏览与轻量操作**于一身的桌面应用。基于 Tauri 2 + React 19 + shadcn/ui，直接调用系统 `git`，按需慢慢长出你日常需要的功能。

## 功能

### 项目管理

- 父目录和子目录可分别添加为独立项目。Git 工作树根目录启用 Git 功能，其余目录作为文件项目打开。
- 单击侧栏项目在当前窗口切换。右键项目或点击「…」选择「在新窗口打开」，也可按住 `⌘` / `Ctrl` 单击项目，同时打开多个项目。
- 各窗口独立选择项目、浏览文件、编辑和搜索。项目列表共享，添加、重命名、排序和移除会同步到其他窗口。移除时其他窗口中未保存的草稿会保留，可继续保存。
- 项目支持鼠标或键盘拖拽排序，顺序自动保存并在重启后恢复
- 项目显示名可自定义并持久化，便于区分同名目录；不会修改磁盘目录名
- 可随时移除（只移出列表，不动磁盘文件）
- 项目栏用单行显示名称，圆点表示未提交改动或冲突。当前分支显示在主区顶部
- 点击主区顶部的项目名，可按名称或路径搜索项目，用 ↑ / ↓ 选择，Enter 切换，Shift + Enter 在新窗口打开。切换项目时若有未保存的文件，会先请求确认

### 远程只读项目

在侧栏点击「＋ → 新建连接」，保存后输入目录，点击「测试并浏览 → 添加当前目录」。可从「设置 → 连接」管理配置。一个连接可添加多个目录，与本机项目混排、搜索、排序和在新窗口打开。启动主窗口时优先选中本机项目，没有本机项目就等待手动选择。

| 类型 | 连接条件 | 目录示例 |
| --- | --- | --- |
| SSH | 本机 OpenSSH，已核对并记录主机指纹，使用密钥或 Agent。远端需启用 SFTP 子系统，无需安装脚本运行环境 | `/home/lin/logs`、`C:/Users`，Windows 输入 `/` 查看盘符 |
| WebDAV | 服务根 URL，支持匿名或 Basic 认证。需支持 PROPFIND 和 HEAD | `/资料` |
| S3 | 路径式 Endpoint、区域，支持匿名或固定 Access Key + Secret Key。直接输入桶及前缀，无需列出全部桶 | `my-bucket/assets` |

WebDAV 和 S3 建议使用 HTTPS。macOS 可把密码或 Secret Key 保存到钥匙串，也可填写启动应用时可用的环境变量名。其他平台使用环境变量。地址中请勿包含凭据。

- 远程仅开放浏览、只读预览及手动下载。按连接可关闭下载或要求小文件也先确认。无远程写入、Git、终端、目录大小统计和项目内搜索。
- 点击文件后，默认自动打开不超过 1 MiB 的文本或图片，超过 1 MiB 至 10 MiB 需确认。更大的文本按 256 KiB 分页，最多多取 3 字节以处理跨页 UTF-8 字符。HTTP 范围不匹配时停止读取。大图片、视频和其他不支持的文件可手动下载。
- 远程 Markdown 不自动加载引用图片，HTML 仅显示源码。小文件可在当前项目中缓存，刷新或切换项目后重新读取。下载通过临时文件落盘，取消会在下一次写入检查时生效。
- 目录按展开加载。WebDAV 的单次目录响应限制为 16 MiB。SSH 不跟随列表中的符号链接。远程路径不支持包含反斜杠、空路径段或单独的 `.`、`..` 的键。

[远程访问验收清单](REMOTE.md) · 在 macOS 安装 rclone、OpenSSH 和 Python 3 后，从仓库根目录运行 `python3 scripts/test-remote.py` 可用临时回环服务验证三种协议。

### 布局与导航

项目栏和模块列表可以独立收起。点击项目名或模块页签左侧的分栏按钮，或双击分隔线，即可收起或展开。向左拖到底也会收起。用 Tab 聚焦分隔线后，按 ← / → 调整宽度，按 Enter 切换开合。每个模块分别记住宽度和开合状态。

| 操作 | macOS | Windows / Linux |
| --- | --- | --- |
| 收起或展开项目栏 | `⌘B` | `Ctrl+B` |
| 收起或展开当前模块侧栏或设置导航 | `⌥⌘B` | `Ctrl+Alt+B` |
| 切换工作区、文件、提交历史、分支对比 | `⌘1–4` | `Ctrl+1–4` |
| 按列表顺序打开前九个项目 | `⌥⌘1–9` | `Ctrl+Alt+1–9` |
| 搜索并切换项目 | `⌘⇧P` | `Ctrl+Shift+P` |

按住 `⌘` / `Ctrl` 可查看模块编号，按住 `⌥⌘` / `Ctrl+Alt` 可查看前九个项目的编号。项目栏收起时会显示临时列表，松开即消失。

文件搜索和全文搜索会自动展开文件栏并聚焦输入框。终端获得焦点时，`Ctrl+B` 留给 Shell 或 tmux。完整列表见「设置 → 键盘快捷键」。

### 模块（主区域，可扩展）

| 模块 | 说明 |
| --- | --- |
| **工作区** | 当前 diff：已暂存 / 未暂存 / 未跟踪三组文件，点击查看 staged / unstaged / 全新增 diff，合并冲突文件可直接查看当前冲突内容，支持暂存与取消暂存（单个或整组） |
| **文件** | 项目文件树、文件名/路径搜索与全文搜索，合并冲突文件带 U 标识；按需查看文件、目录、项目及一级子项大小；文件和目录均可复制到系统剪贴板，并可经确认后永久删除（目录包含其全部内容）；文本打开即可通过 Monaco 编辑，支持查找替换、多光标、折叠、Minimap 与 ⌘/Ctrl+S；未保存时切换文件需确认，关闭窗口需二次确认；Markdown 默认预览并可随时切换源码，HTML 默认显示源码，可切换到网页预览，Markdown、HTML 与 SVG 均可用 ⌘/Ctrl+Shift+V 切换，Markdown 支持 GFM、本地图片与 Mermaid，并支持常见图片和视频查看 |
| **提交历史** | 当前分支或所有分支的提交拓扑图，显示分支/tag 装饰，按 80 条分页加载；点击提交查看元信息、变更文件和单文件 diff（合并提交相对第一父提交） |
| **分支对比** | 类 PR 视图：选择 base 与 head 两个分支，查看文件变更列表（M/A/D/R 状态、±行数）、每个提交、以及单文件 diff（rename 识别、二进制/模式变更提示） |

### UTF-8 文本文件

在「代码」视图点击工具栏的「自动换行」，或按 `⌥Z`（Windows / Linux 为 `Alt+Z`），可在按窗口宽度折行和单行显示之间切换。切换只影响当前打开的文件，不会插入换行符。20 MiB 以内的 Markdown 文件默认开启，其他文件默认关闭。

| 文件大小 | 打开方式 |
|---|---|
| ≤ 20 MiB | 正常编辑，Markdown 和 SVG 默认预览 |
| > 20 MiB 且 ≤ 50 MiB | 直接进入大文件模式，以纯文本编辑，关闭语法高亮、代码折叠和缩略图 |
| > 50 MiB 且 ≤ 100 MiB | 点击「确认打开」后进入大文件模式 |
| > 100 MiB | 按 256 KiB 分页只读，支持上一页、下一页和输入页码跳转 |

保存上限为 100 MiB。macOS 的 HTML 网页预览不受此上限影响。

### HTML 预览

- 打开 `.html` 或 `.htm` 后选择「预览」，或按 `⌘/Ctrl+Shift+V`。有未保存的修改时预览当前编辑器草稿。
- macOS 直接从磁盘流式预览已保存的 HTML，超过 50 MiB 也可跳过编辑确认直接预览。独立 WebKit 视图，保留原始 HTML，支持脚本、模块、样式、图片和网页跳转。网页前进、后退和返回入口都不改变编辑器选中的文件。
- 入口文件所在目录是站点根目录。例如打开 `dist/index.html` 后，`/assets/logo.svg` 对应 `dist/assets/logo.svg`。预览服务只在本机监听，按会话鉴权，只读提供常用网页资源，不跟随符号链接或提供隐藏文件。
- 每次预览有独立的临时网站数据，不共享应用或系统浏览器的登录状态。按浏览器同源规则使用 Cookie、localStorage、sessionStorage 和 IndexedDB。刷新、跳转和切回代码会保留会话，隐藏时脚本仍可能运行。点击「结束预览」、切换文件或项目、退出应用时释放会话。
- **只预览可信内容。** 网页没有应用的 Tauri 接口。脚本可读取站点目录内的网页资源（包括 JSON 和文本），也能发起网络请求，可能将这些内容发往外部服务器。请将待预览的网站与私密文件分开存放。
- 其他平台使用静态预览，入口文件限 UTF-8、32 MiB，支持本地样式表和图片，禁用网页脚本与远程资源。

### 内嵌终端

- 在当前项目根目录启动系统 shell，支持交互式命令、ANSI 颜色与终端尺寸同步
- 点击主区域右上角终端按钮，或按 `⌘J` / `Ctrl+J` 开关底部面板；手动隐藏面板不会终止进程
- 每个窗口有独立的终端，关闭窗口会结束该窗口的 Shell。在窗口内切换项目不会自动改变其工作目录；项目不一致时，标题栏会出现项目切换按钮，单击后向现有 Shell 发送 `cd`，保留进程、输出和历史（终端忙碌时请勿切换）
- Shell 执行 `exit` 或正常结束后自动关闭面板，下次打开时启动新 Shell
- 拖动面板顶边调整高度，双击恢复默认高度
- xterm.js 按需加载，后端仅维护轻量 PTY 会话，不包含多标签或远程终端等重型功能

### 文件树操作

- 点击「项目文件」右侧的新建按钮，或右键文件树空白处，在项目根目录创建文件或目录。要在子目录中创建，右键目标目录，选择「新建文件」或「新建目录」。
- 输入一个名称，按 Enter 创建，按 Esc 取消。重名时可直接改名重试，已有内容不会被覆盖。新建文本文件会直接进入编辑模式。
- 右键文件或目录选择「重命名」，也可以聚焦文件树中的一行后按 F2。默认选中文件的主名，保留扩展名。改名后，打开的文本、未保存的修改和前进后退记录会跟随新路径。
- 右键文件选择「在 Finder 中显示」（macOS）或「在文件资源管理器中显示」（Windows），即可定位并选中文件。右键目录或文件树空白处，选择对应的「打开」操作，可打开该目录或项目根目录。

### 文件搜索

- `⌘P` / `Ctrl+P`：从任意模块唤起文件名/路径搜索；文件名命中优先展示，Enter 打开首个结果。
- `⌘Shift+F` / `Ctrl+Shift+F`：唤起全文搜索；支持区分大小写、全字匹配和正则表达式，结果按文件分组，点击匹配后打开文件并在 Monaco 中选中、居中对应位置。
- 包含/排除规则使用逗号或换行分隔的 glob，例如 `src/**, *.ts` 与 `*.log, coverage/**`。默认遵守 `.gitignore` / `.ignore` 并排除 `.git`、`node_modules`、`target`、`dist` 等常见目录，可在筛选面板中关闭默认规则或追加自定义排除项；设置保存在本地。
- 搜索采用 ripgrep 同源的 Rust `ignore` / `grep` 库，无需安装 `rg`。输入防抖、过期请求取消、结果数量限制与超长行裁剪共同控制大仓库中的扫描和 IPC 开销；普通文件树仍按目录懒加载，不因搜索功能预先扫描项目。

> 文件模块展示工作区中的文件和目录（包括被 `.gitignore` 等规则忽略的内容，但不包含 `.git`）。后端按目录读取直接子项并分批返回 200 条，首次打开不扫描完整仓库；仅在主动搜索时遍历文件，文件名结果最多展示前 200 条，全文结果默认最多展示前 500 个匹配。大小统计同样只在用户主动操作时执行；查看目录或项目大小时，一次操作即可显示总大小和全部一级子项大小。统计按文件逻辑字节数求和且不包含 `.git`。图片/视频预览限 32 MiB。

> 新模块通过 `apps/desktop/src/modules/registry.ts` 注册即可接入，见下文。

## 技术栈

- **pnpm monorepo**：`apps/*` + `packages/*`
- **Tauri 2**（Rust 后端执行系统 git 命令，无 libgit2 依赖；ripgrep 同源 `ignore` / `grep` 搜索库）
- **React 19 + TypeScript + Vite 8**
- **Tailwind CSS v4 + shadcn/ui**（radix 基座）
- **Monaco Editor**（VS Code 编辑器内核，本地 worker 与按需加载）与 **react-markdown + GFM + Mermaid**（图表按需渲染）
- **xterm.js + portable-pty**（按需加载的本地交互式终端）
- **zustand** 状态管理，**sonner** 错误提示

## 目录结构

```
fs-explorer/
├── apps/
│   └── desktop/                 # Tauri 桌面应用
│       ├── src/                 # 前端
│       │   ├── components/      # 侧栏/主区域/DiffViewer 等共享组件
│       │   ├── modules/         # 主区域模块（registry.ts 注册）
│       │   │   ├── branch-compare/   # 分支对比
│       │   │   ├── worktree/         # 工作区
│       │   │   ├── files/            # 文件树、查看器与文本编辑器
│       │   │   └── history/          # 提交历史与拓扑图
│       │   ├── stores/          # zustand（projects / compare）
│       │   └── lib/             # IPC 封装、hooks
│       └── src-tauri/           # Rust 后端
│           └── src/
│               ├── commands.rs  # Tauri commands（前后端契约）
│               ├── windows.rs   # 项目窗口与独立会话
│               ├── state.rs     # 项目列表持久化
│               ├── files.rs     # 受限的项目文件读取与文本保存
│               ├── search.rs    # 文件名与内容搜索、忽略规则及请求取消
│               └── git/         # git 输出解析（status/refs/diff/history，含单元测试）
└── packages/
    └── core/                    # @fs-explorer/core：领域类型 + Diff/提交图/文件树处理（vitest 测试）
```

## 开发

前置要求：Node ≥ 20、pnpm、Rust（rustup）、系统 `git`。

```bash
pnpm install          # 安装依赖
pnpm dev:app          # 启动桌面应用（tauri dev，热更新）
pnpm --filter @fs-explorer/desktop dev   # 仅启动前端 dev server

pnpm test             # packages/core 的 vitest 测试
pnpm check            # 全部 TypeScript 类型检查
pnpm check:rs         # Rust 单元测试 + cargo check

pnpm build:app        # 打包桌面应用（dmg/app）
pnpm install:local    # macOS：构建并安装到 /Applications/FS Explorer.app（替换已有版本）
make install          # 同 pnpm install:local
make refresh          # macOS：安装后自动退出并重新打开应用
```

`make install` 和 `make refresh` 共用 Cargo 的 `local` 配置，首次构建会单独编译依赖，后续可复用 `target/local` 下的增量编译产物。每次仍会执行前端类型检查和构建。`pnpm build:app` 继续使用正式发布配置。

`make refresh` 仅支持从 macOS 外部 Terminal 执行，**请勿在 FS Explorer 内嵌终端中运行**。命令会结束旧进程、等待退出完成，再启动新实例，无需 Apple Events 权限或后台辅助进程。该操作会强制结束旧进程，**未保存的修改可能丢失**，执行前请先保存文件。

> macOS 开发模式的 Dock 图标在 Rust 编译时内嵌。修改图标后需要完全退出并重新执行 `pnpm dev:app`，仅刷新前端不会更新 Dock。原始 Git 图标保留在 `apps/desktop/src/assets/legacy-git.svg`。

连接和项目列表保存在系统应用配置目录的 `workspace.json`，可通过 `FS_EXPLORER_CONFIG_DIR` 指定目录。新版从空工作区开始，不读取或迁移旧项目配置。原有目录和 Git 仓库保留在磁盘上，需要重新添加。

## 架构说明

### 前后端契约

- Rust 侧 `src-tauri/src/commands.rs` 中的每个 `#[tauri::command]` 对应前端 `src/lib/ipc.ts` 中的一个类型化封装；领域类型定义在 `packages/core/src/types.ts`（与 Rust 结构体的 camelCase serde 输出一一对应，修改需两侧同步）。
- 文件状态使用 `-z` / `--porcelain=v2` 等机器友好格式；文件树由后端按目录读取，搜索结果在后端截断，避免向 WebView 传输完整路径数组。提交历史携带 parent SHA 与 ref 装饰，前端据此计算拓扑。rename、merge、root commit 等约定以真实 git 输出的单元测试固化。

### 如何新增一个模块

1. 在 `apps/desktop/src/modules/` 下新建目录，实现组件：`function MyModule({ project }: ModuleProps)`
2. 在 `modules/registry.ts` 的 `MODULES` 数组中注册（id、标题、图标、组件）
3. 完成。模块自行通过 `ipc` 调用后端命令；需要新数据时在 `commands.rs` 加一个 command 并在 `ipc.ts` 加封装

## 路线图（渐进式）

- [ ] 模块·提交：写 commit message 并提交
- [x] 模块·文件：文件树、代码查看/编辑、Markdown/HTML/SVG 与媒体预览
- [x] 模块·历史：分支的提交时间线（graph）
- [ ] 工作区：放弃更改、stash
- [ ] 分支对比：按目录折叠文件树、关键词过滤
- [ ] 侧栏：文件系统监听自动刷新
- [ ] i18n / 设置面板 / 自定义模块顺序
