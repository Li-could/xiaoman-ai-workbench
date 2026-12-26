# 小满 AI · 电商客服工作台 3.4.0

Vue 3 工作台与买家咨询页，Node.js HTTP 服务，MySQL 持久化，可选 Redis 共享登录态。

> 准备上线前请先读 [生产发布与验收](docs/生产发布与验收.md)。发布包强制生产模式。已分发旧消息桥的店铺需要重置令牌并重新绑定扩展。

## 店铺与平台接入

平台的实际能力取决于授权和网关。淘宝 TOP 接口需要商家授权，订单事件与买家聊天消息需要分别接入。网页登录登记只记录店铺，不代表已经获得平台 API 权限。

| 功能 | 实现方式 |
|---|---|
| 添加店铺 | 左侧平台选择面板（10 个平台）+ 右侧内嵌官方登录页 |
| 淘宝 / 天猫 / 淘工厂 | **真实 TOP 开放平台 API**：店铺信息、订单、退款、商品、TMC 消息 |
| 其它平台 | 网页登录登记，界面明确标注「未接 API」，不生成假数据 |
| 店铺右键菜单 | 基础设置 / 导入知识 / AI管理中心 / 店铺设置 / 店铺后台 |
| 基础设置 | 8 种 AI 回复风格 + 回复热度 + 实时对话预览 |
| 导入知识 | CSV/TSV 上传、粘贴导入、模板下载，按商品ID+问题+答案入库 |
| AI管理中心 | 店铺知识列表：类型筛选、搜索、启用/关闭、删除 |
| 店铺设置 | 转接账号/话术/关键词、进线欢迎语、按订单状态的会话结束语、违禁词替换 |
| 店铺工作区 | 内置浏览器：左侧账号列表（登录中/未登录）、顶部工具栏与地址栏、右侧真实页面 |

**接入前必读**：[`docs/淘宝开放平台接入指引.md`](docs/淘宝开放平台接入指引.md)

平台凭据使用 AES-256-GCM 加密。开发环境可使用 `data/secret.key`，生产必须设置并备份独立的 `APP_SECRET`。旧库迁移需保留原密钥或重新授权。

## 一、本地开发

安装 Node.js 22.13+。在项目根目录复制 `.env.example` 为 `.env`，填入开发用 MySQL 账号和独立库名。仅本机体验可用 `DB_DRIVER=sqlite`。不要复用生产数据库或生产凭据。

```bash
npm ci --ignore-scripts
npm run dev
```

访问 `http://127.0.0.1:8787`。本机演示模式首次创建示例工作空间，可在登录页填充演示账号。有演示管理员时，注册用户作为该空间子账号加入，需管理员分配店铺和操作权限。生产关闭公开注册。

## 二、页面与路由

| 路由 | 页面 | 说明 |
|---|---|---|
| `/` | 落地页 | 产品介绍和登录入口 |
| `/login` | 登录 | 已登录会自动跳 `/app` |
| `/register` | 注册 | 限开发演示环境 |
| `/app` | 工作台 | 未登录跳 `/login`；登录后默认进入**数据概览**首页（店铺状态 + 6 大能力入口） |
| `/admin` | 后台管理 | 仅 `admin` 角色；概览 / 成员 / 店铺 / 操作日志 |

---

## 三、功能清单

### 工作台 `/app`

左侧导航按原产品结构分为 5 组：**工作台 / AI 控制中心 / AI 自动化 / 店铺运营 / 系统管理**。

- **数据概览（登录首页）**：顶部工作条（账号、添加店铺、待办、教程、设置、刷新、AI 余量）、左栏「店铺中 / 未登录」店铺切换、6 张能力卡片（多平台聚合 / 进化无限 / 数据同步 / 强大模型 / 风险监控 / 售后全能）、信任背书标签、客服协助（二维码）与使用教程
- **多店铺会话聚合**：4 平台统一收件箱、平台角标、未读计数、情绪标签（正/平/负）、客户标签、搜索、全部已读
- **聊天**：消息气泡（顾客 / AI / 人工）、订单卡片、快捷话术、Enter 发送、Shift+Enter 换行、转人工、演示用顾客追问
- **AI 自动回复**：结合店铺知识 + 当前订单上下文生成回复，SSE 逐字流式输出，可采纳 / 重新生成
- **AI 润色**：把草稿润色成亲切专业的客服话术
- **AI 文案生成**：商品标题 / 卖点 / 详情文案
- **售后助手**：6 类工单（退款/退货/物流异常/仅退款/纠纷）、处理时间线、AI 处理建议 + 安抚话术、状态流转（落库 + 留痕）
- **数据看板**：5 项 KPI + 双曲线趋势 + 平台环图 + 满意度趋势 + 店铺排行（纯手写 SVG，无图表库）
- **店铺管理**：店铺卡片（平台色标 / 账号 / 会话 / 消息 / 未读）、新增店铺、暂停或开启接待、删除、打开对应会话
- **对话质检**：AI 按响应时长 / 话术规范 / 情绪安抚 / 解决方案四维打分，风险会话标红，问题标签、顾客原话与回复对照、一键标记复核
- **知识管理**：店铺知识的新增 / 搜索 / 删除，快捷话术一览；AI 回复即时引用
- **AI Agent 工作流**：触发器 + 步骤链路可视化（触发 / 判断 / AI / 执行）、启用开关、运行次数与成功率、步骤说明展开
- **信息通知**：系统 / 预警 / 更新 / 套餐四类，未读红点、分类筛选、单条已读、全部已读
- **素材中心**：图片 / 视频 / 文档 / 文案分类、搜索、上传登记、删除
- **对话预警**：情绪激动、退款风险、超时未回复、敏感词、催发货；分级色条、一键「去会话」或标记处理
- **子账号管理**：成员列表（角色 / 状态 / 在线状态）、新增子账号、编辑、改角色、禁用启用、删除（管理员专属，非管理员显示权限提示）
- **AI 设置**：多厂商预设、Base URL / 模型 / API Key、连接测试、语气、temperature、自动化开关

### 后台管理 `/admin`
- **概览**：成员数、店铺数、会话数、消息数、工单数、AI 调用与采纳率、模型状态、工作空间信息
- **成员管理**：新增坐席（分配角色 / 初始密码）、编辑、禁用/启用、重置密码、删除（含「不能删自己」「至少保留一名管理员」保护）
- **店铺管理**：新增 / 编辑 / 删除店铺，平台色标自动匹配
- **操作日志**：登录、改配置、增删成员/店铺等操作留痕

---

## 四、技术架构

```
xiaoman-workbench/
├── server.js               # HTTP 入口：路由分发 / 静态服务 / 登录态校验
├── .env                    # 数据库与大模型配置（含密码，勿提交）
├── lib/
│   ├── db.js               # 双驱动数据层：MySQL 优先，SQLite 兜底；建表 + 通用查询
│   ├── env.js              # 零依赖 .env 读取
│   ├── mysql-client.js     # MySQL 同步客户端（SQL 方言翻译 + 同步桥主线程侧）
│   ├── mysql-worker.js     # MySQL 同步桥工作线程（mysql2 连接池）
│   ├── auth.js             # scrypt 密码哈希、Session、Cookie、校验
│   ├── seed.js             # 新租户种子数据 + 内置演示账号 + 老库升级
│   ├── seed-modules.js     # 扩展模块种子（质检/通知/素材/预警/工作流）
│   └── llm.js              # OpenAI 兼容代理（SSE 流式）+ 演示引擎
├── tools/
│   ├── db-check.js         # 数据库自检（驱动/目标/各表行数/中文往返）
│   ├── migrate-sqlite-to-mysql.js  # 老 SQLite 数据一次性迁到 MySQL
│   └── smoke-test.js       # 全链路回归测试（76 项，含多租户隔离）
├── public/
│   ├── index.html          # 落地页
│   ├── login.html          # 登录
│   ├── register.html       # 注册
│   ├── app.html            # 工作台（含数据概览 + 8 个扩展模块）
│   ├── admin.html          # 后台管理
│   ├── css/{app,auth,admin,console}.css
│   ├── js/{app,admin}.js
│   └── vendor/vue.global.prod.js
├── data/xiaoman.db         # 仅在回落到 SQLite 时生成
├── start.py                # PyCharm 一键启动器
└── 启动工作台.bat
```

- **前端**：Vue 3（本地 vendor，无构建步骤）+ 原生 CSS 设计系统 + 手写 SVG 图表
- **后端**：Node 原生 `http`（无 Express）；数据库访问层保持同步语义，业务代码简单直白
- **认证**：`scrypt` 加盐哈希 + 服务端 Session（`xm_session`，HttpOnly / SameSite=Strict / 7 天）
- **多租户**：所有业务表带 `tenant_id`，查询一律带租户条件，账号之间数据完全隔离

### 数据库连接（MySQL）

配置全部在 `.env`，也可用真实环境变量覆盖（部署时更安全）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DB_DRIVER` | `mysql` | `mysql` 走 MySQL；`sqlite` 强制用本地文件 |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `3306` | MySQL 地址 |
| `DB_USER` / `DB_PASSWORD` | `root` / — | 账号密码 |
| `DB_NAME` | `xiaoman` | 库名，不存在会自动创建 |
| `DB_STRICT` | `0` | `1` = 连不上直接报错，不回落 SQLite |

**为什么数据库访问是同步的**：整个业务代码（`server.js` 与 `lib/*.js`）共 90+ 处数据库调用，
原本按 `node:sqlite` 的同步语义编写。为避免把全部调用点改成 `async/await` 而漏 `await`
造成难排查的 bug，这里用 `worker_threads` + `SharedArrayBuffer/Atomics` 做了个**同步桥**
（`lib/mysql-worker.js`）：主线程把 SQL 发给工作线程后阻塞等待，工作线程用 `mysql2` 连接池
执行完再把结果抛回。对外 API 与原来完全一致（`all` / `get` / `run`），行为也一致——请求串行处理。

**SQL 方言适配**（`lib/mysql-client.js` 的 `translate()`）：
`INSERT OR IGNORE` → `INSERT IGNORE`；`ORDER BY rowid` → `ORDER BY seq`（每张需要的表都有自增 `seq` 列，
保持插入顺序语义）；MySQL 保留字 `read` / `key` 自动加反引号。业务代码里的 SQL 一行都不用改。

### 常用命令

```bash
npm test
npm run test:e2e
npm audit --omit=dev
npm run release:pack
```

回归自动启动临时测试库。打包需 Python 3.10+，结果放在 dist 目录。SQL 结构与增量建表逻辑见 `lib/db.js`，请在数据库副本上先验证迁移和回滚。

## 五、API 速查

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/register` | 仅开发演示注册 |
| POST | `/api/auth/login` | 登录（写 HttpOnly Cookie） |
| POST | `/api/auth/logout` | 登出（销毁 session） |
| GET | `/api/auth/me` | 当前登录用户 |
| POST | `/api/auth/password` | 修改密码（校验原密码） |
| GET | `/api/bootstrap` | 工作台一次性数据（用户/店铺/会话/工单/看板/AI 配置） |
| GET | `/api/overview` | 数据概览（店铺聚合统计、AI 余量、待办计数） |
| GET | `/api/qc` · POST `/api/qc/:id/review` | 对话质检列表 / 标记复核 |
| GET | `/api/notifications` · POST `/api/notifications/read-all` · POST `/api/notifications/:id/read` | 信息通知 |
| GET/POST | `/api/materials` · DELETE `/api/materials/:id` | 素材中心 |
| GET | `/api/alerts` · POST `/api/alerts/:id/handle` | 对话预警 / 处理 |
| GET | `/api/flows` · POST `/api/flows/:id/toggle` | AI Agent 工作流 / 启停 |
| POST | `/api/conversations/:id/messages` | 发送消息（`role=agent/customer`） |
| POST | `/api/conversations/:id/read` · `/api/conversations/read-all` | 已读 |
| POST | `/api/conversations/:id/status` | 转 AI / 人工 / 待接待 |
| POST | `/api/tickets/:id/status` · `/events` | 工单流转 / 追加处理记录 |
| GET/POST/PUT/DELETE | `/api/stores` | 店铺管理 |
| POST/DELETE | `/api/knowledge` · `/api/quick-replies` | 知识库 / 快捷话术 |
| GET | `/api/dashboard` | 看板（真实计数 + 运营基线） |
| GET/POST | `/api/ai/config` · `/api/ai/models` | 模型配置 / 模型列表 |
| POST | `/api/ai/chat`（别名 `/api/chat`） | SSE 流式对话 |
| POST | `/api/ai/adopt` | 记录 AI 建议被采纳（用于采纳率） |
| GET | `/api/admin/users` · `/api/admin/stats` · `/api/admin/logs` | 后台数据（仅 admin） |
| POST/PUT/DELETE | `/api/admin/users/:id` | 成员增改删（仅 admin） |

---

## 六、接入真实大模型

右上角「演示模式 · 去接入」→ **AI 设置**：

1. 选预设（DeepSeek / 通义千问 / Kimi / OpenAI）或自定义；
2. 填 **Base URL**、**模型**、**API Key**；
3. 「保存配置」→「测试连接」，显示连接成功即已切换真实模型。

| 厂商 | Base URL | 模型示例 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-chat` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| Kimi | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |

配置**按工作空间存储**（`settings` 表），Key 只在服务端、绝不下发浏览器。
部署环境可用环境变量做全局兜底：`LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY`。

---

## 七、部署

使用 [生产发布与验收](docs/生产发布与验收.md) 和 [.env.production.example](.env.production.example)。只将经过验证的候选包放入新的部署目录。首次通过 `npm run init:admin` 建立管理员，使用 `npm start` 启动集群。线上必须使用 MySQL、HTTPS 和独立加密密钥。

## 八、安全设计

- 密码使用 scrypt 加盐哈希。新建成员和修改密码需要 12 到 256 位，修改密码会撤销旧会话。
- 登录态由 SQL 或 Redis 管理，生产启用 Secure、HttpOnly、SameSite=Strict。买家咨询使用按店铺隔离的签名 Cookie。
- 在后端校验成员的模块、店铺与写权限。管理、回传重试和导出等操作记入审计日志。
- 生产环境不自动填充演示数据。未配置模型时停止自动回复，保留人工接待。

## 九、当前边界

- 接入第三方平台仍需要官方权限、接口适配及回执确认。浏览器消息桥依赖页面结构和浏览器在线状态。
- 大模型响应、语义向量和平台授权需要实际供应商联调。工单状态仅供内部处理，不会执行平台退款或生成真实物流。
- 自有咨询页和工作台支持图片互发。坐席可撤回 2 分钟内本人发出的消息。外部渠道需各自取得平台能力和权限。
- 邮件找回密码需在管理员验证成员邮箱后启用 SMTP。短信与微信登录需配置供应商并先绑定已有账号。账单仅作内部估算，未连接收款服务。暂不支持任意文件附件。

## 十、3.4.0 新增

- 点击工作台头像，进入「账号安全」。可修改密码，管理员启用腾讯云短信或微信网页授权后可绑定和解绑。解绑时所有设备退出登录。
- 管理员可在「账号安全与用量」查看 AI 调用明细、按月估算费用、导出 CSV、查看模型和店铺回传等配置。费用和调用上限由部署方按工作空间设置。
- 新增短信、微信回调、调用额度和跨租户账单测试。MySQL 演练覆盖独立备份还原，发布包测试包含并发只读请求。
- 详见 [上线检查记录](docs/小满AI-上线检查记录.md) 与 [生产配置和验收方法](docs/生产发布与验收.md)。

## 十一、3.3.0 新增

- 买家可以转人工，工作台收到一条转接提醒。买家图片交给人工查看，图片不发送给模型。
- 上传静态 JPG、PNG 或 WebP，最多 5 MB。图片重新编码并按会话验证访问，撤回后原地址失效。
- 登录页新增找回密码，需设置 PASSWORD_RESET_EMAIL 和 SMTP。链接 15 分钟内有效，只能用一次。
- 数据库自检跟随当前表结构。SQLite 迁移会检查重复记录是否相同，保留冲突处的原数据并报告失败。
- 验收脚本、配置项和数据处理边界见 [生产发布与验收](docs/生产发布与验收.md)。

## 十二、3.2.0 已完成的扩展

| 模块 | 入口与能力 |
|---|---|
| 消息同步 | 店铺消息接收，Webhook 去重、签名回传、重试与失败状态 |
| 客服协作 | 会话领取、指派、创建工单与按优先级跟踪时限 |
| 知识检索 | 问答和文档在线编辑，同步更新索引，结合店铺知识回答 |
| 敏感词质检 | 可配置词库、命中预警与人工复核 |
| 报表 | 会话、工单和质检的权限范围内 CSV 导出 |
| 多语言 | 买家咨询页支持中文、英文，工作台保留中文 |
| 共享会话 | SQL 或 Redis 登录态、多进程与依赖健康检查 |
