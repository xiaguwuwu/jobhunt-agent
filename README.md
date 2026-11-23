# 求职 Agent · JobHuntBot

![求职 Agent 产品介绍图](demo/cover.png)

JobHuntBot 是一个本机求职工作台。它把面试来信、投递和日历放在一起。能核实岗位和时间的邀请会自动登记，同名岗位按各自的职位链接区分。遇到多个可能的岗位、时间待定或改期，就把对应来信留给使用者确认。

JobHuntBot is a local-first job search workbench that links interview invitations, applications, and calendar events. It asks you to resolve ambiguous matches and keeps records for different postings separate.

[打开网页演示](https://musteats.top/jobhunt-agent/demo/#/agent) · [下载 Windows 版](https://github.com/xiaguwuwu/jobhunt-agent/releases/latest)

网页演示使用虚构账号和岗位。可以检查样例面试邮件，处理一个同名岗位的歧义，或模拟 BOSS 和邮件批次。刷新即可重置样例。连接账号、查真实邮件和投递在本机工作台完成。

## 配置与接入

### 启动工作台

- Windows x64 用户解压整个安装包，双击 `Start-Agent.cmd`。BOSS 功能需要本机安装 Chrome。
- 从源码启动需要 Node.js 24 或更高版本。在仓库根目录运行：

```powershell
cd workspace/console
npm ci --ignore-scripts
node server.js --agent-local
```

打开 [本机工作台](http://localhost:18431/#/agent)。账号设置和求职记录保存在 Windows 用户数据目录 `%LOCALAPPDATA%\JobHuntBot Agent`。源码运行可以通过 `JOBHUNT_AGENT_DATA` 指定独立目录，通过 `JOBHUNT_AGENT_PORT` 指定端口。

### 连接账号和模型

进入「求职 Agent → 账号和模型」：

| 设置 | 操作 |
| --- | --- |
| BOSS 直聘 | 点「打开 BOSS 登录」，在专用 Chrome 里自行登录，再点「检查登录」。 |
| Gmail | 用启用了两步验证并支持应用专用密码的 Google 账号。把应用专用密码保存在本机用户环境变量里，例如 `JOBHUNT_MAIL_APP_PASSWORD`。填写 Gmail 地址和该变量名，然后点「验证并连接邮箱」。 |
| QQ 邮箱 | 在 QQ 邮箱开启 IMAP/SMTP 服务。把生成的授权码保存在本机用户环境变量里，再填写邮箱和变量名。 |
| 模型 | 选择 OpenAI 兼容、Claude Messages 或 Gemini GenerateContent。填写服务地址、模型名和密钥的用户环境变量名，例如 `JOBHUNT_AGENT_MODEL_KEY`。先测试连接，再保存。DeepSeek 选择 OpenAI 兼容。 |
| 求职档案 | 填写目标岗位、能用于写投递邮件的经历，以及本机简历 PDF 的绝对路径。 |
| 网站找岗 | 把 Brave Search API 密钥保存在 `JOBHUNT_AGENT_SEARCH_KEY`。要发邮件时先连接自己的邮箱。 |

在「面试邮件」可以手动检查，或开启自动整理。本机工作台运行期间会定期处理来信。模型在使用邮箱整理或找岗功能时，会接收用于判断的来信文本、岗位网页和必要的经历摘要。请根据自己的数据授权选择模型服务。

BOSS 每次筛选至多 10 个合适岗位并发站内招呼。邮件每次搜索至多准备 10 个通过来源核对的岗位，预览收件人、正文和 PDF 附件后，由使用者确认发送。显示的邮件回执是发信服务器的接收结果。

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

工具只读取指定的本机端口。返回数据会提供给连接的 AI 客户端，记录备注、会议信息链接、邮件正文和密钥留在工作台。真正发送、删除及确认由使用者在工作台完成。

运行 `npm --prefix mcp test` 可以用虚构记录检查模型客户端能否发现和调用三个工具。
