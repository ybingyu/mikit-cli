# Mikit-CLI 使用文档

## 项目介绍

Mikit-CLI 是一个基于 Node.js 的静态网站构建工具，替代传统的 MiKit 桌面应用，提供更灵活、更现代的前端开发和构建体验。

## 安装方法

### 安装 Mikit-CLI

下面三种方式按使用场景选择一种，不需要重复安装。普通用户推荐从 npm 官方仓库全局安装。

**方式一（推荐）：从 npm 官方仓库全局安装**

```bash
npm install -g mikit-cli
mikit --version
mikit --help
```

更新全局安装的版本：

```bash
npm install -g mikit-cli@latest
mikit --version
mikit --help
```

**方式二：作为项目开发依赖安装**

```bash
npm install -D mikit-cli
npx mikit --version
npx mikit --help
```

项目依赖通常通过 npm scripts 调用，例如 `npm run build`；也可以直接使用 `npx mikit`。需要更新到最新版时，执行 `npm install -D mikit-cli@latest`。

**方式三：在 Windows 上把本地源码目录安装为全局命令（仅开发和调试）**

新克隆的源码必须先安装项目依赖，再建立全局命令链接：

```powershell
Set-Location "F:\mikit-cli"
npm ci
npm install -g "file:F:\mikit-cli"
mikit --version
mikit --help
```

`npm ci` 会严格按照 `package-lock.json` 把运行依赖安装到源码目录的 `node_modules`。`npm install -g "file:..."` 仅适合 Mikit-CLI 本身的开发或调试，它建立的是指向源码目录的全局链接，不会代替源码目录安装依赖；如果跳过 `npm ci`，运行时可能出现 `Cannot find module 'commander'`。源码修改后，全局 `mikit` 会继续指向该本地目录。

### 新版本提醒

在交互式终端执行 `mikit start`、`mikit build`、`mikit init` 等实际命令时，Mikit 会检查 npm 官方仓库中的最新正式版本。发现更新后，会显示当前版本、最新版本和适合当前安装方式的更新命令。例如（版本号仅作示例）：

```text
[mikit] 发现新版本：1.0.1 → 1.0.2
[mikit] 更新命令：npm install -g mikit-cli@latest
```

- 检查结果默认缓存 24 小时；缓存有效期间不重复联网，仍会在执行命令时提示已发现的更新。
- 每次联网检查最多等待 1 秒；断网、超时或缓存读写失败不会阻止原命令执行。检查失败的尝试也会缓存，避免离线时反复等待。
- 全局安装显示全局更新命令；项目依赖显示对应的项目更新命令，并保留普通依赖、开发依赖或可选依赖的类别。
- 提醒写入标准错误输出，不改变命令的标准输出。`mikit --version`、`mikit --help` 和 `mikit help` 不检查更新；CI 环境或标准错误输出未连接终端时也会跳过检查。
- Mikit 只提示更新，不会自动安装。旧版本需要先升级到包含此功能的版本，之后才能收到提醒。

如需关闭检查，可设置环境变量 `npm_config_update_notifier=false`。例如，在当前 PowerShell 会话中关闭：

```powershell
$env:npm_config_update_notifier = 'false'
```

恢复检查时执行 `Remove-Item Env:npm_config_update_notifier`，或重新打开一个未设置该变量的终端。

### 字体子集化依赖（仅字体功能需要）

只有使用 `mikit build --minfont` 或 `mikit font` 时才需要 Python 依赖。字体仅生成 CSS 本地 URL 引用的 TTF、WOFF、WOFF2 格式；需要 WOFF2 时额外安装 `brotli`：

```powershell
py -m pip install fonttools
# 仅当 CSS 引用了 WOFF2 时：
py -m pip install brotli
pyftsubset --help
```

- `fonttools` 提供字体裁剪命令 `pyftsubset`。
- `brotli` 用于生成 WOFF2。
- 普通构建、开发服务器、PNG、替换、打包和 SVN 同步不需要这些 Python 包。
- 只有 `package.json` 中 `mikit.font.pages` 非空、需要动态 URL 提取时，才需要本机安装 Chrome 或 Edge。
- `playwright-core` 是 Mikit-CLI 的 npm 依赖，会随 Mikit-CLI 自动安装；它不是浏览器插件或 Codex 插件，也不会下载浏览器，只负责驱动本机已有的 Chrome/Edge。

### 安装或更新 AI Skill（可选）

`skills/mikit-workflow` 随 Mikit-CLI 的 npm 包提供，为支持 `SKILL.md` 工作流的 AI 工具提供操作指引。实际启动、构建、字体处理、资源发布等仍由 CLI 执行；安装 Skill 不能替代安装 CLI。不同工具的 Skill 目录和加载方式不同，按所用工具的规则安装，不限于 Codex。

可以直接交给 AI：

```text
请从 npm 的 mikit-cli 包中获取完整的 skills/mikit-workflow 目录，安装到当前 AI 工具支持的 Skill 目录，并确认可以加载。已安装时检查并更新，保留我自行修改的内容；缺少安装位置或权限时先询问。
```

不需要下载源码仓库。下面以 Windows 下全局 npm 安装和 Codex 的首次安装为例：

```powershell
$npmRoot = (npm root -g).Trim()
$skillSource = Join-Path $npmRoot "mikit-cli\skills\mikit-workflow"
$skillHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME ".codex" }
$skillDest = Join-Path $skillHome "skills\mikit-workflow"
if (!(Test-Path -LiteralPath $skillSource -PathType Container)) {
  throw "当前 npm 包未包含 Skill，请先检查 Mikit-CLI 的安装位置和版本。"
}
if (Test-Path -LiteralPath $skillDest) {
  throw "Skill 已存在，请先检查版本和自定义内容再更新：$skillDest"
}
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $skillDest) | Out-Null
Copy-Item -LiteralPath $skillSource -Destination $skillDest -Recurse
```

使用项目依赖时，以项目根目录执行 `npm root` 的结果作为 `$npmRoot`。其他 AI 工具需把目标改为其实际支持的 Skill 目录。应复制整个目录，包括 `references`，仅复制 `SKILL.md` 不完整。按工具要求重新加载或开启新对话后，可以简短描述需求，例如“初始化当前项目”“打包字体”；Codex 也可以显式使用 `$mikit-workflow`。

更新 CLI 后，已复制到 AI 工具目录的 Skill **不会自动同步**。可以继续让 AI 从更新后的 npm 包中更新完整 Skill 目录，检查并保留自定义内容。

Skill 会先检查项目和配置，缺少必要路径、地址或运行环境时会询问。安装或接入项目时，如需统一开发服务，应继续配置 `mikit.alias.json`：查找已有配置和 `MIKIT_ALIAS_CONFIG`，确认根目录、域名、端口、作者及 `auto` / `projects` 映射。用户环境变量是可选入口；项目位于 alias 文件下级目录时，可使用向上自动发现。

## 基本命令

### 命令速查

| 命令 | 用途 |
|------|------|
| `mikit init` | 在当前目录生成带 Mikit 工作流配置的 `package.json` |
| `mikit start` | 启动本地开发服务器 |
| `mikit build` | 从 `wwwroot` 构建生产文件；例如 `mikit build --mincss`（压缩 CSS）、`mikit build --mincss --minfont`（同时处理字体）、`mikit build --output custom-dist --png`（自定义输出并压缩 PNG） |
| `mikit font` | 直接处理已有构建输出中的本地字体 |
| `mikit png` | 按 `mikit.png` 配置压缩 PNG；默认使用 Imagine 风格的 256 色量化，也可切换严格无损 |
| `mikit replace` | 按 `mikit.replace` 配置替换构建后选中的文本文件；默认仅 CSS |
| `mikit pack` | 按 `mikit.pack` 配置打包 SHTML 和资源 |
| `mikit publish [groups...]` | 按分组上传已有构建资源，核对上传结果后提交 CDN 目录刷新 |
| `mikit sync-svn` | 按 `mikit.syncSvn` 配置同步 CSS 到 SVN 工作副本 |

使用 `mikit --help` 查看全部命令，使用 `mikit <command> --help` 查看命令选项。

### 初始化项目配置

在已有项目根目录执行：

```bash
mikit init
```

命令只会在当前目录生成 `package.json`，不会创建项目目录、页面、CSS 或 JavaScript 模板。生成的配置包含：

- 固定生成构建、PNG 压缩、替换、打包、资源发布和 SVN 同步所需的 13 个 npm scripts。
- `mikit.author` 作者配置，以及 `mikit.replace`、`mikit.pack`、`mikit.publish`、`mikit.syncSvn`、`mikit.png`、`mikit.font` 基础配置。
- `mikit.author` 默认是空字符串；填写后作为项目原作者。未填写时，`mikit build` 会尝试使用全局 alias 配置中的 `author` 作为作者。
- `replace.include` 默认使用 `["**/*.css"]`；`syncSvn.files` 默认使用 `["*"]`，仍只同步 CSS。
- `replace.rules` 默认包含一条 `disabled: false` 且限定 CSS 的资源地址替换示例，该规则会执行；请按项目修改示例地址。如果暂时不执行，可将 `disabled` 改为 `true`。
- `syncSvn.targets` 默认是空数组，需填写一个或多个项目对应的 SVN CSS 目录后才能执行 `mikit sync-svn`。
- `mikit.publish` 默认使用部门发布 API，`cdnRoot` 留空时自动识别 CDN；首次只需确认完整 FTP 活动目录和资源映射后执行 `mikit publish`，普通构建不会触发上传。
- `mikit.png` 默认生成 `mode: "quantize"` 和 `colors: 256`；如需原有严格无损压缩，改为 `mode: "lossless"`。

`init` 实际生成的字体配置是：

```json
"font": {
  "pages": [],
  "wait": 1000,
  "timeout": 15000,
  "asciiBaseline": "none",
  "dynamicTextPolicy": "warn",
  "globalExtraText": "",
  "familyExtraText": {},
  "generatedFamilyExtraText": {},
  "familyOptions": {}
}
```

其中 `pages: []` 表示不启动浏览器。静态扫描仍会分析构建后的 HTML、CSS 以及内联和本地脚本中可解析的 Vue 展示文案。`waitFor` 和 `browserExecutable` 是受支持的可选字段，但 `init` 默认不生成，需要动态页面等待或指定浏览器时再手动添加。

如果当前目录已经存在 `package.json`，命令会报错退出并保留原文件，不会覆盖。原来的 `mikit init <project-name>` 项目模板功能已移除。

### 1. 启动开发服务器
```bash
mikit start [选项]
```

**选项：**
- `-p, --port <port>`: 服务器端口（默认：8080）
- `-r, --root <root>`: 根目录（默认：.）
- `-d, --domain <domain>`: 域名（默认：y.bindyy.cn）
- `-a, --alias <alias>`: 子域名别名映射配置文件
- `-v, --virtual <virtual>`: 虚拟目录映射（格式：/path:/physical/path）

**示例：**
```bash
mikit start --port 8084
mikit start --domain test.example.com
mikit start --virtual /demo:d:\ProgramFiles\Mikit
```

**同端口多项目示例：**
如果一个目录下有多个 MiKit 项目，每个项目都有自己的 `wwwroot` 目录，可以在这些项目的上级目录启动一个服务：
```bash
mikit start --port 8080 --root .
```

目录示例：
```text
workspace/
├── project-a/
│   └── wwwroot/
├── project-b/
│   └── wwwroot/
└── project-c/
    └── wwwroot/
```

启动后可使用同一个端口，通过不同子域名访问不同项目：
```text
http://project-a.y.bindyy.cn:8080
http://project-b.y.bindyy.cn:8080
http://project-c.y.bindyy.cn:8080
```

如果当前目录本身就是一个项目（当前目录下直接存在 `wwwroot`），则只加载当前项目。

**Alias 子域名映射模式：**
如果项目目录名包含中文、空格，或者项目不是标准的 `项目名/wwwroot` 结构，可以使用 alias 配置把子域名前缀映射到真实目录。这样不用调整原项目结构，也能保持同一个访问端口。

例如在 `F:\NDW` 下创建 `mikit.alias.json`（以下目录和作者均为示例）：

```json
{
  "root": "F:/NDW",
  "author": "全局作者(工号)",
  "domain": "y.bindyy.cn",
  "port": 8080,
  "default": "wjms",
  "auto": [
    "【魔域】/2026/*/*/wwwroot",
    "【魔域】/*/*/wwwroot"
  ],
  "projects": {
    "wjms": "【魔域】/2026/0518 拉新召回/lxzh/wwwroot",
    "wb": "【魔域】/网吧/wb/wwwroot",
    "worldcup": "【魔域】/2026/0611 世界杯/worldcup"
  }
}
```

`auto` 会自动扫描符合规则的项目，不需要每个新项目都手动加到 `projects`。例如：

```text
【魔域】/2026/0518 拉新召回/lxzh/wwwroot
```

会自动生成子域名前缀：

```text
lxzh.y.bindyy.cn
```

`projects` 仍然可以保留，用来处理需要自定义别名、覆盖自动别名、或者目录不符合扫描规则的项目。

#### alias 配置项怎么写

| 配置项 | 写法示例 | 用途与规则 |
|---|---|---|
| `root` | `"F:/NDW"` | 项目统一根目录。想从任意目录启动时请填写绝对路径；auto 和 projects 的相对路径以此为基准。未设置时使用 --root，未传 --root 时使用启动目录。相对 root 按启动目录解析，不按 JSON 所在目录解析。 |
| `port` | `8080` | 端口使用数字，例如 8080 或 8084。优先级：命令行 --port > JSON 的 port > 8080。 |
| `domain` | `"y.bindyy.cn"` | 子域名的基础域名，不含协议、端口或项目名前缀。当前 CLI 默认传入 y.bindyy.cn，仅修改 JSON 不会切换域名；自定义域名需显式传 --domain，并配置 DNS 或 hosts。 |
| `default` | `"wjms"` | 可选。用于指定默认项目的别名。访问 `localhost` 或未匹配的主机名时使用该项目；省略时使用第一个成功加载的项目。配置的别名未加载成功时会显示警告，并回退到第一个项目。 |
| `auto` | `["【魔域】/2026/*/*/wwwroot"]` | 可选的自动扫描规则，建议使用数组；也支持单个字符串。整段 * 只匹配一级目录，不支持 ** 或部分目录名通配。以 wwwroot 结尾，使用其父目录名生成别名。无需扫描时写 []。 |
| `projects` | `{"wjms": "【魔域】/2026/0518 拉新召回/lxzh/wwwroot"}` | 手动别名映射，可指向项目目录或 wwwroot，也可使用绝对路径。别名建议用小写英文字母、数字及中间的连字符；手动配置覆盖同名自动别名。仅自动扫描时写 {}。 |
| `author` | `"全局作者(工号)"` | 可选的全局构建作者，与启动服务无关。项目作者存在时用作 Editor；项目作者为空时用作 Author。不需要时省略或写空字符串。 |

以上路径、作者和项目名均为示例，请按实际目录填写；已有配置只补齐需要的字段，不要覆盖原有映射。这些字段放在独立的 `mikit.alias.json` 顶层，不放进 `package.json > mikit`；`mikit init` 不会创建这个文件。即使不配置手动别名，也建议保留 `"projects": {}`。

保存上面的 `mikit.alias.json` 后，只需把文件路径保存为当前 Windows 用户环境变量。以下命令只需执行一次，示例路径需替换为实际路径：

```powershell
[Environment]::SetEnvironmentVariable(
  'MIKIT_ALIAS_CONFIG',
  'F:\NDW\mikit.alias.json',
  'User'
)
```

重新打开 PowerShell，以后从任意目录直接运行：

```powershell
mikit start
```

首次启动时确认 `Alias config:` 指向正确的配置文件，且 `Loaded projects:` 包含预期别名即可。

如果不想重新打开当前 PowerShell，可以先让环境变量在当前窗口立即生效：

```powershell
$env:MIKIT_ALIAS_CONFIG = 'F:\NDW\mikit.alias.json'
mikit start
```

#### 启动排查

- 没有 `Alias config:` 或提示配置不存在：核对当前进程环境变量、文件完整路径和 JSON 语法。双引号包裹键和字符串，不写注释或尾逗号；Windows 路径优先使用 `/`，使用反斜杠时必须写成 `\\`。
- 提示 `No project loaded` 或目标目录不存在：检查绝对路径 `root`、`projects` 的相对路径和 `auto` 的目录层数；先核对磁盘上的真实目录。
- 端口被占用：停止自己先前启动的服务，或通过 `--port` 临时使用其他可用端口；修改 JSON 的 `port` 后需重启服务。
- localhost 能访问但子域名打不开：确认 DNS/hosts 将所用子域名解析到本机，并核对域名与端口。

启动后使用同一个端口访问：

```text
http://wjms.y.bindyy.cn:8080/index.shtml
http://wjms.y.bindyy.cn:8080/dist/
http://wb.y.bindyy.cn:8080/index.shtml
http://worldcup.y.bindyy.cn:8080/index.shtml
```

端口优先级：命令行 `--port` 优先，其次使用 alias 配置里的 `port`，最后默认 `8080`。

注意：
- `projects` 和 `auto` 中的相对路径以 alias 的 `root` 为基准；未设置该字段时，才使用 `--root` 或当前启动目录。
- `auto` 支持 `*` 通配一级目录；服务会监听 alias 配置和自动扫描目录变化，新增项目或修改配置后通常不需要重启服务。
- `/index.shtml` 等普通路径访问映射项目的 `wwwroot`；`/dist/` 访问同项目的 `dist` 目录。
- 访问 `wwwroot` 开发页面后会按需开启源码监听并注入热更新脚本；不同源码目录的更新互不影响，指向同一源码目录的别名共用监听和更新。详见“热更新”一节的空闲释放说明。
- `/dist` 会跳转到 `/dist/`，只做构建产物预览，不注入热更新脚本，也不登记或续期源码监听。
- JSON 路径建议使用 `/`，不要写成 `\`，避免 `\2026`、`\0518` 被当作 JSON 转义字符。
- JSON 最后一项不能有尾逗号。
- 子域名需要能解析到本机，例如通过通配 DNS 或 hosts 配置到 `127.0.0.1`。

### 2. 构建项目

Mikit-CLI 提供多种构建方式，适用于不同场景：

| 命令 | 命令行 | 功能描述 |
|------|--------|----------|
| 基本构建 | `mikit build` | 复制和处理文件，编译 SCSS、展开 SSI，不进行压缩 |
| 完整压缩 | `mikit build --min` | 执行基本构建，并对 HTML、CSS、JS 进行压缩 |
| 仅压缩 CSS | `mikit build --mincss` | 执行基本构建，仅压缩 CSS |
| 字体子集化 | `mikit build --minfont` | 构建后按字体族提取字符并裁剪本地字体 |
| PNG 压缩 | `mikit build --png` | 构建后递归压缩输出目录中的 PNG；默认量化到最多 256 色，可配置为严格无损 |

**构建选项：**

- `-o, --output <output>`：输出目录（默认：`dist`）。构建前默认清空该输出目录；可通过 `mikit.build.cleanKeep` 保留指定目录，详见下文。
- `--min`：压缩 HTML、CSS、JS。
- `--minhtml`：仅压缩 HTML。
- `--mincss`：仅压缩 CSS。
- `--minjs`：仅压缩 JavaScript。
- `--autoprefixer`：为 CSS 添加浏览器前缀。
- `--png`：构建后对本次实际输出目录执行 PNG 压缩；默认使用 Imagine/pngquant 风格的 256 色量化，具体模式读取 `mikit.png`。
- `--minfont`：构建后开启字体子集化；如果 `mikit.font.pages` 非空，会在同一次处理中自动访问动态 URL。
- `--font-page <page>`：覆盖默认的 SHTML 自动扫描，指定相对构建输出目录的静态 HTML 页面或 glob，例如 `pages/*.html`、`**/*.html`。不传时会递归扫描 `wwwroot` 中所有非 `_` 开头的 `.shtml` 对应构建页面；它不用于填写动态 URL。
- `--font-manifest <directory>`：自定义字符清单 TXT 和报告的输出目录，相对项目根目录解析；不改变字体文件的输出位置。不传时，清单默认在 `dist/font/txt/*.txt`，报告在 `dist/font/txt/font-report.md`；使用 `--output custom-dist` 时，两者跟随到 `custom-dist/font/txt/`。例如项目为 `D:\site`，传入 `--font-manifest font-manifests` 后，清单和报告均写入 `D:\site\font-manifests`。自定义目录不能与构建输出目录、输出字体目录或原字体目录重叠。

#### 构建前清理与目录保留

在项目 `package.json > mikit.build.cleanKeep` 中选择清理方式。`mikit init` 默认生成 `"cleanKeep": []`；未配置或为空数组时，构建前清空整个输出目录。需要保留部分目录时，填写相对本次实际输出目录的目录路径：

```json
{
  "mikit": {
    "build": {
      "cleanKeep": ["font", "img/origin"]
    }
  }
}
```

此例在默认输出中保留 `dist/font` 和 `dist/img/origin`，清理其他旧内容，再正常构建。只保留 `img/origin` 时，`img` 下的其他旧文件和目录仍会被删除。使用 `mikit build --output custom-dist` 时，相同配置作用于 `custom-dist/font` 和 `custom-dist/img/origin`，无需在配置中加上输出目录前缀。上述名称仅为示例，可填写多个任意目录。

保留目录在本次 `mikit build` 中保持原样：不删除、不复制或覆盖 `wwwroot` 对应目录中的文件，也不编译或压缩这些文件。构建内的 `--minfont` 和 `--png` 同样跳过保留目录；字体扫描也不读取其中的 HTML、CSS 或脚本，动态字体采集会跳过映射到保留目录的页面。保留 `font/vendor` 这类字体子目录时，该子目录不参与字体清理和替换，其他字体照常处理。

配置项必须是非空的相对目录路径，支持 `/` 或 JSON 中转义后的 `\\`；不支持绝对路径、`..`、`*` 或 `?` 通配符，也不能指向文件。保留路径及其目录树不能含符号链接或 Windows 目录联接。不存在的目录允许配置；对应源码仍会跳过，不会从 `wwwroot` 创建该保留目录。配置和相关路径检查通过后才会清理输出。此配置只影响 `mikit build` 及其内置处理；独立执行 `mikit font`、`mikit png`、`mikit replace` 或 `mikit pack` 时仍按各自配置处理，串联这些命令的 npm 脚本也可能继续修改保留目录。

#### 构建作者注释

在项目 `package.json` 中配置原始作者：

```json
{
  "mikit": {
    "author": "项目作者(工号)"
  }
}
```

`mikit build` 或项目中的 `mbuild` 会在普通 CSS、JavaScript 和 Sass 编译生成的 CSS 头部加入作者注释。注释在压缩、Autoprefixer 和 Sass 编译完成后添加，同一次构建的全部文件使用相同的编译时间。

当项目 `mikit.author` 和全局 alias `author` 都存在时，项目作者写入 `Author`，全局作者写入 `Editor`。全局 alias 优先读取 `MIKIT_ALIAS_CONFIG`，未设置时从项目目录向上查找最近的 `mikit.alias.json`：

```css
/*
 * Author: 项目作者(工号)
 * Editor: 全局作者(工号)
 * Compile Date: YYYY-MM-DD HH:mm
 */
```

当项目 `mikit.author` 缺失或为空，但全局 `author` 存在时，全局作者写入 `Author`，并省略 `Editor`。当项目作者存在但全局配置未设置、文件不存在、JSON 格式错误或全局 `author` 为空时，只写项目 `Author`，并省略 `Editor`。只有项目作者和全局作者都不可用时，才不添加作者注释，并且每次构建只提醒一次。该功能只属于 `mikit build`，不会在 `mikit pack` 阶段重复添加。

### 3. 字体子集化

字体子集化读取**实际构建输出目录**中的 HTML、CSS 和 `font` 目录。默认输出是 `dist`；使用 `--output custom-dist` 时，字体输入和输出也改为 `custom-dist`，不是固定读取 `dist`。该功能默认关闭。

构建并处理字体：

```bash
mikit build --mincss --minfont
mikit build --output custom-dist --mincss --minfont
```

直接处理已有构建输出：

```bash
mikit font
mikit font --output custom-dist
```

默认字符清单位于 `dist/font/txt/*.txt`，报告位于 `dist/font/txt/font-report.md`。上述 `--output custom-dist` 示例改用 `custom-dist/font/txt/`，字体文件仍位于相应输出目录的 `font/` 中。

覆盖自动扫描页面，并自定义字符清单和报告目录：

```bash
mikit font --font-page "**/*.html" --font-manifest "font-manifests"
```

> `mikit font` 会处理已有构建输出。所有字体、字符清单和报告先在临时目录生成、验证，再一同发布；失败时保留原输出。成功后不保留长期备份，原始字体仍以 `wwwroot/font` 为准。

默认不再创建项目根目录的 `font/`。若已有旧目录，成功处理时会清理其中工具生成的旧报告及可识别的字体 TXT，保留目录本身和无关文件。显式传入 `--font-manifest font` 时仍将字符清单和报告写入根目录 `font/`。

#### 字体输入、映射和输出规则

- 构建输出中必须存在 `font` 目录，否则命令报错。CSS 从同一输出目录递归扫描 `**/*.css`（例如 `dist/css/`、`dist/scss/`），不读取源码 `.scss`。
- 字体位于输出目录的 `font` 中（可嵌套子目录），并且被 CSS 的本地 `url(...)` 引用 TTF、WOFF 或 WOFF2 格式时才进入计划。每个 URL 相对所在 CSS 或内联 `<style>` 的 HTML 文件解析；仅放入 `font` 而未被本地引用的文件会被清理。
- `@font-face` 的 `font-family` 用于把 CSS 字体族映射到实际字体文件；没有映射时回退到字体文件名。`font-family` 有多个候选值时，只使用列表中的第一个字体族。
- CSS 中的 HTTP/HTTPS 远程字体不做子集化。若输出目录的 `font` 中存在仅由远程 URL 引用的同名字体文件，会直接从构建输出移除；同名字体同时存在本地引用时按本地字体处理。
- 每个字体分别合并和去重字符，不会把所有字体共用一份字符清单。
- 只有“被 CSS 本地引用且提取到至少 1 个字符”的字体会保留：按字体相对路径生成 TXT，并为每个字体只生成和保留它在本地 CSS 中引用的 TTF、WOFF、WOFF2 格式；不会备份原始字体。只有 WOFF 引用时必须有原始 WOFF，即使同名字体的 TTF 存在也不会代替；缺少可用输入会在清理字体前报出具体路径。
- CSS 未引用或提取字符为 0 的字体都会从输出字体目录删除；零字符字体不生成 TXT、不调用 `pyftsubset`，并删除字符清单目录中的遗留同名 TXT。有效字体的 EOT、OTF、SVG 等非输出格式也会删除，因此字体处理完成后只保留有效字体在 CSS 中实际引用的格式。

#### 静态 HTML 提取规则

- 默认递归发现 `wwwroot/**/*.shtml`，排除任意目录下文件名以 `_` 开头的页面，再扫描它们在构建输出中的同路径 `.html`。例如 `wwwroot/index.shtml` 映射为 `dist/index.html`，`wwwroot/pages/list.shtml` 映射为 `dist/pages/list.html`；`wwwroot/include/_pop.shtml` 不会作为独立页面扫描。
- 不再要求专门维护 `font.shtml`。所有符合上述规则的 SHTML 页面都会纳入扫描；页面文字只有匹配到目标字体的 CSS `font-family`（包括继承）时，才会写入该字体的字符清单。
- 如果项目没有可发现的源 SHTML（例如只有构建输出），会递归扫描输出目录中的 `**/*.html`，并排除文件名以 `_` 开头的 HTML。
- `--font-page` 支持明确文件和 glob，例如 `index.html`、`pages/*.html`、`**/*.html`；传入后用于覆盖默认 SHTML 自动发现。指定模式没有匹配结果时，仍按兼容规则回退扫描输出目录根层的 `*.html`。匹配结果和动态 URL 映射出的本地 HTML 会去重后共同扫描。
- 静态 CSS 匹配是轻量实现，不是完整浏览器 CSS 引擎。当前支持标签、ID、class、后代选择器、子选择器、字体继承、规则顺序、选择器优先级、`!important` 和内联 `font-family`；不应依赖复杂属性选择器或兄弟选择器进行字体识别。
- 静态扫描会收集模板中直接写出的文字，包括 `v-if`、`v-else-if`、`v-else`、`v-show`、隐藏面板、未打开弹窗和 `<template>` 中的各状态文字。
- Vue 的 `{{ ... }}`、`v-text`、`v-html`、部分绑定属性及 `v-for` 会尝试从构建后页面的内联脚本和本地脚本中静态求出可见文字（包括已知条件分支），不把变量名直接当作字符。静态扫描不会运行整段页面脚本。
- 例如导航用 `v-for="item in navigation"` 显示 `{{ item.name }}` 和 `{{ item.hint }}`。如果 Vue 计算属性用 `map()` 和 `Object.assign({}, item, { isOpen, hint })` 合并普通对象，即使开放时间暂时无法确定，Mikit 仍可提取原数组中的固定名称和能解析出的提示文案，例如“3日解锁”和“敬请期待”。后面的同名字段会覆盖前面的值。只有以新建对象字面量为目标的合并支持这种静态提取。
- **点击或悬停后才显示的 Vue 弹窗**也可以静态提取。只要能从本地脚本或内联脚本确定 `v-for` 列表内容，并能追踪列表项如何赋给 Vue `data` 中的字段，就无需配置 `pages`。例如 `v-for="item in items"` 配合 `@click="detail = item"`，弹窗使用 `{{ detail.name }}` 时，Mikit 会按弹窗文字匹配的字体收集各项名称，未展示的字段不会一起收录。
- 也支持通过简单方法赋值，例如 `@click.prevent="open(item, $event.currentTarget)"` 调用 `open(row, trigger) { this.detail = row; }`。Mikit 不会实际触发事件。若文案来自接口、异步回调或复杂逻辑，请核对报告中的“动态文字风险”和字符清单。能通过 URL 直接展示的状态可加入 `pages`，其余已知漏字可按字体族填入 `familyExtraText`。
- 如果 `v-for` 无法解析出任何循环项，Mikit 会检查循环模板中使用本地字体的文字、子元素和伪元素，在报告的“动态文字风险”中标出对应位置。此时不会假设存在一条数据来采集文字。已确定为空的数组不会触发这项提示。
- `::before`、`::after` 的 `content` 文字也会提取，包括没有普通文本的空元素；按伪元素实际匹配的字体族、字重和样式归类。支持 CSS 字符串、转义、文字片段拼接、`attr()`（含字符串默认值）以及可解析的 `var()` 自定义属性、别名和继承。
- `content: attr(data-label, "默认")` 会读取宿主的 `data-label`；HTML 属性名不区分大小写。可静态求值的 Vue 属性绑定会收集已知分支，包括普通属性被移除后显示的默认文字；属性值为空字符串时不使用默认文字。继承的自定义属性中包含 `attr()` 时，读取定义该变量的元素属性。
- 无法确定的 `content` 表达式（例如计数器）会保留其中已知文字并提示伪元素风险；不能保证未知动态文字完整。`url()` 图片和 `/` 后的无障碍替代文字不作为显示字形收集。
- 默认 `asciiBaseline: "none"`：只保留页面确实提取到的字符和用户显式补字，不自动加入数字、ASCII 或其他保底字符。需要兼容未知数字、日期、英文状态时，可明确选择 `common` / `full`，或填写补字。

- 纯缩进、换行等格式化空白不算有效字符；普通文本内部的连续空白归一为一个空格。
- 静态页面不直接把 `script`、`style` 的源码或普通 HTML 属性值当作可见文字；受支持的 Vue 可见绑定和伪元素 `content` 引用的属性会按上述规则求值。

#### 动态页面字符配置

`--minfont` 是构建时开启字体处理的开关，`mikit font` 用于处理已有构建输出；两者都会自动读取当前项目 `package.json` 的 `mikit.font`。**动态 URL 只有写入 `mikit.font.pages` 才会访问**；`--font-page` 只控制静态 HTML 输入，不包含动态提取。

先按字体核对报告中的“采集详情”和对应的 TXT 字符清单。如果固定标题和各状态提示已由静态扫描覆盖，就无需为这些文字配置 `pages`。对于仅在接口返回或特定 URL 状态下出现、静态扫描无法确定的文字，可在 `pages` 中列出能显示这些文字的完整地址，或用 `familyExtraText` 按字体族补字。下面的示例域名需要替换为实际可访问的地址。

```json
{
  "mikit": {
    "font": {
      "pages": [
        "http://font-demo.example.test:8080/index.shtml?o=1",
        "http://font-demo.example.test:8080/index.shtml?o=2"
      ],
      "waitFor": "#app",
      "wait": 1000,
      "timeout": 15000,
      "browserExecutable": "",
      "asciiBaseline": "none",
      "dynamicTextPolicy": "warn",
      "globalExtraText": "",
      "familyExtraText": { "活动标题": "补充文案" },
      "generatedFamilyExtraText": {},
      "familyOptions": { "活动标题": { "asciiBaseline": "common" } }
    }
  }
}
```

| 字段 | 默认值 | 说明 |
|------|--------|------|
| `pages` | `[]` | 明确、有序的 HTTP/HTTPS URL 数组；空数组表示不启动浏览器，只做静态扫描。URL 不能包含用户名或密码。 |
| `waitFor` | `null` | 等待指定 CSS 选择器的元素进入 DOM（`attached`），不要求元素可见。 |
| `wait` | `1000` | `waitFor` 完成后额外等待的毫秒数，必须是非负整数。 |
| `timeout` | `15000` | 每页导航和 `waitFor` 的超时毫秒数，必须是正整数。 |
| `browserExecutable` | `null` | Chrome/Edge 可执行文件路径；相对路径按项目根目录解析。省略或空字符串表示自动查找。 |
| `asciiBaseline` | `"none"` | `none` 不补字；`common` 补常见数字及符号；`full` 补 ASCII 32–126。 |
| `globalExtraText` | `""` | 明确补给所有字体族的字符。 |
| `familyExtraText` | `{}` | 用户维护的补字，以 CSS 中的 `font-family` 为键。 |
| `generatedFamilyExtraText` | `{}` | AI Skill 维护的补字，按字体族合并去重；CLI 只读取，不会自动更新或清除配置。 |
| `familyOptions` | `{}` | 每个字体族覆盖 `asciiBaseline`，例如 `{ "活动标题": { "asciiBaseline": "common" } }`。 |
| `dynamicTextPolicy` | `"warn"` | 静态求值存在未知动态文案时警告并继续；`error` 则终止且不发布。 |

`mikit init` 默认生成 `pages`、`wait`、`timeout` 及上述补字和动态风险策略字段；`waitFor` 和 `browserExecutable` 需要时手动添加。

`familyExtraText` 保留用户配置；AI 在源码能够证明字体归属和变化数字等内容时，维护 `generatedFamilyExtraText`，并重新处理字体核对结果。两者会与采集文字合并去重。内容或字体归属不明确时，仍需补充信息；CLI 本身不会根据风险提示自动补字。旧项目是否迁移已有补字需单独检查，不能直接清空用户字段。

#### 动态提取边界和失败处理

- Mikit 只按数组顺序访问明确列出的 URL，不猜测 query 参数值，也不会自动点击按钮切换状态；需要采集多个状态时，应逐个列出 URL。
- URL 对应的本地服务必须提前启动，例如先运行 `mikit start --port 8080`；字体命令不会自动启动服务。
- 每页依次执行 `domcontentloaded → waitFor（如有）→ wait`，不使用 `networkidle`。
- 运行时读取 `document.body` 中的文本节点，以及元素 `::before`、`::after` 计算样式中的 `content` 文字；分别按文本父元素或伪元素计算后的第一个 `font-family`、字重和样式归类。隐藏 DOM 也会读取。
- 运行时忽略 `script`、`style`、`noscript`，不把 JavaScript 源码或任意 HTML 属性值当作文字；伪元素 `content: attr(...)` 引用的属性按生成内容规则解析。CSS 转义会解码，图片和无障碍替代文字不计入显示字形。
- 运行时采集仅覆盖各 URL 等待完成时的 DOM 状态和可解析的伪元素文字，不会自动遍历全部交互、接口返回或未来数值；仍无法确定的文字需补充可复现的页面状态或按字体族补字。
- `.shtml` URL 会映射到构建输出中的同路径 `.html` 作为静态补充；以 `/` 结尾的 URL 映射到 `index.html`。无法映射或本地文件不存在时会警告，动态 URL 本身仍会访问；但整个任务仍需至少找到一个静态 HTML 扫描页面。
- 任一页面导航、HTTP 主文档状态、等待或解析失败时，任务会在删除远程字体构建副本、写入清单和替换字体文件之前终止，避免生成只覆盖部分页面状态的字体包。

#### 页面错误日志规则

- 主页面返回 HTTP 4xx/5xx 时，该页面提取失败并终止字体任务。
- 图片、CSS、JavaScript、接口等非字体资源返回 HTTP 4xx/5xx 时不输出日志。
- 字体资源返回 HTTP 4xx/5xx 时输出状态码和完整 URL；相同“状态码 + URL”只输出一次。
- 其他 Vue/JavaScript `console.error` 仍会输出，便于发现页面逻辑错误。

#### 浏览器查找顺序

依次使用：`browserExecutable` 明确路径、`MIKIT_BROWSER_EXECUTABLE` 环境变量、系统常见 Chrome/Edge 安装位置。`browserExecutable: ""` 表示继续自动查找。

字体字符来自构建后的 HTML/CSS 及可静态确定的 Vue/JS 展示文案、显式补字和已配置页面的实际 DOM，不从未配置的动态状态猜字。成功处理有效字体后，终端会提示 Markdown 报告的完整路径。默认打开项目 `dist/font/txt/font-report.md`，完整字符清单在同目录的 `*.txt` 中。自定义构建输出目录时，两者跟随到 `<output>/font/txt/`；显式传入 `--font-manifest` 时，两者均使用指定目录，以终端提示的路径为准。报告替代原 `font-report.json`。

建议按以下顺序阅读：

1. **结果概览**：先看处理的字体数、输出文件数、总体积、静态与运行时页面数，以及动态风险、源字体缺字和未执行验证的数量。
2. **待处理事项**：优先处理“源字体缺字”和“动态文字风险”，再确认“数字覆盖待确认”和“未执行字体验证”。源字体缺字会列出实际字符及 Unicode 码点，需要更换字体或配置回退字体；补字配置无法增加原字体没有的字形。动态风险会标明页面、字体族、表达式或依赖，便于定位未确定的文案。未执行验证不能视为验证通过。
3. **字体明细**：按字体族核对字符总数、静态采集、运行时新增、配置新增、实际生效的 ASCII 策略和验证结果。点击字符清单查看完整 TXT；逐字体还会展示字符预览、实际输出格式、字体文件、同格式体积及减少比例。原同格式文件不存在时会标注“无法比较”。
4. **扫描来源与覆盖边界**：核对静态页面和运行时页面列表。未配置 `pages` 时不会执行浏览器 DOM 采集；配置后也只覆盖本次实际采集的 DOM 状态。接口返回、用户输入、异步更新和其他交互状态仍需确认，没有告警不代表全部运行时状态都已覆盖。

报告中的 **元素位置** 对应构建 HTML 的模板结构，帮助找到动态风险或数字绑定；`nth-of-type` 表示同级同标签的位置，循环实例共用模板位置，不代表某个运行时实例。**页面状态参数** 列出源码识别到的 URL 参数、取值、字体影响及是否已写入配置；仅在发现参数时出现。发现参数不代表漏字，已配置不代表已成功采集。只有参数影响所需本地字体文案时，才补充真实状态 URL；不需要为仅影响系统字体的状态额外采集。

“数字覆盖待确认”仅在字体存在动态文字绑定且字符清单仍缺少部分 `0–9` 时提示。尚未采集的数字不等于源字体缺字，也不能单独证明页面已经缺字。默认 `asciiBaseline: "none"` 不会根据提示自动补数字。

先确认运行时文案是否可能出现提示的数字。若需要补字，在项目 `package.json > mikit.font` 中按 CSS 字体族配置 `"familyExtraText": { "活动标题": "23" }`（示例仅补运行时需要的字符）；也可以显式配置 `"familyOptions": { "活动标题": { "asciiBaseline": "common" } }`，或为需采集的状态补充 `pages`。随后重新执行字体处理，核对报告与实际页面。报告、字符清单和字体结果一起写入本地输出；字体生成、验证或写入失败时保留上次结果。这不包含 `mikit publish` 的远端上传。全部字体跳过但仍有本地字体动态文字风险时，仍生成报告供核对；没有有效字体且没有此类风险时，不生成报告，并清理过期报告。

## 核心功能

### 1. SSI (Server Side Includes) 支持
自动处理 SSI 指令，包括：
- `<!--#include virtual="path" -->`
- `<!--#include file="path" -->`

开发服务（`mikit start` / `mikit serve`）和构建（`mikit build`）使用相同的 include 写法：`<!--` 与 `#` 必须紧贴，`#` 与 `include` 之间允许空白。打包（`mikit pack`）转换 `virtual` 引用时也遵循这一空格规则。需要临时停用某个引用时，在 `<!--` 与 `#` 之间加一个空格：

```html
<!--#include virtual="include/_popsm.shtml" -->
<!--# include virtual="include/_popsm.shtml" -->
<!-- #include virtual="include/_popsm.shtml" -->
```

前两行会读取并展开文件；第三行按普通 HTML 注释处理，不读取文件。`<!-- # include ... -->` 和 `<!--include ... -->` 也按普通注释处理。停用写法在开发服务、未压缩 HTML 的构建结果和打包结果中原样保留；启用 HTML 压缩时，可能随普通注释一起删除，但不会展开引用内容。

路径是否以 `/` 开头只影响文件定位，不用于停用 SSI：以 `/` 开头时从当前项目 `wwwroot` 根目录解析；相对路径从包含它的页面或 include 文件所在目录解析。

### 2. SCSS 编译
- 自动将 SCSS 文件编译为 CSS
- 支持 `_` 前缀的部分文件（不会单独编译）
- 支持嵌套导入和变量

### 3. 热更新
- `mikit start` 根据页面访问按需开启源码监听。服务启动后，各项目地址可以正常访问；访问实际存在的 HTML/SHTML 开发页面，或带 `index.html` / `index.shtml` 的目录时，会开启对应 `wwwroot` 的监听。本机、其他电脑和手机访问的行为相同。
- 开发页面会注入项目级轮询脚本，每秒查询当前项目的更新状态并续期监听。同一个源码目录的多个别名、页面和设备共用一份监听。
- CSS 变更优先刷新对应样式表；HTML、JavaScript 等其他文件变更时刷新页面。
- 不同源码目录之间的更新相互隔离；多个别名指向同一源码目录时，这些页面会一起收到更新。
- 所有页面停止心跳后，空闲满 5 分钟释放源码监听，每 30 秒检查一次，通常约 5～5.5 分钟完成。关闭浏览器不会立即释放；只要仍有页面或设备发送心跳，就继续保留监听。后台标签页可能继续轮询，也可能被浏览器暂停。
- 页面从休眠或断网中恢复后会重新登记；如果监听已释放并重新创建，页面会自动整页刷新，补上未监听期间的变化。回到可见状态时也会检查更新。
- `/dist` 会跳转到 `/dist/`；构建预览不注入热更新、不登记也不续期源码监听。单独请求图片、CSS、JavaScript、无首页的目录列表或不存在的页面也不会登记。
- 自动发现项目仍会监听扫描规则所需的目录层级，用于识别新增、删除的项目，不会因此递归监听所有项目的源码内容。服务本身仍有基础内存占用；释放源码监听可减少资源占用，但 Node.js 垃圾回收和操作系统不保证进程内存立即下降，也没有固定下降时间。

### 4. 构建优化
- 可选压缩 HTML、CSS、JavaScript。
- 可选通过 autoprefixer 添加 CSS 前缀。
- SCSS 中 `_` 前缀文件作为 partial，不单独输出；`include` 目录中 `_` 前缀文件不会直接复制到构建目录。
- 可在构建完成后继续执行字体子集化和 PNG 压缩；PNG 默认量化到最多 256 色，也可切换为严格无损。

### 5. 子域名匹配机制
- 支持通过子域名访问不同项目
- 默认使用项目文件夹名称生成子域名，例如 `project-a` 对应 `project-a.y.bindyy.cn`
- 多项目模式下，多个项目共用同一个服务端口
- 可通过 `--domain` 选项自定义域名

**使用方法：**
1. 确保访问域名能解析到本机 `127.0.0.1`。
   - 如果有通配 DNS，可以配置 `*.y.bindyy.cn -> 127.0.0.1`。
   - 如果使用 hosts 文件，需要逐个添加项目子域名，例如：`127.0.0.1 project-a.y.bindyy.cn`。
2. 在项目上级目录启动服务器：`mikit start --port 8080 --root .`
3. 通过 `http://项目文件夹名.y.bindyy.cn:端口` 访问项目。

**示例：**
- 项目目录：`test-mikit-cli`
- 访问 URL：`http://test-mikit-cli.y.bindyy.cn:8080`

**自定义域名示例：**
```bash
mikit start --port 8080 --root . --domain test.local
```

访问 URL：
```text
http://test-mikit-cli.test.local:8080
```

## 构建后处理命令

以下五个命令从当前项目的 `package.json` 顶层 `mikit` 字段读取配置：

```bash
mikit png
mikit replace
mikit pack
mikit publish
mikit sync-svn
```

配置到项目的 `scripts` 后，也可以执行：

```bash
npm run png
npm run replace
npm run pack
npm run publish:assets
npm run sync:svn
```

五个命令都会直接执行实际操作，不提供预览或 `dry-run` 模式。

完整配置示例：

```json
{
  "scripts": {
    "mbuild": "mikit build --mincss",
    "mbuild:font": "mikit build --mincss --minfont",
    "png": "mikit png",
    "replace": "mikit replace",
    "replace:dev": "set NODE_ENV=development &&  npm run replace",
    "replace:build": "set NODE_ENV=production &&  npm run replace",
    "dev": "npm run mbuild  && npm run replace:dev",
    "build": "npm run mbuild  && npm run replace:build",
    "pack": "mikit pack",
    "publish:assets": "mikit publish",
    "sync:svn": "mikit sync-svn",
    "dev:svn": "npm run dev && npm run sync:svn",
    "build:svn": "npm run build && npm run sync:svn"
  },
  "mikit": {
    "author": "项目作者(工号)",
    "build": {
      "cleanKeep": []
    },
    "replace": {
      "root": "dist",
      "include": ["**/*.css"],
      "rules": [
        {
          "disabled": false,
          "include": ["**/*.css"],
          "from": "../img/",
          "to": "https://img9.99.com/my/activity/example/"
        },
        {
          "from": "../img/origin/",
          "to": "https://image.99.com/my/activity/2026/08/hks/origin/"
        },
        {
          "from": "../img/",
          "to": "https://img9.99.com/my/activity/2026/08/hks/"
        },
        {
          "from": "../../font/",
          "to": {
            "development": "https://wjdown.99.com/games/my/2026/hks/font/",
            "production": "https://myvideo.99.com/games/my/2026/hks/font/"
          }
        },
        {
          "from": "../font/",
          "to": {
            "development": "https://wjdown.99.com/games/my/2026/hks/font/",
            "production": "https://myvideo.99.com/games/my/2026/hks/font/"
          }
        },
        { "from": "?#font-spider", "to": "" },
        {
          "from": "wjdown.99.com",
          "to": "myvideo.99.com",
          "env": "production"
        }
      ]
    },
    "pack": {
      "source": "wwwroot",
      "dist": "dist",
      "output": "packed",
      "pageDirs": [".", "include"],
      "assetDirs": ["js", "css"],
      "excludePages": ["*font*.shtml"]
    },
    "publish": {
      "apiUrl": "http://172.24.143.126:8051",
      "remoteDir": "",
      "cdnRoot": "",
      "targets": {}
    },
    "syncSvn": {
      "source": "dist/css",
      "targets": [
        "F:\\SVN\\【简体魔域】\\public\\2026\\08\\hks\\view\\css",
        "F:\\SVN\\【简体魔域】\\public\\2026\\08\\hks-h5\\view\\css"
      ],
      "files": ["*"]
    },
    "png": {
      "root": "dist",
      "mode": "quantize",
      "colors": 256,
      "level": "balanced",
      "exclude": []
    },
    "font": {
      "pages": [],
      "waitFor": null,
      "wait": 1000,
      "timeout": 15000,
      "browserExecutable": "",
      "asciiBaseline": "none",
      "dynamicTextPolicy": "warn",
      "globalExtraText": "",
      "familyExtraText": { "活动标题": "补充文案" },
      "generatedFamilyExtraText": {},
      "familyOptions": { "活动标题": { "asciiBaseline": "common" } }
    }
  }
}
```

上面的 `font` 展示了全部受支持字段；`mikit init` 默认不会生成 `waitFor` 和 `browserExecutable`。

### `mikit replace`

- 顶层 `include` 选择 `root` 下要处理的文件；未配置时默认 `["**/*.css"]`，已有项目明确配置的 CSS-only 范围不会自动扩大。要处理 `.html`、`.shtml`、`.js` 或 `.vue` 等文本文件，须在顶层显式加入对应 glob。命中的文件必须是有效的 UTF-8 文本，命中二进制文件会报错；替换会原地修改构建输出。
- 每条规则可配置自己的 `include`，仅作用于顶层和规则级范围的交集；省略规则级 `include` 时，使用整个顶层范围。规则按数组顺序执行。
- `from` 使用普通字符串全量替换，不需要编写正则表达式。
- `to` 可以是字符串，也可以是环境对象；优先读取当前 `NODE_ENV`，没有对应项时使用 `default`。
- 规则配置 `disabled: true` 时会直接跳过；删除 `disabled` 或改为 `false` 后才会参与替换。`env` 只在对应环境执行，也可以配置成环境名称数组。
- 下列情况会跳过：规则设置了 `disabled: true`、规则的 `env` 与当前环境不一致、文件未命中顶层或规则级 `include`，或执行全部有效规则后文件内容没有变化。

例如 CSS 中是 `../img/`，SHTML 中是 `img/`，需分别限定规则：

```json
"replace": {
  "root": "dist",
  "include": ["**/*.css", "**/*.shtml"],
  "rules": [
    { "include": ["**/*.css"], "from": "../img/", "to": "https://assets.example.test/img/" },
    { "include": ["**/*.shtml"], "from": "img/", "to": "https://assets.example.test/img/" }
  ]
}
```

如需 HTML、JS 或 Vue，同样在顶层加入 `"**/*.html"`、`"**/*.js"` 或 `"**/*.vue"`，再按实际路径配置对应规则。仅添加规则级范围不会扩大顶层选中的文件。

### `mikit pack`

- 从 `pageDirs` 复制直接位于目录中的 `.shtml` 文件。
- 将 `<!--#include virtual="include/_rule.shtml"-->` 转成 `<?#template "_rule.shtml" .?>`。
- 从 `dist` 递归复制 `assetDirs` 中的资源目录到 `output`。
- 每次打包前会清空整个 `output` 目录，再重新生成本次包，避免上一版残留文件。
- 清理前会先校验所有页面目录和资源目录；配置错误时保留旧包。
- `output` 必须是项目内的独立目录，不能是项目根目录，不能与 `source`/`dist` 重叠，也不能位于 `.git`、`.svn` 或 `node_modules` 中。


### `mikit publish`（可选：资源上传与 CDN 刷新）

此节对应包含 `publish` 命令的版本。本仓库新增实现尚未发布到 npm；升级后先执行 `mikit publish --help`，确认已安装版本支持后再使用，不能仅凭版本号或 npm 的 `latest` 标签判断。

发布前先准备好要上传的构建结果；该命令不会构建、压缩或修改本地资源。它会递归上传所选目录的所有文件（包括字体目录内的字符清单和报告），覆盖远端同路径文件，核对上传结果后提交 CDN 目录刷新。请只选择实际需要上传的资源目录。

在项目 `package.json` 中合并以下配置。发布服务默认使用部门地址，无须每个项目重新填写。确认活动的完整 FTP 上传目录及资源映射即可；下例目录仅为格式示例，请替换为实际目录，不从 CDN 地址推测 FTP 路径。已有项目首次配置发布时，在 `scripts` 中补上 `"publish:assets": "mikit publish"`。保留已有的同名命令和其他条目，所有分组共用一个入口，无需创建独立脚本文件。

```json
{
  "mikit": {
    "publish": {
      "remoteDir": "/my/2026/11/novice",
      "targets": {
        "font": [{ "source": "dist/font", "dest": "font" }],
        "images": [{ "source": "dist/img", "dest": "img" }, { "source": "dist/pic", "dest": "pic" }],
        "media": [{ "source": "dist/media", "dest": "media" }]
      }
    }
  }
}
```

- `apiUrl`（可选）：部门默认地址为 `http://172.24.143.126:8051`，省略或留空均使用该地址；仅测试或使用其他服务时覆盖。自定义值为 HTTP(S) 根地址，仅协议、主机和可选端口，不附带 API 路径、账号、查询参数或 fragment。接口由服务端校验来源 IP 白名单，无须填写 FTP 账号或令牌。
- `remoteDir`：完整 FTP 活动目录，例如 `/my/2026/11/novice`，使用正斜杠，不包含 `.` / `..` 片段。不要求额外配置活动简称、基础目录或日期。
- `cdnRoot`（可选）：明确指定完整 HTTP(S) CDN 活动根地址时使用，必须以 `/` 结尾，不包含账号、查询参数或 fragment；它会覆盖自动识别和已保存的 CDN 地址。
- `targets`：分组名可自定义，每组为一项或多项 `{source, dest}` 映射；删除不需要的组，所有被选中的源目录必须存在且包含文件。`source` 是项目内相对目录，`dest` 是活动目录下非空的相对目录，使用正斜杠。
- 不允许项目根目录、项目外路径、符号链接或 junction；扫描路径任意层级出现 `.git`、`.svn`、`node_modules`（大小写不敏感）都会拒绝整批发布，不会静默跳过。远端映射冲突也会在上传前报错。

`cdnRoot` 省略或留空时，先复用当前 API 和 FTP 活动目录对应的已保存 CDN 选择；没有记录则读取部门 `/app/v1/cdn/project-profiles` 映射，根据 FTP 目录前缀和 `wwwroot` 页面及 SSI 引用中的项目名称、官方脚本等证据识别项目。普通资源域名只作为辅助证据。映射会整组校验，读取失败、映射无效或项目身份冲突均停止，不会上传。只有映射有效但没有匹配项目时才使用 `https://wjdown.99.com/games/` 公共 CDN，并提醒核对适用性。识别得到的 CDN 基础地址后追加完整 FTP 目录，再追加各组的 `dest`，形成刷新目录。

首次上传核对成功后保存 CDN 选择；即使刷新提交失败也保留。后续发布复用此地址，部门映射改变不会自动切换已有活动，映射服务临时不可用也不影响复用。改变 API 或 FTP 目录时重新识别；如需明确更换 CDN，可设置 `cdnRoot`。命令不会自动改写项目的 `package.json`。

让 AI 配置发布时，它应先检查已有配置、识别可用信息，再询问“活动的 FTP 上传目录是什么？”并给出格式示例；对检测到的资源提出如 `dist/font → font/` 的映射建议供确认。仅在无法确定 CDN 时，再询问“活动通过哪个网址访问？也可以贴一个现有资源的完整网址”，不要求用户理解内部字段名。只配置不代表允许上传。

在项目根目录按需执行其中一条：

```bash
mikit publish font
mikit publish images media
mikit publish
```

最后一条会发布**全部已配置分组**。使用默认 npm 入口时，`npm run publish:assets -- font` 只发布字体，`npm run publish:assets -- images media` 发布指定的两个组。已配置并确认目标时，也可以让 AI “发布字体”或“发布图片和媒体”，缺少活动目录或资源映射时先补齐。

单文件上限 100 MiB，总计上限 500 MiB / 1000 个文件，扫描条目最多 5000；压缩包必须小于 199 MB，完整上传请求小于 200 MB，刷新目录最多 20 个。超过限制会在联网前拒绝；按实际资源拆分分组后分别发布。

项目 `config/mikit-publish.record.json` 保留最近尝试和最近一次确认成功的发布摘要、任务 ID 与错误，以及上传核对成功后确定的 CDN 选择。摘要包含文件数量和总字节数，不保存逐文件清单。命令不会自动重试：

- **本地预检失败**：尚未上传，按错误修正配置或目录后重试。
- **上传失败或结果未知**：未提交刷新；先查原上传任务及记录，避免重复上传。
- **上传已核对、刷新未确认**：文件已上传，先查原刷新任务，不要为重试刷新而重复上传。
- **刷新已提交**：仅表示已提交 CDN 刷新，实际生效需另行验证。
- **外部操作后记录保存失败**：保留终端任务 ID，先查服务端结果，不要直接重新发布。锁冲突时先确认是否仍有发布进程，勿直接删除锁。

### `mikit png`

递归扫描 `mikit.png.root` 下扩展名为 `.png` 的文件（扩展名大小写不敏感），并且只有输出确实更小时才覆盖原文件。默认使用与 Imagine 相同的 pngquant 调用方式，把图片量化到最多 256 色；这是有损压缩，通常能比严格无损明显缩小体积，但不保证逐像素一致，也不保证完整保留 PNG 非关键元数据。

默认配置：

```json
"png": {
  "root": "dist",
  "mode": "quantize",
  "colors": 256,
  "level": "balanced",
  "exclude": [
    "img/no-compress.png",
    "img/original/**",
    "**/sprite-*.png"
  ]
}
```

- `root`：独立执行 `mikit png` 时的扫描目录，默认是 `dist`。
- `exclude`：相对 `root` 的 glob 数组，可排除单张图片、目录或文件名模式；建议统一使用 `/`。
- `mode`：压缩模式；省略时默认是 `quantize`。
  - `quantize`：默认模式，使用 pngquant 颜色量化，效果对应 Imagine 的 PNG“色彩”设置，属于有损压缩。
  - `lossless`：完整保留原有严格无损模式，解码后的像素保持一致，并保留原有非主动剥离元数据的行为。
- `colors`：仅用于 `quantize`，必须是 `2` 到 `256` 的整数，默认 `256`。数值越低通常压缩越强，但颜色损失、渐变色带和透明边缘变化也可能更明显。
- `level`：仅用于 `lossless`，控制尝试的无损算法范围和耗时，不是画质参数：
  - `fast`：尝试较少的过滤方案，速度最快，文件通常稍大。
  - `balanced`：默认无损等级，在耗时与体积之间取平衡。
  - `max`：尝试全部受支持的过滤方案，耗时最高，但不保证每张图都比 `balanced` 更小。

切换为原有严格无损模式：

```json
"png": {
  "root": "dist",
  "mode": "lossless",
  "level": "max",
  "exclude": []
}
```

独立压缩已有构建目录：

```powershell
mikit png
```

构建完成后压缩 PNG：

```powershell
mikit build --output custom-dist --png
```

`build --png` 会使用本次构建的实际输出目录（例如上面的 `custom-dist`），而不是 `mikit.png.root`；`mode`、`colors`、`level` 和 `exclude` 仍读取 `mikit.png`。如果缺少配置、目录不存在或某张 PNG 无法解析，命令会输出包含相对图片路径的错误并以非零状态退出。

与 Imagine / TinyPNG 的关系：默认 `quantize` 直接使用 Imagine 同类的 pngquant 颜色量化思路，体积通常会比原有严格无损模式小很多，效果也更接近 TinyPNG 一类有损压缩服务，但具体输出和压缩率不保证完全相同。需要逐像素一致时应显式使用 `mode: "lossless"`；此时 `fast`、`balanced`、`max` 只影响无损算法尝试范围，不会降低画质。

### `mikit sync-svn`

- `targets` 接受一个或多个 SVN CSS 目录，同一套 `source` 和 `files` 会同步到每个目录。
- 旧项目仍可使用单字符串 `target`；`target` 和 `targets` 不能同时配置。
- 所有目标目录会在复制前统一校验；任一目录不存在时，不会向其他目录复制。
- 重复目标目录会按解析后的绝对路径去重。
- `files: ["*"]` 或 `files: ["*.css"]` 表示同步 `source` 目录第一层的全部 CSS。
- 支持 `style*.css`、`phone.css` 等通配或明确文件名，多个规则可组合。
- 无论通配符如何配置，都不会同步非 CSS 文件。
- 内容相同的目标文件会跳过；复制后使用 SHA-256 校验。
- 命令输出中的更新数和跳过数是所有目标目录的累计值。
- 目标必须是已经存在的 SVN 工作副本目录。命令只复制 CSS，不执行 `svn add`、`svn commit` 或删除操作。

旧版单目录配置仍然有效：

```json
"syncSvn": {
  "source": "dist/css",
  "target": "F:\\SVN\\【简体魔域】\\public\\2026\\08\\hks\\view\\css",
  "files": ["*"]
}
```

## 项目结构

推荐的项目结构：
```
project/
├── wwwroot/
│   ├── css/            # CSS/SCSS 文件
│   │   ├── _reset.scss  # 部分文件（带 _ 前缀）
│   │   └── index.scss   # 主 SCSS 文件
│   ├── js/             # JavaScript 文件
│   ├── img/            # 图片文件
│   ├── include/        # SSI 包含文件
│   └── index.shtml      # 页面文件（支持 SSI）
└── package.json        # 项目配置
```

## 配置示例

### package.json 示例
```json
{
  "name": "test-project",
  "version": "1.0.0",
  "scripts": {
    "start": "mikit start --port 8084",
    "build": "mikit build",
    "build:minify": "mikit build --min",
    "build:minify-css": "mikit build --mincss"
  },
  "mikit": {
    "author": "项目作者(工号)",
    "build": { "cleanKeep": [] }
  },
  "devDependencies": {
    "mikit-cli": "file:../mikit-cli"
  }
}
```

## 常见问题

### 1. 端口被占用

如果开发服务器端口被占用，可指定其他端口：

```bash
mikit start --port 8085
```

如果提示 LiveReload 的 35730 端口已占用，Mikit 会尝试复用已有服务；当前页面刷新主要依赖同一开发服务器上的 `/hot-update-status`。

### 2. 热更新不生效

依次检查：

- 当前访问的是 `wwwroot` 开发页面，而不是不注入热更新脚本的 `/dist/`。
- 页面源码中存在 `id="mikit-hot-reload"` 的脚本。
- 浏览器能请求当前域名下的 `/hot-update-status?project=...`。
- 子域名与 alias/自动扫描出的项目 ID 一致，文件确实位于该项目的 `wwwroot`。
- 启动后未访问源码页面时，没有对应源码监听属于正常行为；先打开实际存在的 HTML/SHTML 页面再修改源码。
- 若页面长时间休眠或断网，恢复后等待状态请求成功；监听重新创建时应自动整页刷新。关闭页面后需等最后一次心跳后约 5～5.5 分钟才会释放，其他页面持续心跳时不会释放。
- 终端是否输出了文件变化和热更新通知日志。

### 3. SCSS 编译错误

检查 SCSS 语法、导入路径、变量和嵌套关系。构建时的错误会显示源文件路径。

`mikit start` 会在浏览器请求对应 CSS 时即时编译 SCSS。编译失败后，终端优先输出 `[mikit start] Sass 编译错误`、实际出错的源文件路径及行列号，并显示该行代码和指示位置；即使错误发生在导入的 `_` 部分文件中，也应先查看所指向的源文件，而不是只看入口 SCSS。关键帧 mixin 的内容展开错误（例如将 `from` 误写为 `form`）会指向错误的选择器行。修复源码后重新请求或刷新页面即可再次编译。

`[mikit start] Sass 弃用警告` 会与编译错误分别标识；例如 `[slash-div]` 提示旧式 `/` 除法，不等于本次编译失败的原因。若两者同时出现，先处理编译错误，再按需处理弃用警告。

### 4. 找不到 `pyftsubset`

确认已经执行：

```powershell
py -m pip install fonttools
# 仅当 CSS 引用了 WOFF2 时：
py -m pip install brotli
pyftsubset --help
```

如果安装成功但命令仍找不到，请将 Python 的 Scripts 目录加入 `PATH`，重新打开终端后再验证。

### 5. 动态文字没有进入字符清单

检查以下项目：

- 命令包含 `--minfont`，或使用的是独立命令 `mikit font`。
- Vue 弹窗使用固定列表时，先核对事件赋值和弹窗显示的字段。若需浏览器采集，请将能直接展示目标状态的 URL 写入 `package.json > mikit.font.pages`，`--font-page` 仅用于指定静态页面。
- 本地服务已启动，URL 能在 Chrome/Edge 中访问。
- 页面需要的状态 URL 已逐个列出；Mikit 不自动猜参数或点击按钮。
- 如果数据异步渲染，配置正确的 `waitFor` 和足够的 `wait`。
- 页面文字最终使用的第一个计算字体族，能映射到待处理的本地字体。

### 6. 动态页面出现 404 时为什么没有日志

非字体图片、CSS、JavaScript、接口等资源的 HTTP 错误会被静默忽略；字体资源的 4xx/5xx 会输出状态码和完整 URL。主页面本身返回 4xx/5xx 会使字体任务失败。

## 高级功能

### 1. 自定义构建配置
可以在 `package.json` 中配置构建选项，例如：
```json
"scripts": {
  "build:prod": "mikit build --min --autoprefixer"
}
```

### 2. 多环境构建
为不同环境创建不同的构建命令：
```json
"scripts": {
  "build:dev": "mikit build",
  "build:staging": "mikit build --mincss",
  "build:prod": "mikit build --min --autoprefixer"
}
```

## 总结

Mikit-CLI 提供了一套完整的静态网站开发和构建工具链，支持现代前端开发工作流。通过简单的命令行操作，可以实现从开发到构建的全流程管理，提高开发效率和项目质量。
