---
license: cc-by-nc-4.0
language:
  - zh
tags:
  - conversational
  - roleplay
  - chinese
  - sft
pretty_name: 沐雪对话数据集 v5（Muice 重建，按对话切分）
---

# 沐雪对话数据集 v5

从 [Moemu/Muice-Dataset](https://huggingface.co/datasets/Moemu/Muice-Dataset) 重建的单角色中文对话训练集，
配套项目：[灵犀 IM](https://github.com/973172915/im)，配套模型：[沐雪 Qwen3-4B LoRA](https://modelscope.cn/models/q973172915/muixue-qwen3-4b-lora)。

## 文件

| 文件 | 说明 |
| --- | --- |
| `train_v5.jsonl` | 3020 条训练样本 |
| `eval_v5.jsonl` | 381 条评测样本 |
| `stats.json` | 构建统计 |
| `build_dataset_v5.py` | 构建脚本（含硬校验） |

格式（与 `transformers` 直接对接）：

```json
{"messages": [{"role": "user", "content": "在吗"}, {"role": "assistant", "content": "在呀~"}],
 "meta": {"id": "dfaebd267cf8", "kind": "single", "turns": 2, "system_hint": "muxue"}}
```

## 相比原始数据做了什么

| 处理 | 数量 |
| --- | --- |
| 原始对话 | 3637 段 |
| 丢弃：回复 >150 字（小作文） | 130 段 |
| 丢弃：回复 ≤2 字（噪声） | 18 段 |
| 丢弃：`<生成推文: …>` 类模板任务 | 333 段 |
| 去重后单轮样本 | 3020（含 293 条多轮） |

**关键：评测集与训练集的用户句零重叠**（按对话切分，重叠样本循环挪回训练集），
避免"评测集见过答案"导致 loss 虚低。

## 四道硬校验（脚本内置，不通过直接退出）

1. 每条样本以 assistant 结尾（否则没有监督 token）
2. 消息里不得残留 `<|im_end|>` 等特殊 token（会和 chat template 重复）
3. assistant 内容非空
4. train / eval 的用户句零重叠

## 统计

| 项 | 值 |
| --- | --- |
| 训练样本 | 3020 |
| 评测样本 | 381 |
| 多轮占比 | 9.7% |
| 回复长度 | mean 25.1 / p50 18 / p95 74 / max 147 |
| 最长样本 token | 107（max_len 1024 不截断） |

## 复现

```bash
python build_dataset_v5.py --input train_all.jsonl --out-dir data/v5 --eval-ratio 0.15
```

原始数据需自行从 Muice-Dataset 获取（见下）。

## 许可与署名

- 原始数据：**Moemu/Muice-Dataset，CC-BY-NC-4.0**
- 本重建集同样为 **CC-BY-NC-4.0，禁止商用**
- 使用时请保留原作者署名（尹紫鹭幻想社 / Moemu），并注明为清洗与重新切分的衍生版本
