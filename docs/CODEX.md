# 在 Codex 中使用生活服务

选择一种接入方式即可。已有本地 `[mcp_servers.life]` 配置时，先停用该配置再切换到插件市场，避免注册两次。两种方式都要求运行 Codex 的电脑已安装 Node.js 20.11 或更新版本。

## 方式一 · 本地 MCP

适合只给某个项目使用，或需要直接修改服务代码的情况。先在终端执行以下命令。

```sh
git clone https://github.com/562855250jcf-stack/life-services-mcp.git
cd life-services-mcp
node scripts/codex-config.mjs
```

脚本只向终端打印 TOML，其中包含当前电脑上 Node、服务入口和工作目录的绝对路径。检查后选择一个位置，合并到原配置，保留其他服务设置。

- 仅对当前项目生效，使用你实际要打开的项目中的 `.codex/config.toml`。Codex 只会加载受信任项目的本地配置。
- 对当前用户的所有项目生效，使用 `~/.codex/config.toml`。Windows 默认路径为 `%USERPROFILE%\.codex\config.toml`。

如果已经存在 `[mcp_servers.life]` 或对应的工具配置，请更新原段落，避免同名表重复。不要把生成结果直接重定向覆盖原文件。移动仓库或更换 Node 路径后，重新生成并合并配置。

## 方式二 · 安装市场插件

此方式同时提供 MCP 和随附的操作说明。确保 Codex 所在环境能通过 `node` 命令启动 Node。支持插件管理的 Codex CLI 可直接添加仓库作为市场来源。

```sh
codex plugin marketplace add 562855250jcf-stack/life-services-mcp
codex plugin add life-services@local-life
codex plugin list --marketplace local-life --json
```

如果已经克隆仓库，也可以在仓库根目录用 `codex plugin marketplace add .` 替换第一条命令。这里的 `local-life` 是本仓库定义的市场名称。安装后确认插件的 `installed` 与 `enabled` 都为 `true`。如果当前版本没有 `codex plugin add`，可在桌面端的插件目录里找到已添加的市场并选择「生活服务」，或改用方式一。

如需对提交操作额外设置 Codex 审批，在用户配置中合并以下段落。方式一生成的配置已经包含对应的审批设置。

```toml
[plugins."life-services@local-life".mcp_servers.life.tools.life_confirm]
approval_mode = "prompt"
```

## 验证

重启对应服务或重开 Codex 会话，输入 `/mcp`，确认可以看到 `life`。依次尝试以下两条指令。

1. “请调用 life_services 列出模块，然后用 life_query 调用 weather 的 weather_capabilities，参数为空对象。” 这一步不需要联网。
2. “用生活服务查南京现在的气温，并告诉我数据来源。” 这一步需要网络。如果只拿到工具目录，还未验证实时天气。

开源版默认可用天气模块。其他服务的授权和配置见[主文档](../README.md)。本插件默认不会读取已有的 DSH 个人配置。默认关闭敏感操作，客户端的审批设置不会自动开启这些操作。

## 停用

方式一可将 `[mcp_servers.life]` 下的 `enabled` 设为 `false`。方式二可运行 `codex plugin remove life-services@local-life`。重开会话后通过 `/mcp` 核对结果。

[Codex MCP 配置说明](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [插件市场说明](https://developers.openai.com/plugins/build/plugins) · [CLI 命令参考](https://learn.chatgpt.com/docs/cli/reference)
