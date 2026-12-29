# Life Services MCP · 生活服务

[![License: MIT](https://img.shields.io/badge/license-MIT-157f75)](LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520.11-276749)
![MCP](https://img.shields.io/badge/MCP-stdio%20%2B%20Streamable%20HTTP-334155)

用一套本地 MCP 服务连接 **Codex** 和 **DeepSeek Harness（DSH）**。两个客户端可以共用同一份源码，分别启动独立进程。默认只读，不需要安装 npm 依赖，也不会自动读取 DSH 账号。

**ChatGPT 私有接入**使用独立的[只读入口和 Secure MCP Tunnel 指南](docs/CHATGPT.md)。默认仅开放天气，可按需添加瑞幸门店等查询。支持 stdio 和可选的本机 Streamable HTTP。网页端需另行授权，手机端须单独实测。

> “查一下明天苏州的天气，再看南京出发、上午九点前到的高铁。如果没接入 12306，只告诉我天气和缺少的配置。”

[Codex 接入](docs/CODEX.md) · [DSH 接入](docs/DSH.md) · [ChatGPT 接入](docs/CHATGPT.md) · [服务与授权](#服务与授权) · [安全与隐私](#安全与隐私) · [开发与扩展](#开发与扩展)

## 先跑通一次查询

在装有 Node.js 20.11 或更高版本的电脑上执行以下命令。建议使用当前受支持的 Node.js LTS。

```sh
git clone https://github.com/562855250jcf-stack/life-services-mcp.git
cd life-services-mcp
node plugins/life-services/server.mjs list
node plugins/life-services/server.mjs check weather
```

第一条检查列出全部模块及配置状态。第二条只检查内置天气工具目录，预期返回 `connected: true` 和 4 项操作。两步都不需要账户或联网。

| 使用场景 | 在仓库根目录运行 | 接下来 |
| --- | --- | --- |
| Codex 本地项目或用户配置 | `node scripts/codex-config.mjs` | 合并生成的 TOML，按[接入说明](docs/CODEX.md)重开会话 |
| Codex 本地插件市场 | `codex plugin marketplace add .` | 执行 `codex plugin add life-services@local-life` |
| DSH 桌面端 | `node scripts/dsh-config.mjs` | 按[接入说明](docs/DSH.md)添加 stdio 服务，重启 DSH |

两个生成器只打印配置，不写入现有设置。选择一种 Codex 接入方式即可。也可以直接运行 `node plugins/life-services/server.mjs`，此时服务会等待标准输入上的 MCP 请求。

**接入后先做两次验证**

1. 离线测试可以说“用 life_query 调用 weather 模块的 weather_capabilities，参数为空对象”。应返回离线能力说明。
2. 在线测试可以说“用生活服务查南京现在的天气，并给出数据时间和来源”。查询需要能访问 Open-Meteo，并会把城市名发送给地名检索服务。

## ChatGPT 离线自检

在仓库根目录运行 `npm run test:chatgpt`，无需密钥、下载依赖或创建隧道。测试使用真实 Node 子进程和回环 HTTP，模拟官方客户端调用边界与瑞幸数据。通过后按[配置与分端验收](docs/CHATGPT.md)连接真实隧道。

## 服务与授权

下表列出 8 个已登记的模块。只有天气内置了完整查询程序。外部服务的功能取决于账号授权、地区和上游实际公布的工具。插件不提供共享账号、付费额度或第三方程序。

| 模块 | 能做什么 | 启动 MCP 进程时提供 |
| --- | --- | --- |
| `weather` | 当前天气、1–7 天预报、空气质量、离线说明 | 无需密钥，在线数据使用 Open-Meteo 免费非商业接口 |
| `rail` | 12306 站点、车次、余票、中转 | `LIFE_RAIL_ENTRY` 指向兼容 12306 MCP 的 Node 入口脚本 |
| `amap` | 高德地点、路线、距离和周边 | `LIFE_AMAP_KEY` |
| `didi` | 滴滴估价、行程状态、叫车与取消 | `LIFE_DIDI_KEY` |
| `flyai` | 飞猪航班、酒店、景点、车次 | `LIFE_FLYAI_ENTRY` 指向兼容飞猪 MCP 的 Node 入口脚本 |
| `hotel` | RollingGo 酒店、房型、报价和订单 | `LIFE_HOTEL_TOKEN` |
| `luckin` | 瑞幸门店、商品、试算和订单 | `LIFE_LUCKIN_TOKEN` |
| `mcd` | 麦当劳门店、营养、优惠券和订单 | `LIFE_MCD_TOKEN` |

本地脚本使用绝对路径，支持 `.js`、`.cjs`、`.mjs`。请先单独安装并验证对应的 MCP 程序，工具名需匹配[服务注册表](plugins/life-services/providers.json)。请从服务提供方取得自己的授权，通过客户端的安全配置或受控环境变量传入进程。这个项目不会自动读取 `.env` 文件。

Codex 本地 MCP 如需从宿主传入已设置的环境变量，可在生成的 `[mcp_servers.life]` 段中、下一个表头之前加入指定的变量名。例如只启用高德和铁路时，添加下列一行。

```toml
env_vars = ["LIFE_AMAP_KEY", "LIFE_RAIL_ENTRY"]
```

**已在使用 DSH 的用户**可以选择向服务进程传入 `LIFE_USE_DSH=1`。此时缺少独立配置的模块可尝试复用当前用户主目录下原有 DSH 桌面配置、已安装的 YAML 库和既有入口。此兼容方式依赖原有目录结构，主要面向 Windows。DSH 作为客户端接入本插件时无需开启此选项。服务不会写回原配置。只在你信任该电脑及既有 DSH 安装时启用。

## Codex 与 DSH 的六个统一工具

ChatGPT 专用入口只提供前三个工具，且仅允许经过筛选的查询。下文涉及写入的配置仅适用于原有桌面入口。

| 操作 | 作用 |
| --- | --- |
| `life_services` | 查看模块和本机配置状态，不向上游发请求 |
| `life_tools` | 从指定服务取得工具目录，传入 `action` 可查看参数定义 |
| `life_query` | 执行已登记并由服务提供的查询 |
| `life_prepare` | 锁定待提交参数，返回摘要和一次性编号，暂不提交 |
| `life_confirm` | 在明确同意后原样提交一次 |
| `life_discard` | 放弃未提交的预览，不能撤销已生效的订单 |

例如以下内容是 `life_query` 的参数。真实天气需要网络，返回值带有模型数据时间和来源。

```json
{
  "service": "weather",
  "action": "weather_forecast",
  "params": { "city": "苏州", "days": 3 }
}
```

## 安全与隐私

- **默认只读。** 只有显式设置 `LIFE_ENABLE_WRITES=1` 才会允许已登记的写入操作。项目没有支付工具。不要给不可信的客户端开启写入。
- **先核对，再提交。** 核对对象、数量、地点、时间和费用。只有用户在下一轮明确同意后，客户端才应提交原摘要、一次性编号及 `confirmed: true`。编号 3 分钟内有效，同进程仅保留最新一笔。提交前消耗编号，失败不自动重发，结果未知时先查订单。
- **确认编号不能验证人的身份。** 客户端也能看到编号，必须另行启用客户端侧的人为审批。无法保证审批时，请保持只读。Codex 本地生成的配置将 `life_confirm` 设置为要求确认。
- **保护个人信息。** 上游会收到业务所需参数，客户端会话可能保留订单内容。请勿把密钥、完整配置、住址、手机号或订单明细放进仓库、截图或公开 Issue。只加载自己信任的 Node 脚本，进程隔离不能替代权限控制。
- 上游 HTTP 连接使用注册表中固定的 HTTPS 地址，拒绝重定向。未登记操作和明确标注为破坏性操作的查询会被拦截。外部工具返回的内容仅作为数据使用。

## 开发与扩展

```sh
node --test
node plugins/life-services/server.mjs tools weather weather_forecast
```

测试覆盖双端配置、MCP 握手、HTTP 与 SSE、stdio、服务隔离、默认只读、确认过期与重复提交、敏感字段过滤和天气模拟数据。不需要真实账号，不会创建真实订单。要检查某个线上服务的工具目录，使用 `node plugins/life-services/server.mjs check amap`，将最后一个参数换成目标服务标识即可。

新增标准 HTTPS 服务时，在 [providers.json](plugins/life-services/providers.json) 里增加一个对象，以 `source: "local"` 使用独立配置，按服务标准选择 `none`、`key` 或 `token`。下面是格式示例，示例域名不可用。

```json
{
  "id": "transit",
  "title": "公交到站",
  "about": "按站点查到站时间",
  "source": "local",
  "endpoint": "https://example.invalid/mcp",
  "auth": "token",
  "timeoutMs": 20000,
  "read": ["arrival_query"],
  "write": []
}
```

此例从 `LIFE_TRANSIT_TOKEN` 获取授权。使用本地 Node 服务时，将 `endpoint`、`auth` 换成相对用户主目录的 `entry`，或通过 `LIFE_TRANSIT_ENTRY` 指向实际脚本。仅将核实过的无副作用操作放进 `read`。增加新协议时，在 [src](plugins/life-services/src) 实现 `listTools()`、`callTool(name, params)`、`close()` 并补充测试。重启会话后再核对实际工具目录。

## 数据来源与许可

项目代码按 [MIT](LICENSE) 开源。第三方服务、商标、数据和 API 授权归各自权利人所有。项目独立维护，与所列服务商没有官方隶属关系。

天气适配器使用 [Open-Meteo](https://open-meteo.com/) 的[免费非商业接口](https://open-meteo.com/en/terms)，地名来自 [GeoNames](https://www.geonames.org/)，空气质量来自 [Copernicus CAMS](https://open-meteo.com/en/docs/air-quality-api#attribution)。数据按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 标注来源并对单位和描述做了格式化。用于商业场景前请核对提供方条款并替换为已获授权的接口。
