# 在 ChatGPT 中私有接入 Life Services

本指南面向一名用户在受信任电脑上运行的私有服务。默认用 Secure MCP Tunnel 连接专用 stdio 入口。需要 HTTP 时，启动器可在同机临时开一个带认证的 Streamable HTTP 端口。两种方式都无需开放公网入站端口。原有 [Codex](CODEX.md) 与 [DSH](DSH.md) 仍运行 `plugins/life-services/server.mjs`。

## 先确认是否能用

1. 在目标账号的 **ChatGPT 网页版** 打开 [Plugins](https://chatgpt.com/plugins)，查看加号下是否有 **Add custom MCP server**，以及连接方式 **Tunnel**。当前 Plugins 流程不需要先开 Developer Mode。官方帮助中心列明 Business、Enterprise/Edu 的支持范围。Business 需管理员或所有者创建，Enterprise/Edu 可另行授权。个人账号请以实际入口和权限为准。权限不明时先做下面的离线自检，无需购买服务。
2. 在 [Platform 隧道管理](https://platform.openai.com/settings/organization/tunnels) 中确认有可用组织。创建或调整隧道需 **Tunnels Read + Manage**，运行客户端、选用隧道需 **Read + Use**。将隧道同时关联到运行密钥所在的 Platform 组织和目标 ChatGPT 工作区，限定为受信任用户。两个产品的权限分开管理。
3. 这套接入使用运行电脑上配置的服务身份。它没有为不同 ChatGPT 用户分配独立的上游账号。仅限本人私用，避免发布给整个工作区或把个人令牌配置在共享服务上。团队使用前需另做逐用户身份认证、授权和数据隔离。

## 获取代码并离线自检

已在该分支的用户可直接从仓库根目录运行测试。首次使用可单独克隆，避免覆盖正在使用的本地项目。

```sh
git clone --branch feat/chatgpt-secure-tunnel --single-branch https://github.com/562855250jcf-stack/life-services-mcp.git life-services-chatgpt
cd life-services-chatgpt
node --version
npm run test:chatgpt
node --test
```

Node.js 要求 20.11 或以上，建议使用受支持的 LTS 版本。无新增 npm 依赖。专项测试会启动真实 Node stdio 子进程、在回环地址收发 HTTP、校验只读策略和模拟上游响应。它用测试替身检查传给官方客户端的参数，不会启动真实的隧道、调用瑞幸或创建订单。全量测试还覆盖桌面端配置与原有工具。

## 首次连接

从 [官方最新发布](https://github.com/openai/tunnel-client/releases/latest) 或 Platform 隧道管理页下载和系统架构匹配的 `tunnel-client`，按发布说明校验，将可执行文件加入 PATH。先执行 `tunnel-client help quickstart` 和 `tunnel-client help doctor` 核对当前版本。运行电脑需保持开机，允许出站访问 `api.openai.com:443` 和所选上游服务。组织网络如有管控，先遵循网络管理要求。

使用隧道管理页给出的 ID。在 [Runtime API keys](https://platform.openai.com/settings/organization/api-keys) 使用仅授予 Tunnels Read + Use 的运行密钥。不要用管理员密钥。启动器只读取当前进程环境，密钥不要粘贴到聊天、命令参数、仓库、截图或公开日志。先确认组织权限及用量政策，脚本不购买服务、不创建隧道、不创建密钥。

### Windows PowerShell

先在仓库根目录执行以下命令。密钥提示为隐藏输入，运行时会在进程环境中短暂以明文存在。仅在可信电脑和个人终端操作。

```powershell
$env:CONTROL_PLANE_TUNNEL_ID = Read-Host 'Tunnel ID'
$env:CONTROL_PLANE_API_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Tunnel runtime key' -AsSecureString)).Password
$env:LIFE_CHATGPT_SERVICES = 'weather'
node scripts/chatgpt-tunnel.mjs doctor
```

确认诊断成功，再在同一个窗口启动。保持该窗口开启。

```powershell
node scripts/chatgpt-tunnel.mjs run
```

### macOS 或 Linux（Bash）

```bash
read -r -p 'Tunnel ID: ' CONTROL_PLANE_TUNNEL_ID
read -r -s -p 'Tunnel runtime key: ' CONTROL_PLANE_API_KEY
printf '\n'
export CONTROL_PLANE_TUNNEL_ID CONTROL_PLANE_API_KEY
export LIFE_CHATGPT_SERVICES=weather
node scripts/chatgpt-tunnel.mjs doctor && node scripts/chatgpt-tunnel.mjs run
```

启动器在前台运行官方客户端，使用官方支持的环境变量配置。它只传递必要系统变量、运行凭据及选定服务配置，不读取或写入已保存的隧道配置文件。使用专用代理、自定义 CA 或 mTLS 的组织应依照[官方配置参考](https://github.com/openai/tunnel-client/blob/master/docs/configuration.md)自行管理客户端。不要降低 TLS 校验。

- 默认模式将 `MCP_COMMAND` 设置为本机 Node 和 `plugins/life-services/chatgpt.mjs` 的带引号绝对路径。该脚本使用标准输入输出传输 JSON-RPC。手工配置时直接运行 Node，避免 npm 启动提示混入协议。不要指向桌面版 `server.mjs`。
- 如需由管理员维护命名配置，可用官方 `tunnel-client init --sample sample_mcp_stdio_local --profile life-stdio --tunnel-id <隧道ID> --mcp-command "node /absolute/path/plugins/life-services/chatgpt.mjs"` 替代启动器。示例假设路径不含空格。通过环境提供运行密钥，再依次用 `tunnel-client doctor --profile life-stdio --explain` 和 `tunnel-client run --profile life-stdio`。两套启动方式选一种，同一 stdio 隧道 ID 只运行一个客户端。
- 默认健康检查在 `http://127.0.0.1:8080/readyz`。另开终端执行 `curl.exe -fsS http://127.0.0.1:8080/readyz`（Linux/macOS 用 `curl`）。核对返回 200 且客户端持续轮询。诊断成功或进程存在均不足以证明已连接 ChatGPT。

## 可选的 Streamable HTTP

停止前一种模式后，在设置好上述环境变量的终端运行以下命令。先确认第一条诊断成功。

```sh
node scripts/chatgpt-tunnel.mjs doctor --http
node scripts/chatgpt-tunnel.mjs run --http
```

每次启动都会绑定 `127.0.0.1` 上的随机端口，生成一次运行有效的随机 Bearer，停止后关闭本地服务。启动器将 `MCP_SERVER_URL` 指到该端口的 `/mcp`，设置 `MCP_OAUTH_DISCOVERY=disabled` 及 `MCP_EXTRA_HEADERS=Authorization: env:LIFE_HTTP_AUTH`。后者引用仅供本机连接的临时认证信息。此路径采用固定请求头认证，无需手工向 ChatGPT 输入 Bearer。若客户端不支持环境变量引用或关闭 OAuth 探测，请更新官方客户端或改用 stdio。

单独测试 HTTP 时，可由本机密钥管理器注入 `LIFE_HTTP_TOKEN`（32–256 位 base64url 字符，建议用至少 32 个随机字节生成），按需指定 `LIFE_HTTP_PORT`（默认 8787），再运行 `node plugins/life-services/chatgpt.mjs --http`。缺少有效令牌会拒绝启动。此独立模式不运行隧道。不要将本地 URL 填入 ChatGPT 的公网地址栏，也不要直接对公网转发端口。

- 单次 `POST /mcp` 发送一个 JSON-RPC 消息。使用对应的 `Host: 127.0.0.1:端口`、`Authorization: Bearer …`、`Content-Type: application/json` 和 `Accept: application/json, text/event-stream`。不传 Origin 或只用与本机地址完全一致的 Origin。
- 采用无状态 JSON 回复，通知返回 202，无独立 SSE 消息流、恢复功能或会话 ID。GET 和 DELETE 返回 405。单帧上限 512 KiB，同时处理最多 8 个 HTTP 请求。
- 支持 `2025-03-26`、`2025-06-18`、`2025-11-25` 的初始化和工具调用。另支持 `2026-07-28` 的 `server/discover`、工具发现及调用，校验每请求元数据和 HTTP 对应头。示例见[协议测试](../test/chatgpt-http.test.mjs)。本项目只实现所需的工具子集。

## 在网页端安装并验证

1. 运行客户端后打开 [ChatGPT Plugins](https://chatgpt.com/plugins)，选择 **+ → Add custom MCP server**，名称填 `Life Services`。选择 **Connection → Tunnel**，选中对应隧道或输入同一 ID。
2. 仅在本人独享、访问受限的隧道内，插件层选择 **No authentication**。本项目不提供用户 OAuth。隧道权限、HTTP 本机认证和服务商授权分别生效。不能限制访问范围时，请停在离线测试阶段。
3. 阅读风险说明，确认后选 **Create as a plugin**。检查只发现 `life_services`、`life_tools`、`life_query` 三项，且标注为只读。发现 `life_prepare`、`life_confirm` 或 `life_discard` 时立即停止，检查是否误连了桌面入口。
4. 安装后在新会话中用 `@` 选择插件，发送“只使用 Life Services，不使用网页搜索。用 life_query 调用 weather 的 weather_capabilities，params 为空对象，返回原始结果。”核对调用详情和“未联网，无实时数据”。这一步验证实际插件调用。
5. 需要实时数据时，可再查城市天气，核对来源和数据时间。天气使用 Open-Meteo 免费非商业接口，会发送城市名或坐标，参见[数据来源与许可](../README.md#数据来源与许可)。失败时先检查网络和上游授权。

## 启用瑞幸门店查询

默认仅启用 `weather`。显式设置 `LIFE_CHATGPT_SERVICES` 选择模块，多个 ID 以英文逗号分隔。远程入口忽略 `LIFE_ENABLE_WRITES` 与 `LIFE_USE_DSH`，不自动复用桌面配置。各服务另需[相应的授权或程序](../README.md#服务与授权)。远程操作取[只读许可列表](../plugins/life-services/src/chatgpt-rpc.mjs)与服务注册表、上游实际开放操作的交集。目录中有名字只代表允许尝试。

获得本人合法有效的瑞幸令牌后，停止服务，在同一 PowerShell 窗口执行以下命令。保持原有隧道凭据。

```powershell
$env:LIFE_CHATGPT_SERVICES = 'weather,luckin'
$env:LIFE_LUCKIN_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'Luckin token' -AsSecureString)).Password
node scripts/chatgpt-tunnel.mjs run
```

HTTP 模式在最后一行增加 `--http`。修改配置后刷新插件工具清单，再打开新会话。

- 先让 `life_tools` 读取 `service=luckin`、`action=queryShopList` 的参数定义。未配置、登录失效或上游不提供该操作时停止，勿猜测营业状态。
- 仅按实际参数定义，向用户确认需要发送给上游的地点，再用 `life_query` 调用 `queryShopList`。只有明确返回实时营业字段才能据此判断开门状态。营业时间表或可下单状态应分别表述。
- 本入口对瑞幸只开放门店、商品搜索和商品详情。不会查询私人订单、创建订单、取消、支付或自动降级到其他数据源。

## 手机文字与 Live 语音

| 场景 | 如何判断 |
| --- | --- |
| 网页配置 | 官方要求在网页端添加自定义 MCP。先完成上述插件调用。 |
| 手机文字 | 手机 App 无法直接添加自定义 MCP。网页版连接后，在相同账号和工作区的新会话检查 `@` 是否出现插件，再执行同一离线测试。以实际工具调用记录为准。 |
| 手机 Live 语音 | Live 可调用账号已有且当前可用的插件。要求它只调用上述离线工具，结束后核对调用详情。若需审批，必须在屏幕上确认。没有记录时保持“未验证”。 |

普通插件可在移动端使用，并不能保证此私有 MCP 在每个账号的移动端可用。手机输入法听写发送文字只验证文字路径。不要将网页搜索、复述预期答案或本地离线测试计作手机端验收。

## 停用与排查

- 找不到入口或隧道时，核对登录账号、组织与工作区关联、创建权限、Read + Use 权限和工作区安全限制。登录 ChatGPT 不能代替 Platform 运行密钥。
- 连接失败时，核对官方客户端版本、PATH、出站 HTTPS、健康端口 8080 是否占用及本机服务是否仍在运行。HTTP 模式下 GET 返回 405 是预期行为，检查 POST 的认证与双媒体类型。出现 401 时不要关闭认证。
- 用 Ctrl+C 停止前台进程。停用后关闭终端并清除凭据。PowerShell 可执行 `Remove-Item Env:CONTROL_PLANE_API_KEY, Env:CONTROL_PLANE_TUNNEL_ID, Env:LIFE_LUCKIN_TOKEN, Env:LIFE_CHATGPT_SERVICES, Env:LIFE_HTTP_TOKEN -ErrorAction SilentlyContinue`。Bash 可用 `unset CONTROL_PLANE_API_KEY CONTROL_PLANE_TUNNEL_ID LIFE_LUCKIN_TOKEN LIFE_CHATGPT_SERVICES LIFE_HTTP_TOKEN`。长期停用时在 ChatGPT 移除连接，并在对应管理页撤销不再使用的专用凭据。

## 官方资料

核对日期为 2026-12-29。客户端配置参考公开发布版 v0.0.23 和当前官方指南。运行时以安装版本的帮助信息为准。

- [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) · [官方客户端入门](https://github.com/openai/tunnel-client/blob/master/docs/onboarding.md) · [配置项](https://github.com/openai/tunnel-client/blob/master/docs/configuration.md)
- [连接并测试插件](https://developers.openai.com/plugins/deploy/connect-chatgpt) · [自定义 MCP 身份验证](https://developers.openai.com/api/docs/guides/custom-mcp-server) · [工作区及手机限制](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) · [Live 语音](https://help.openai.com/en/articles/20001274-chatgpt-voice)
- [MCP 2025-11-25 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) · [MCP 2026-07-28 传输规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
