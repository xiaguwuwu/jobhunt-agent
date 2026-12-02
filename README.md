# 求职 Agent · JobHuntBot

![求职 Agent 产品介绍图](demo/cover.png)

JobHuntBot 是一个本机求职工作台。它把面试来信、投递和日历放在一起。能核实岗位和时间的邀请会自动登记，同名岗位按各自的职位链接区分。遇到多个可能的岗位、时间待定或改期，就把对应来信留给使用者确认。

JobHuntBot is a local-first job search workbench that links interview invitations, applications, and calendar events. It asks you to resolve ambiguous matches and keeps records for different postings separate.

[打开网页演示](https://musteats.top/jobhunt-agent/demo/#/agent) · [下载 Windows 版](https://github.com/xiaguwuwu/jobhunt-agent/releases/latest)

网页演示使用虚构账号和岗位。GitHub Releases 上的预编译 Windows 包按发布版本保存。本页新增功能可从最新源码使用。可以检查样例面试邮件，处理一个同名岗位的歧义，或模拟 BOSS 和邮件批次。刷新即可重置样例。连接账号、查真实邮件和投递在本机工作台完成。

## 配置与接入

### Windows 下载和启动

1. 从 [GitHub Releases](https://github.com/xiaguwuwu/jobhunt-agent/releases/latest) 下载 **`JobHuntBot-Agent-Windows-x64.zip`**。这个包适用于 Windows x64，已包含运行所需的 Node.js。
2. 右键 ZIP，选「全部解压缩」。打开解压出来的 `JobHuntBot-Agent` 文件夹，确认两个启动文件和 `runtime`、`workspace` 都在同一层。
3. 先双击 **`Start-Sample.cmd`**。浏览器会打开[样例工作台](http://localhost:18432/#/agent)。点「批量投递」，可以模拟 BOSS 投递，或生成样例邮件、预览、确认发送。到「投递表」核对回执。样例无需授权，不发送任何消息，关闭启动窗口后会重置。
4. 要接自己的账号，双击 **`Start-Agent.cmd`**。浏览器会打开[本机工作台](http://localhost:18431/#/agent)。进入「求职 Agent → 账号和模型」，启动窗口保持开着。若浏览器没有自动打开，点击上面的本机地址。

换新版时解压到新文件夹，再打开新版启动文件。关闭旧版窗口以避免端口占用。正式数据和专用 Chrome 登录保存在 `%LOCALAPPDATA%\JobHuntBot Agent`。

### 连接自己的 BOSS、邮箱和模型

**BOSS 直聘** · 先安装 Chrome。在工作台点「打开 BOSS 登录」，在弹出的专用 Chrome 中自行扫码或登录。看到 BOSS 消息页后回到工作台点「检查登录」。日常 Chrome 里的登录不会带到这个独立窗口。

**邮箱和模型的授权码怎么放** · 按 Win 键搜索「编辑帐户的环境变量」。在「用户变量」里点「新建」，把下表的**变量名**填到名称栏，把服务商给你的**授权码或密钥**填到值栏。点「确定」保存。回到工作台，相应输入框只填变量名。

| 要连接的服务 | 用户变量名 | 到哪里取值 |
| --- | --- | --- |
| Gmail | `JOBHUNT_MAIL_APP_PASSWORD` | 开启两步验证后创建[应用专用密码](https://support.google.com/accounts/answer/185833)。如果 Google 账号无法创建应用专用密码，可以用 QQ 邮箱。 |
| QQ 邮箱 | `JOBHUNT_MAIL_APP_PASSWORD` | 在网页版邮箱设置里开启 IMAP/SMTP 服务，按提示生成授权码。 |
| 模型 | `JOBHUNT_AGENT_MODEL_KEY` | 从你的模型提供商获取 API 密钥。 |
| 网上找岗（邮件投递用） | `JOBHUNT_AGENT_SEARCH_KEY` | 从 [Brave Search API](https://brave.com/search/api/) 获取密钥。演练和 BOSS 投递无需这一项。 |

1. 在「邮箱账号」选择 Gmail 或 QQ，填自己的邮箱地址、对应的变量名，点「验证并连接邮箱」。看到「当前连接」和自己的地址即验证完成。
2. 在「模型接口」填服务商给出的接口协议、地址和模型名。可以直接填自己的 Key，本次运行有效。要长期使用，可设置 Windows 用户变量。DeepSeek 示例为「OpenAI 兼容 / DeepSeek」、`https://api.deepseek.com`、`deepseek-flash`。点「测试模型连接」，通过后点「保存模型设置」。[DeepSeek 官方配置](https://api-docs.deepseek.com/)
3. 在「求职档案」选择可选中文字的 PDF，点「导入简历」。可先核对提取的文字，再按需用已配置的模型生成经历和方向草稿。核对文字后点「保存求职档案」。上传的文件保存在本机，可作为邮件附件。

「消息汇总」可读取已登录 BOSS 的近期消息和已连接邮箱的招聘来信。面试邀请仍在「面试邮件」里单独核对。

正式版的「批量投递」会联系真实招聘方。BOSS 每批最多发 10 个站内招呼，附件在 BOSS 聊天里发送。邮件先预览收件人、正文和附件，再由你确认。回执表示发信服务器已接收。使用简历分析、来信整理或邮件找岗时，模型会收到为处理任务所需的简历文字、来信、岗位信息或经历。

### 从源码运行

在仓库根目录使用 Node.js 24 或更高版本：

```powershell
cd workspace/console
npm ci --ignore-scripts
npm start
```

改用 `npm run sample` 可启动隔离的样例工作台。源码运行可通过 `JOBHUNT_AGENT_DATA` 指定独立数据目录，通过 `JOBHUNT_AGENT_PORT` 指定正式工作台端口。

在「面试邮件」可手动检查，也可开启自动整理。工作台运行期间会检查已连接邮箱，把能核实的邀请关联到岗位和日历。

### 求职记忆和面试提醒

在「账号和模型 → 求职档案」可以导出已保存的求职方向和经历。导入会先填入草稿，核对后点「保存求职档案」。简历附件、邮箱连接和本机记录留在原工作台。

Telegram 提醒可独立开启。在 [BotFather](https://core.telegram.org/bots/tutorial) 创建机器人并向它发 `/start`，把 Bot Token 保存为 Windows 用户变量 `JOBHUNT_TELEGRAM_BOT_TOKEN`。然后进入「账号和模型 → 消息提醒」，填写自己的数字私聊 ID，点「发送测试并启用」。工作台只推送新出现的待确认面试和自动登记的面试摘要。要后台检查，在「面试邮件」开启自动整理。

### 验证和打包

在仓库根目录按顺序运行以下命令。

```powershell
npm --prefix workspace/console ci --ignore-scripts
npm --prefix workspace/console test
npm --prefix mcp ci --ignore-scripts
npm --prefix mcp test
pwsh -NoProfile -File build-windows.ps1
```

前四条命令可用样例测试工作台与 MCP。打包需要 Windows x64 和已安装的官方 Node.js 24 或以上版本。安装包生成在 `dist/JobHuntBot-Agent-Windows-x64.zip`。

### 让其他 AI Agent 协作

本机 MCP 工具可以把投递、面试和待确认项交给你选的 AI Agent 查阅。例如让它找出「下周有面试、还需要补时间」的岗位，再由你回到工作台确认。

1. 先启动 JobHuntBot 本机工作台。
2. 在仓库根目录运行 `npm --prefix mcp ci --ignore-scripts`。
3. 在支持 stdio MCP 的 AI 客户端添加以下服务器，把示例路径换成 `mcp/server.mjs` 的绝对路径。若工作台改过端口，填写同一个端口。

```json
{
  "mcpServers": {
    "jobhunt-agent": {
      "command": "node",
      "args": ["C:/path/to/jobhunt-agent/mcp/server.mjs"],
      "env": { "JOBHUNT_MCP_PORT": "18431" }
    }
  }
}
```

| 工具 | 可查看的内容 |
| --- | --- |
| `list_applications` | 公司、岗位、状态、城市和原职位链接。支持查询。 |
| `list_interviews` | 日程标题、时间和关联岗位。支持查询。 |
| `list_interview_reviews` | 需要确认的原因和候选岗位。 |
| `get_setup_status` | 简历、模型和邮箱的配置状态，以及两个渠道的消息条数。 |

工具只读取指定的本机端口。返回数据会提供给连接的 AI 客户端，记录备注、会议信息链接、邮件正文和密钥留在工作台。真正发送、删除及确认由使用者在工作台完成。

运行 `npm --prefix mcp test` 可以用虚构记录检查模型客户端能否发现和调用这些工具。
