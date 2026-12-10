# 灵犀 IM · 带 AI 好友的实时聊天应用

[![CI](https://github.com/973172915/im/actions/workflows/ci.yml/badge.svg)](https://github.com/973172915/im/actions/workflows/ci.yml)

> 一个可跑通的 IM 产品：前端 Next.js，后端自建推理网关，**AI 好友不是调 API，而是自己微调的 4B 模型**，可选配自己训练的 GPT-SoVITS 音色。

**核心**：从对话数据 → LoRA 微调 → 端侧/云端推理 → IM 产品接入，全链路自己实现。

![聊天界面](docs/images/im-chat-reply.png)

---

## 功能

### IM 基础能力

| 模块 | 能力 |
| --- | --- |
| 账号 | 注册 / 登录，scrypt 加盐哈希，HTTP-only Cookie 会话 |
| 好友 | 搜索、申请、接受/拒绝、双向自动成为好友 |
| 会话 | 单聊、群聊（建群 / 邀请） |
| 实时 | Socket.io 消息即达、正在输入、在线状态 |
| 消息 | 未读计数、自动已读、历史分页、日期分隔、连续消息分组 |
| 可靠性 | Socket 自动重连；发送失败可重试，`clientMsgId` 幂等去重（不会重复入库/重复显示）；未读按 `lastReadAt` 计算 |

### AI 好友（本项目重点）

| 能力 | 说明 |
| --- | --- |
| 流式回复 | SSE 逐字推送，前端打字机效果 |
| 角色扮演 | 微调后的 4B 模型，固定人设「沐雪」 |
| 双后端 | 端侧 MNN int4（离线可用）/ 云端 vLLM（A10 实测：TTFT 41 ms、66 tok/s） |
| 路由三档 | `device` / `cloud` / `auto`；**`auto` 目前只按隐私标记和上下文长度分流**（超预算且配置了云端才走 cloud），按问题类型分流尚未实现 |
| 长期记忆 | 跨会话记住用户事实，关键词召回 + 时间衰减（[设计](docs/memory.md)） |
| 上下文管理 | 按 token 预算截断，溢出内容压缩成滚动摘要（[设计](docs/context.md)） |
| 语音合成 | 自训练 GPT-SoVITS 音色（本地 CPU 可跑），可回退 edge-tts |
| 意图识别 | 模型分类 `howto / recall / chat`（端侧约 2s），超时回退正则 |
| **说明助手（RAG）** | 同一模型 + 产品手册知识库，「小知」回答加好友/建群/朗读等使用问题（[设计](docs/rag.md)） |

---

## 架构

```
┌─────────────────────────────────────────────┐
│  浏览器（Next.js 16 + React 19）              │
│  ├─ 聊天界面 / 好友列表 / 群聊               │
│  └─ Socket.io 客户端（实时消息 + 正在输入）   │
└───────────────┬─────────────────────────────┘
                │
┌───────────────▼─────────────────────────────┐
│  Next.js 服务端                              │
│  ├─ API 路由（Auth / 会话 / 消息）           │
│  ├─ Prisma + SQLite（用户、消息、会话）       │
│  └─ AI 好友编排（ai-agent.ts）               │
└───────────────┬─────────────────────────────┘
                │  SSE / JSON
┌───────────────▼─────────────────────────────┐
│  ai-gateway（FastAPI :9200）                 │
│  ├─ 无状态推理网关                            │
│  ├─ 路由：auto / device / cloud              │
│  └─ 统一 OpenAI 兼容协议                     │
└───────┬───────────────────────┬─────────────┘
        │                       │
┌───────▼────────┐    ┌─────────▼───────────┐
│ device :9000   │    │ cloud vLLM :8000     │
│ MNN 4B int4    │    │ 4B + LoRA（bf16）    │
│ 本地 CPU 推理  │    │ GPU 推理             │
└────────────────┘    └─────────────────────┘
```

---

## 自训练模型

| 模型 | 用途 | 数据 | 下载 |
| --- | --- | --- | --- |
| **沐雪 Qwen3-4B LoRA** | AI 好友对话 | 3020 条对话（CC-BY-NC） | [ModelScope](https://modelscope.cn/models/q973172915/muixue-qwen3-4b-lora) · [Release](https://github.com/973172915/im/releases/download/v1/lora_v5_e1.tar.gz) |
| **大肥鱼 GPT-SoVITS v2** | 语音合成音色 | 145 条语音 / 18.5 分钟（CC-BY-NC） | [ModelScope](https://modelscope.cn/models/q973172915/dafeiyu-gpt-sovits-voice) · [Release](https://github.com/973172915/im/releases/download/v1/voice_model_dafeiyu.tar.gz) |
| **沐雪 Qwen3-4B MNN int4** | 端侧离线推理 | 同上 | [ModelScope](https://modelscope.cn/models/q973172915/qwen3-4b-roleplay-mnn) |

配套资源：

| 资源 | 说明 | 下载 |
| --- | --- | --- |
| **沐雪对话数据集 v5** | 按对话切分、零泄漏的 3020/381 条 | [ModelScope Dataset](https://modelscope.cn/datasets/q973172915/muixue-dataset-v5) |
| **mnn_stream.exe** | 端侧推理子进程（Windows x64 预编译） | [Release](https://github.com/973172915/im/releases/download/v1/mnn_stream.exe) |

> Release 里的 `lora_v4_slim.tar.gz` 是早期版本（r=8、2 epoch、2474 条数据），仅留档；当前请用上面的 v5。
> 模型与数据均为非商业用途（CC-BY-NC-4.0），需署名数据原作者。
> 权重大文件放在 ModelScope（MNN 权重 2.04GB，超过 Release 单文件 2GB 上限，故分 3 片，合并方式见模型卡）。

### 对话模型要点

- 基座：Qwen3-4B-Instruct-2507，QLoRA 4bit（nf4 + double quant），target 覆盖 q/k/v/o + gate/up/down
- 超参：**r=16，alpha=32，lr=1e-4，1 epoch**（3020 条、188 步/epoch）
- **关键修复**：`<|im_end|>` 必须计入 loss，否则模型不会停止（会无限重复）
- 效果：基座 **eval_loss 6.50 → 2.72**，平均回复 98 字 → **18 字**，会拒绝越界请求

![v5 eval loss](docs/images/eval_v5.png)

> 收益在第 1 轮就吃完：continue 训练到第 3 轮 eval 反弹到 2.95，且行为退化（说教、出戏）。
> 早期 v4 的 loss 曲线（r=8 / 2 epoch）见 [docs/training.md](docs/training.md)。

### 音色模型要点

- 底模：GPT-SoVITS v2final
- 训练：SoVITS 10 epoch + GPT 10 epoch，单卡 A10 约 4 分钟
- 数据：145 条中文语音，统一 32kHz 单声道
- 输出：32kHz 合成音频，参考音频 3–10 秒

> 两个模型均为非商业用途（CC-BY-NC-4.0），音色数据来自 B 站 UP 主「尹紫鹭幻想社」。

---

## 快速开始

### 0. 环境要求

| 依赖 | 版本 | 用途 |
| --- | --- | --- |
| Node.js | 20+ | Next.js 16 前端与 API |
| **bun** | 1.x | `chat-service`（Socket.io）用 `bun --watch` 运行 |
| Python | 3.10+ | `device` / `voice` / `embed` 三个推理服务 |
| 模型权重 | — | 见上方「自训练模型」，端侧 MNN 2GB、音色 230MB |

> 不装 Python 也能看界面：`start-all.ps1` 会跳过缺失的语音/向量/端侧服务，聊天与好友功能照常，
> 但 AI 回复会失败；若只想看对话流程，可用 `MOCK_AI=1` 单独起网关（返回固定模拟回复）。

### 1. 安装依赖

```bash
npm install
# 复制环境变量文件（Windows PowerShell 用 copy，或直接手动复制）
cp .env.example .env
npx prisma generate
npx prisma db push
```

### 2. 初始化演示数据

```bash
npm run seed        # 创建演示账号与 AI 好友
```

### 3. 一键启动（推荐）

```powershell
.\scripts\dev\start-all.cmd     # 启动全部服务（等效于下面的 ps1，且不受执行策略限制）
.\scripts\dev\stop-all.cmd      # 停止全部服务

# 也可直接跑 ps1（若提示禁止运行脚本，先 Set-ExecutionPolicy -Scope CurrentUser RemoteSigned）
.\scripts\dev\start-all.ps1
```

### 4. 导入产品知识库（首次一次，供「小知」使用）

需要 embed 服务（:9300）已启动：

```powershell
npx tsx scripts/import-kb.ts    # docs/kb/im-manual.md → 41 个知识块
```

> 改了手册内容后重跑一次即可（全量重建，不会重复堆积）。

脚本会依次拉起 7 个服务并打印状态：

| 端口 | 服务 | 说明 |
| --- | --- | --- |
| 9880 | GPT-SoVITS | 音色合成（CPU 加载约 4 分钟，最先启动） |
| 9100 | TTS 服务 | 封装音色引擎，失败回退 edge-tts |
| 9300 | embed | bge-small-zh 向量服务（记忆语义召回） |
| 9000 | device | MNN 4B int4 端侧推理 |
| 9200 | ai-gateway | 无状态推理网关（端云路由） |
| 3003 | chat-service | Socket.io 实时消息 |
| 3000 | Next.js | 前端与业务 API |

日志在 `logs/`，PID 记录在 `.dev-pids.json`。也可 `-SkipVoice` 跳过语音。

### 5. 手动启动单个服务

```bash
npm run dev                          # 仅前端
cd services/ai_gateway && python app.py     # 仅网关（MOCK_AI=1 可无模型）
```

### 6. 接入真实模型（可选）

```bash
# 端侧：MNN 4B int4
MNN_MODEL_DIR=<模型目录> python -m uvicorn server:app --port 9000

# 云端：vLLM
vllm serve <模型目录> --port 8000

# 网关切到对应模式
INFERENCE_MODE=device   # 或 cloud / auto
DEVICE_BASE_URL=http://127.0.0.1:9000/v1
CLOUD_BASE_URL=http://127.0.0.1:8000/v1
```

---

## 演示账号

| 用户名 | 密码 | 昵称 |
| --- | --- | --- |
| `alice_demo` | `123456` | 灵儿 |
| `bob_demo` | `123456` | 小智 |

登录后好友列表里有两个 AI 好友：

| 好友 | 定位 | 适合问 |
| --- | --- | --- |
| **沐雪** | 陪伴型角色，短句、会撒娇、记得你说过的事 | 「今天好累啊」「我养了一只猫」 |
| **小知** | 说明助手，RAG 检索产品手册 | 「怎么加好友」「怎么建群」「能视频通话吗」 |

---

## 技术栈

| 层 | 选型 |
| --- | --- |
| 前端 | Next.js 16、React 19、Tailwind CSS |
| 实时 | Socket.io |
| 数据 | Prisma + SQLite |
| 认证 | scrypt + HTTP-only Cookie |
| 推理网关 | FastAPI + SSE |
| 端侧推理 | MNN（int4 量化） |
| 云端推理 | vLLM |
| 微调 | transformers + PEFT（QLoRA） |
| 语音 | GPT-SoVITS / edge-tts |
| 知识库/RAG | bge-small-zh（512 维）+ 主题词门控 + 余弦检索 |

---

## 文档

| 文档 | 内容 |
| --- | --- |
| [API 文档](docs/api.md) | 全部接口、Socket 事件、推理服务、调用示例 |
| [性能压测](docs/benchmark.md) | 端侧 TTFT/吞吐/并发退化实测与分析 |
| [架构设计](docs/architecture.md) | 分层、数据模型、消息链路、端云路由、可靠性 |
| [上下文管理](docs/context.md) | token 预算、滚动摘要、情景检索、向量召回 |
| [长期记忆](docs/memory.md) | 事实抽取、召回打分、注入措辞实验 |
| [说明助手 RAG](docs/rag.md) | 知识库分块、主题词门控、15 题评测 100% |
| [模型训练](docs/training.md) | QLoRA 与 GPT-SoVITS 的配置、结果、踩坑 |
| [微调方案 v5](docs/finetune-plan.md) | 基线、扫描与结论：数据→基线→扫描→评测→导出 |
| [部署说明](docs/deploy.md) | 最小启动、三种推理后端、验收清单 |
| [模型卡](docs/model-cards/) | 四个已发布模型/数据集的说明 |

---

## 界面

| 登录 | 聊天（桌面） | 
| --- | --- |
| ![登录](docs/images/im-login.png) | ![聊天](docs/images/im-chat-reply.png) | 

说明助手「小知」（同一个 4B 模型 + 产品手册 RAG）：

![说明助手](docs/images/im-help.png)

> 截图由 `node scripts/screenshot.mjs` 用无头 Edge 真实登录后自动生成。

---

## 目录结构

单仓一体化：前端、服务、训练脚本同仓。

```
lingxi-im/
├── src/                     # Next.js 前端与 API
│   ├── app/                 # 页面与路由
│   ├── components/im/       # 聊天界面
│   ├── hooks/               # Socket.io 与状态钩子
│   ├── lib/
│   │   ├── ai-agent.ts      # AI 好友编排（流式 + 记忆注入）
│   │   ├── memory.ts        # 事实记忆（抽取/召回）
│   │   ├── context.ts       # token 预算与滚动摘要
│   │   ├── recall.ts        # 情景检索（词法 + 向量）
│   │   ├── kb.ts            # 产品知识库检索（主题词门控 + 向量）
│   │   ├── ai-agents.ts     # 两个内置 AI 的 persona 配置
│   │   ├── embed.ts         # 向量服务客户端
│   │   └── auth.ts          # 会话与密码
│   └── store/               # 前端状态
├── prisma/schema.prisma     # 数据模型
├── mini-services/
│   └── chat-service/        # Socket.io 服务
├── services/                # Python 推理服务
│   ├── ai_gateway/          # 统一推理入口（SSE + 路由）
│   ├── device/              # 端侧 MNN 4B int4
│   ├── voice/               # 语音合成（edge / GPT-SoVITS）
│   └── embed/               # 文本向量（bge-small-zh）
├── training/                # 模型训练与数据处理
│   ├── train_lora.py        # QLoRA 微调（--eval-only / --log-jsonl）
│   ├── build_dataset_v5.py  # 数据重建（当前流程，含 4 道硬校验）
│   ├── build_dataset.py     # v4 数据流程（历史）
│   ├── audit_dataset.py     # 数据体检
│   └── merge_lora.py        # 合并权重
├── scripts/
│   ├── dev/                 # 一键启停（start-all / stop-all）
│   ├── bench/               # 推理压测（TTFT / 吞吐）
│   ├── publish/             # 发布到 ModelScope
│   ├── plot_loss.py         # 训练曲线
│   ├── eval_behavior.py     # 行为对比评测
│   ├── import-kb.ts         # 手册 → 知识库（切块 + 编码）
│   ├── seed-agents.ts       # 创建沐雪/小知并补齐好友关系
│   ├── eval_kb.py           # RAG 15 题评测
│   ├── postbuild.mjs        # standalone 产物拷贝
│   └── screenshot.mjs       # 无头 Edge 自动截图
├── tests/                   # 网关离线单测（pytest）
├── docs/                    # 设计文档
│   └── kb/im-manual.md      # 产品使用手册（知识库来源）
├── db/                      # SQLite 运行时数据（不入库）
└── logs/                    # 服务日志（不入库）
```

---

## 性能

端侧 4B int4（Ryzen 5 5600，纯 CPU，无 GPU）：

| 并发 | TTFT p50 | TTFT p95 | 总延迟 p50 | 吞吐 |
| --- | --- | --- | --- | --- |
| 1 | 0.55 s | 0.68 s | 1.02 s | 0.98 req/s |
| 2 | 1.34 s | 1.49 s | 1.80 s | 1.13 req/s |
| 4 | 2.52 s | 3.29 s | 2.86 s | 1.05 req/s |

- 生成速度恒定 **~17 tok/s**，并发只带来排队（单实例无 continuous batching）
- 网关转发开销 **~0.12 s**（0.42 → 0.55 s）
- 详细方法与分析见 [性能压测](docs/benchmark.md)

---

## 已知限制

- AI 好友是小模型（4B），事实类问题会答错
- **端云路由只实现了一半**：`auto` 仅按隐私和上下文长度分流，按问题类型（闲聊 vs 事实/计算）分流尚未实现；云端 vLLM 已在 A10 实测性能，网关云端链路由本地 mock 验证（路由 + 失败回退），**未做公网端到端**
- 端侧推理实测约 17 tok/s（CPU），长回复仍偏慢；并发 4 时 TTFT 升至 2.5 s
- 语音合成在 CPU 上约 8–20 秒/句（GPU 可实时），已做文件缓存，重复文本秒出
- 断网时的消息会标"发送失败"，需手动点重试（未做后台自动重发队列）
- 记忆召回的检索是词法级，语义相近但字面不同的提问会漏（如「养宠物」→「养猫」）
- 演示数据为公开角色语料，模型不可商用

---

## 许可与致谢

- 代码：MIT
- 对话训练数据：[Muice](https://github.com/Muice-Project)（CC-BY-NC）
- 音色训练数据：`YinZilu/da-fei-yu-girl-voice-zh`（CC-BY-NC-4.0，尹紫鹭幻想社）
- 基座模型：Qwen3-4B-Instruct-2507（Apache-2.0）
- 语音框架：GPT-SoVITS（MIT）
