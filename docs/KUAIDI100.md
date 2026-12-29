# 快递100 · 查件和上门寄件

[Codex](CODEX.md) 和 [DSH](DSH.md) 都从生活服务的 `kuaidi100` 模块调用。先用查询验证账号，再按需开通寄件。插件不会替你支付运费。

## 第一次连接

1. 在[快递100开放平台](https://api.kuaidi100.com/document/how-to-use-mcp-service/)取得自己的 Key。通过本机的安全设置，将它作为 `LIFE_KUAIDI100_KEY` 传给生活服务进程。也支持官方变量 `KUAIDI100_API_KEY`，两者都有时优先使用前者。不要把值发到对话里、写进仓库或放入工具参数。
2. Codex 本地接入可在仓库根目录运行 `node scripts/codex-config.mjs --kuaidi100`，将输出合并到原配置。已安装市场插件时，更新插件并确认启动环境包含变量即可。DSH 继续使用原有的生活服务入口，确保子进程能读取变量。
3. 重启客户端。先说“列出生活服务里的快递100操作，先不要查运单”。只有服务端成功返回工具目录后，才能判断该连接支持哪些操作。能列出目录也不代表已开通上门寄件。

也可在同一启动环境、仓库根目录下检查。下列命令只读工具目录，不会提交寄件单。

```sh
node plugins/life-services/server.mjs check kuaidi100
node plugins/life-services/server.mjs tools kuaidi100 query_trace
```

## 三种连接方式

客户端始终以 stdio 启动生活服务。以下设置只决定生活服务如何连接快递100。一次选择一种，失败时不会自动改用其他方式重发。

| `LIFE_KUAIDI100_TRANSPORT` | 连接方式 | 说明 |
| --- | --- | --- |
| `streamable`（默认） | Streamable HTTP | 官方推荐。固定访问 `https://api.kuaidi100.com/mcp/streamable` |
| `sse` | SSE | 仅支持 HTTPS 和同源的消息地址。若服务端只提供明文连接，请用默认方式 |
| `stdio` | 本地 Node.js | 另行安装并核验[官方 Node 服务](https://github.com/kuaidi100-api/kuaidi100-MCP-Nodejs)，将 `LIFE_KUAIDI100_ENTRY` 设置为已安装入口文件的绝对路径，例如安装目录下的 `node_modules/@kuaidi100-mcp/kuaidi100-mcp-server/dist/index.js` |

远端连接按官方协议在请求地址中附加 Key，请勿公开网络调试记录。本地模式会向指定 Node 程序传入 `KUAIDI100_API_KEY`，只使用可信程序。各版本的本地服务可能只提供查询。

## 对话示例和操作

| 你可以这样说 | 对应的上游操作 |
| --- | --- |
| “查一下这件快递到哪了。” | `query_trace` |
| “这个单号可能是哪家快递？” | `auto_number` |
| “从南京寄到苏州要几天？已经在路上的这件呢？” | `estimate_time`、`estimate_time_with_logistic` |
| “一公斤文件大概要多少运费？先别下单。” | `estimate_price` |
| “查一下上门取件的报价，等我确认再约。” | `order_price`、`create_order` |
| “看看刚刚的取件单。要取消的话先告诉我费用。” | `query_order`、`cancel_order` |

表中列出插件已登记的操作名。实际可用项取决于快递100返回的目录、版本和账号权限。请先用 `life_tools` 查看操作和参数定义。如果某项缺失，请检查所选服务和授权。不要自行猜测或拼装请求。

## 预约与取消

- [上门取件](https://api.kuaidi100.com/blogroll/kuaidi100-mcp-ai-agent-pickup-api)需要快递100为 Key 单独开通权限。运费由寄件人线下付给快递员，实际收费以取件核实为准。查询和报价也可能消耗平台额度。
- 默认只读。需要下单或取消时，先确保客户端有人为审批，再向进程显式传入 `LIFE_ENABLE_WRITES=1`。这是整个生活服务的写入开关，也影响其他模块。无法确保审批时请继续使用只读模式。
- 上门取件先用 `life_query` 调用 `order_price` 获取有效报价。普通估价不能用于预约。只在同一服务进程内保留最新一笔报价，最多 3 分钟。地址、承运商、重量等条件变化后重新询价。
- 用 `life_prepare` 预览 `create_order`，核对取件时段、收寄区域、包裹、重量和报价。摘要中隐去姓名、完整手机号和门牌号。仅在用户下一轮明确确认后，才用 `life_confirm` 提交一次。确认有效期不会超过报价有效期。
- 放弃预览用 `life_discard`。已提交的订单应先用 `query_order` 核对状态和取消费用，再预览并确认 `cancel_order`。超时或结果不明时先查单，禁止重复提交。

仅提供办理所需的资料。快递100会收到查询或寄件所需参数，客户端也可能保留对话及工具结果。
