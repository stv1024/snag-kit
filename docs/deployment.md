# 部署和接入 Snag Kit

在应用里按 `P` 截图、圈画、写下现象。开发者和 Agent 可以在批注页或 CLI 查看截图、现场和回复。多个项目可共用同一个后端，各自从 1 开始编号。

## 先试用

使用 Node.js 24。在源码目录执行 `npm ci` 和 `npm run demo`，打开终端显示的本地地址。圈出帆船，按 `Ctrl+Enter` 保存。打开同一站点的 `/__snag/` 看批注。关闭示例后数据清空。`npm test` 同样只使用临时存储。

## 自建后端

1. 在自己的 Cloudflare 账号启用 R2。把 `wrangler.example.jsonc` 复制为 `wrangler.jsonc`。选择 Worker 名和私有桶名。保留绑定名 `SNAGS`。
2. 在源码目录运行下列命令。桶名和配置文件保持一致。用密码管理器生成长随机令牌，在 Wrangler 提示时粘贴。妥善保存令牌。

```sh
npx wrangler login
npx wrangler r2 bucket create snag-kit-data
npm run deploy
npx wrangler secret put SNAG_TOKEN
```

3. 在部署地址后加 `/snag/`，输入令牌打开批注页。令牌存放在当前浏览器的本地存储中。建议使用专用域名。
4. 默认只有持令牌的开发者能提交。允许玩家匿名提交时，在 `vars.PUBLIC_PROJECTS` 填入 `{ "my-app": {} }`，再执行 `npm run deploy`。如需强制填写昵称，改为 `{ "my-app": { "nick": true } }`。

## 配置 CLI 和 Vite

在启动进程的环境里设置 `SNAG_API` 和 `SNAG_TOKEN`，或把这两项分别写入 `~/.snag/api` 和 `~/.snag/token`。每个文件只有一行。令牌文件仅允许本人读取。修改后重启开发服务器。

| 项目 | 示例或用途 |
| --- | --- |
| `SNAG_API` | `https://snag.example.com/snag/api/v1`。必须包含完整路径。只允许 HTTPS 或本机回环 HTTP |
| `SNAG_TOKEN` | 和 Worker Secret 相同的令牌。CLI 和 Vite 代理需要它 |
| `api` | 浏览器客户端的可选参数。覆盖默认地址。开发时通常留空，使用本机代理 |

环境变量优先。切换到不同的 `SNAG_API` 时，工具不会把原地址的令牌文件转发给新地址。只在可信进程设置令牌，禁止给它加 `VITE_` 前缀。项目里的 `.env` 不会自动加载到 CLI。

只想在本机调试持久化存储时，复制 `wrangler.example.jsonc` 为 `wrangler.jsonc`，复制 `.dev.vars.example` 为 `.dev.vars`，执行 `npm run dev`。在另一个终端按 `.env.example` 设置环境变量。Windows PowerShell 示例见下方。测试令牌仅供本机使用。

```powershell
$env:SNAG_API = 'http://127.0.0.1:8787/snag/api/v1'
$env:SNAG_TOKEN = 'local-demo-only'
```

## 接入网页项目

按 [README](../README.md#add-it-to-a-vite-app) 安装依赖并添加 Vite 插件和客户端。项目名使用小写字母、数字和短横线，最多 63 个字符，以字母或数字开头。在 `package.json` 中设置 `snag.project`，或在仓库根目录添加 `snag.json`，内容为 `{ "project": "my-app" }`。

- 开发时在本机打开应用，按 `P` 保存一条批注。访问 `/__snag/`，用 `npx snag show 1` 核实截图和现场。代理会附上代码版本和本地路径，只允许从本机回环地址访问。不要转发此端口。
- 后端断开时，代理将批注放入 `~/.snag/queues/<部署>/<项目>/`，每分钟重试。下载缓存也按部署隔离。旧版 `outbox` 不会自动导入。升级前先用旧版完成补传。
- 构建时只需 API 地址。没有配置时，发布版匿名请求同源 `/snag/api/v1`。更换地址后重新构建。客户端只在开发模式下使用代理。
- `401` 时检查令牌和 API 地址是否匹配。匿名提交出现 `403 project` 时检查允许列表。代理返回 `503 config` 时检查 Vite 进程环境。

令牌持有者能读写该部署的全部项目。不同团队分别部署。发布前检查截图、页面 URL、输入框、控制台日志和应用自定义字段，避免收集凭据或个人隐私。玩家 ID 只能筛选历史记录，不能验证身份。详见[协议](protocol.md)和[跟进指南](agent.md)。
