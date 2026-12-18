# Snag 协议 v1

本文是 Snag 服务的唯一约定。后端（`worker/`）和所有客户端都按本文实现。别的技术栈（Unity、原生 App、小程序……）要接入，只看本文就够了。

- **Snag**（中文叫**批注**）：一条记录。玩的时候看到瑕疵，记下现象（文字）、截图、截图上的圈画，以及那一刻的现场。
- **项目**（project）：一个应用。用短名（slug）区分：小写字母、数字、`-`，最长 63 个字符，例如 `demo`。
- **编号**（id）：每个项目从 1 开始，各自编号。说「demo 的批注 #12」。

## 1. 地址和身份

基地址：`https://snag.example.com/snag/api/v1`

| 身份 | 怎么证明 | 能做什么 |
| --- | --- | --- |
| 匿名（玩家） | 什么都不带 | 往**公开项目**发批注（有限流），看自己发过的批注（不含回复） |
| 可信（维护者、Agent、dev server） | `Authorization: Bearer <SNAG_TOKEN>` | 全部接口；往任何项目发批注，没有限流；第一次往一个新项目发批注时，项目就建好了 |

- 公开项目在后端的配置里列出（`wrangler.jsonc` 的 `vars.PUBLIC_PROJECTS`）。向未列出的项目匿名提交时，服务返回 `403 project`。玩家 ID 仅用于筛选记录，不能验证身份。
- 令牌不能放进发给玩家的前端代码。dev 下由 dev server 代为加上（见 [Vite 插件](../README.md#vite-插件)）。
- 跨域：所有接口都回 `Access-Control-Allow-Origin: *`，允许 `Authorization`、`Content-Type` 头。不用 Cookie。

## 2. 接口

| 方法 | 路径 | 身份 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/projects` | 可信 | 所有项目：`{ items: [{ project, next, open, total }] }` |
| `GET` | `/projects/{p}/config` | 匿名 | 客户端的规则：`{ project, public, nick, maxImage }`。`nick`：匿名发批注时必须填昵称（默认 `false`，项目配置 `{ "nick": true }` 时才是 `true`） |
| `POST` | `/projects/{p}/snags` | 匿名或可信 | 发一条批注（§3）→ `201 { project, id }` |
| `GET` | `/projects/{p}/snags?author={玩家 id}` | 匿名 | 这个玩家自己最近 20 条：`{ items: [{ id, status, text, created }] }` |
| `GET` | `/projects/{p}/snags` | 可信 | 全部（新的在前）：`{ project, next, open, items: [摘要] }`。`?status=open` 只要待跟进的 |
| `GET` | `/projects/{p}/snags/{n}` | 可信 | 一条批注的全部内容（§4） |
| `GET` | `/projects/{p}/snags/{n}/files/{文件名}` | 可信 | 截图：`shot.jpg`、`clean.jpg`（或 `.png`、`.webp`） |
| `POST` | `/projects/{p}/snags/{n}/replies` | 可信 | 回复和改状态：`{ text?, status?, by? }` → `{ project, id, status }`。`text` 和 `status` 至少有一个 |

摘要（列表的一行）：`{ id, status, text, headline, created, source, shot, nick, author, country, replies, reply }`。`text`、`reply`（最新的一条回复）只留前 200 个字；`shot` 是有没有截图（`true` / `false`）；`replies` 是回复的条数。

## 3. 发批注

`POST /projects/{p}/snags`，`multipart/form-data`：

| 字段 | 类型 | 必须 | 内容 |
| --- | --- | --- | --- |
| `snag` | 文本（JSON） | 是 | 下表 |
| `shot` | 文件（`image/jpeg`、`image/png`、`image/webp`） | 否 | 截图，带圈画 |
| `clean` | 文件（同上） | 否 | 同一张截图，没有圈画。只在有 `shot`、也有圈画时发 |

`snag` 里客户端写的键（都可以省略，但 `text` 和 `marks` 不能都是空的）：

| 键 | 内容 |
| --- | --- |
| `text` | 现象：玩家写的文字。最多 4000 个字 |
| `marks` | 圈画，最多 200 个（§5） |
| `headline` | 一行现场摘要，给列表和批注页看，例如 `09:00 · 步行 · 第 4 关`。最多 200 个字 |
| `source` | `dev`（开发中）或 `prod`（发布版）。别的值也可以，例如 `test` |
| `author` | `{ id, nick }`：玩家 id（浏览器里随机生成，8–64 个 `[A-Za-z0-9_-]`）和昵称（最多 40 个字）。可信请求可以不带 |
| `opened` | 按下批注键的时刻：`{ real: Unix 秒, perf: 毫秒 }` |
| `image` | 截图：`{ w, h, scale, ui }`。`w`、`h` 是逻辑尺寸（网页是 CSS px），图片像素 = 逻辑尺寸 × `scale`。圈画的坐标都是逻辑尺寸。`ui`：截图里有没有界面 |
| `screen` | 截图上的命名点：`{ 名称: [[x, y], …] }`，例如玩家的脚、腰、头 |
| `page` | 运行环境：网页是 `{ url, ua, size: [w, h], dpr, … }`，别的客户端写自己的（`platform`、`device`……） |
| `frames` | 截图前最近一段的帧：`{ n, fps, avg_ms, max_ms }` |
| `log` | 最近的控制台 error / warn：`[{ real, level, text }]` |
| `errors` | 应用自己记下的错误：`[{ where, message, count, stack }]` |
| `code` | 运行的代码：`{ repo?, branch, commit, dirty: [文件], built? }` |
| `repro` | 回到这个画面的地址：`[{ label, href }]`。`href` 相对于 `page.url` |
| `app` | 应用自己的现场，内容随意（游戏时间、玩家状态、镜头……）。后端不检查 |
| `client` | 客户端：`{ name, version }`，例如 `{ name: "snag-kit-web", version: "0.1.0" }` |

- 后端自己写的键（§4 里标了「后端」的）客户端写了也会被覆盖。
- 去掉截图后，`snag` 的 JSON 最多 1.5 MB；一张图最多 6 MB；整个请求最多 16 MB。
- 截图建议：长边最多 2560 px，JPEG 质量 0.85。1600×900 一张约 230 KB。

## 4. 存下来的批注

`GET /projects/{p}/snags/{n}` 返回 §3 的全部键，再加上：

| 键 | 来源 | 内容 |
| --- | --- | --- |
| `schema` | 后端 | `1` |
| `project`、`id` | 后端 | 项目、编号 |
| `status` | 后端 | `open`（待跟进）或 `done`（已跟进） |
| `created`、`real` | 后端 | 收到的时刻：北京时间文本 `YYYY-MM-DD HH:MM:SS`、Unix 秒 |
| `shot`、`clean` | 后端 | 文件名（`files/` 下面），没有时为 `null` |
| `trusted` | 后端 | 可信请求发的为 `true` |
| `country` | 后端 | 匿名请求：Cloudflare 给的国家代码 |
| `replies` | 后端 | `[{ at, by, text, status }]`：`status` 是这条回复之后的状态 |

## 5. 圈画

每个圈画：

| 键 | 内容 |
| --- | --- |
| `tool` | `pen`（笔）、`arrow`（箭头）、`box`（框）、`ring`（圈） |
| `color`、`color_name` | 颜色键（`red`、`yellow`、`cyan`）和中文名（`红`、`黄`、`青`，给 Agent 看） |
| `pts` | 笔：经过的点；箭头：`[尾, 尖]` |
| `box` | 框和圈：`[x0, y0, x1, y1]` |
| `at` | 它指的位置：框和圈的中间，箭头的尖，笔的外框中间 |
| `pick` | 应用给的 `at` 下面的东西，内容随意。有 `label` 时批注页显示它。没有东西时为 `null` |
| `inside` | `screen` 里落在这个圈画里的点的名称，例如 `["player"]` |

坐标都是 `image` 的逻辑尺寸。

## 6. 错误

出错时回 JSON：`{ error: 代码, message?: 说明 }`。

| HTTP | `error` | 意思 |
| --- | --- | --- |
| 400 | `form`、`json`、`empty`、`nick`、`author`、`image type`、`status` | 请求不对：没有 `snag`、文字和圈画都空、匿名没带玩家 id、或项目要求昵称时没填、图片类型不对、状态不是 `open` / `done` |
| 401 | `token` | 要令牌，或令牌不对 |
| 403 | `project` | 匿名请求发到了不公开的项目 |
| 404 | `not found` | 没有这个项目、这条批注或这个文件 |
| 413 | `too large` | 太大了 |
| 429 | `rate` | 发得太多了。匿名请求：同一个 IP 每个项目每小时 20 条，每个项目每天 500 条 |
| 500 | `server` | 后端出错 |

## 7. 存储（后端内部，客户端不用管）

R2 绑定 `SNAGS`：

| 键 | 内容 |
| --- | --- |
| `<p>/state.json` | 下一个编号、限流的计数、全部批注的摘要 |
| `<p>/snags/<n>.json` | 一条批注（§4） |
| `<p>/files/<n>/<文件名>` | 截图 |

`state.json` 用 R2 的条件写（`etagMatches`）防并发。无需 D1。

## 8. 版本

- 加新的可选键、新的接口，不改版本号。
- 改了已有键的意思、删了键、改了接口的行为，才升级到 `/api/v2`，同时保留 `/api/v1`。
