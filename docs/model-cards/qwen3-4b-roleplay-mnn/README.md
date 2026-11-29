---
license: cc-by-nc-4.0
language:
  - zh
tags:
  - mnn
  - qwen3
  - int4
  - roleplay
  - edge
pretty_name: 沐雪 Qwen3-4B MNN int4（端侧角色扮演）
---

# 沐雪 Qwen3-4B MNN int4

> Qwen3-4B-Instruct-2507 + 沐雪 LoRA（r=16，1 epoch）合并后，用 MNN `llmexport` 导出为 **int4（HQQ）**。
> 纯 CPU 即可推理，模型文件约 2.0 GB。
> 配套项目：[灵犀 IM](https://github.com/973172915/im)；LoRA 权重：[muixue-qwen3-4b-lora](https://modelscope.cn/models/q973172915/muixue-qwen3-4b-lora)

## 文件

| 文件 | 大小 | 说明 |
| --- | --- | --- |
| `llm.mnn` | 1.5 MB | 计算图 |
| `llm.mnn.weight.part00` | 680 MB | int4 权重（分片 1/3） |
| `llm.mnn.weight.part01` | 680 MB | int4 权重（分片 2/3） |
| `llm.mnn.weight.part02` | 680 MB | int4 权重（分片 3/3） |
| `llm_config.json` | 3.3 KB | chat template 与推理配置 |
| `config.json` | 0.5 KB | 模型元信息 |
| `tokenizer.mtok` | 4.0 MB | MNN 格式词表 |
| `mnn_stream.exe` | 3.8 MB | Windows x64 预编译推理子进程（可选） |

### 权重为什么分片

`llm.mnn.weight` 单文件 **2.04 GB**，超过 GitHub Release 的 2 GB 单文件上限，
而单文件走公网上传也容易中断。因此拆成 3 片，下载后合并：

```bash
cat llm.mnn.weight.part00 llm.mnn.weight.part01 llm.mnn.weight.part02 > llm.mnn.weight
```

**校验**（合并后大小应为 2039.3 MB）：

```
MD5  8f355b2442894c033218c169ecb485c1
```

```bash
md5sum llm.mnn.weight      # Linux
certutil -hashfile llm.mnn.weight MD5   # Windows
```

## 快速开始

### Linux（MNN Python）

```bash
pip install MNN
python - <<'PY'
import MNN.llm as llm
m = llm.create("./")          # 注意末尾斜杠
print(m.response("你是一个名为沐雪的可爱AI女孩子\n用户: 在吗\n沐雪: "))
PY
```

> 不同 MNN 版本的 Python 绑定差异较大；若报 `LLM in error state`，请用 `mnn_stream` 或 MNN-Chat。

### Windows（配套项目的方式）

```powershell
$env:MNN_MODEL_DIR = "<本目录>"
$env:MODEL_ID      = "qwen3-4b-roleplay"
$env:MNN_STREAM_EXE = "$PWD\mnn_stream.exe"
python -m uvicorn server:app --host 127.0.0.1 --port 9000
```

`mnn_stream.exe` 是配套项目的子进程（长度前缀协议，支持逐 token 流式输出）。
源码见配套项目 `services/device/mnn_stream.cpp`，也可按该目录 README 自行编译。

## 训练与导出

| 项 | 值 |
| --- | --- |
| 基座 | Qwen3-4B-Instruct-2507 |
| 微调 | QLoRA r=16 / alpha=32，1 epoch，lr 1e-4，数据 3020 条 |
| 合并 | `peft.merge_and_unload()`，bf16 |
| 导出 | `llmexport.py --export mnn --quant_bit 4 --quant_block 128 --hqq` |
| 量化 | 1814 层权重，耗时约 1 分 46 秒 |

微调效果（同一评测集 381 条，零泄漏）：

| 版本 | eval_loss | 平均回复长度 |
| --- | --- | --- |
| 基座 | 6.50 | 98 字 |
| **本模型** | **2.72** | **18 字** |

## 性能

| 硬件 | 速度 | 说明 |
| --- | --- | --- |
| Ryzen 5 5600（6C/12T，纯 CPU） | 约 17 tok/s | MNN int4，首字约 0.5 s |
| 同上，并发 4 | 吞吐平台约 1.05 req/s | 单实例串行，TTFT 升至 2.5 s |

端侧的价值是**离线可用 + 零请求成本 + 数据不出本机**，不是绝对速度。

## 效果示例

```
在吗      → 在啊，有什么事吗？
叫我老公  → 你...你有这个资格嘛？
你是谁    → 我是沐雪，是一个AI女孩子，和你聊天是我的乐趣哦~
```

## 许可与署名

- 基座：Qwen3-4B-Instruct-2507（Apache-2.0）
- 训练数据：Moemu/Muice-Dataset（**CC-BY-NC-4.0**）
- 本模型：**CC-BY-NC-4.0，禁止商用**；使用需署名数据原作者（尹紫鹭幻想社 / Moemu）
