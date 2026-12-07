# -*- coding: utf-8 -*-
"""意图识别 A/B：规则 vs 模型，对比准确率与延迟。

对比两条管线（端侧 MNN，:9000）：
  A 规则：正则判断 → howto 直接固定话术；recall/chat 调模型生成
  B 模型：先让模型输出标签（temperature=0，≤6 token）→ 同样分流

指标：
  - 分类准确率（对 24 条人工标注）
  - 分类耗时
  - 用户感知首字延迟（分类耗时 + 生成 TTFT）
  - 总耗时

用法：
    python scripts/intent_ab.py                 # 全部
    python scripts/intent_ab.py --runs 2        # 每条跑 2 次取均值
"""
from __future__ import annotations

import argparse
import json
import re
import statistics
import time
from pathlib import Path

import httpx

DEVICE = "http://127.0.0.1:9000/v1"
MODEL = "qwen3-4b-roleplay"

# ---------------- 标注集 ----------------
LABELED = [
    # howto（问产品怎么用）
    ("怎么加好友？", "howto"),
    ("在哪看未读消息", "howto"),
    ("怎么创建群聊", "howto"),
    ("朗读按钮在哪", "howto"),
    ("忘记密码怎么办", "howto"),
    ("能视频通话吗", "howto"),
    ("怎么邀请人进群", "howto"),
    ("上次那个群怎么弄", "howto"),        # 正则大概率漏判：群 ≠ 群聊
    ("语音为什么没声音", "howto"),
    ("这个软件支持导出记录吗", "howto"),
    # recall（问过去的事）
    ("你还记得我养了什么吗", "recall"),
    ("我之前说过我加班多吗", "recall"),
    ("记不记得我猫叫什么", "recall"),
    ("我们上次聊到哪了", "recall"),
    ("你还记得我说的话吗", "recall"),
    ("忘了吗，我说过我不喜欢咖啡", "recall"),
    # chat（闲聊/情绪）
    ("今天好累啊", "chat"),
    ("你真好", "chat"),
    ("陪我聊会天吧", "chat"),
    ("我升职了！", "chat"),
    ("晚安", "chat"),
    ("你是谁", "chat"),
    ("你觉得我这个人怎么样", "chat"),
    ("周末想去爬山", "chat"),
]

HOWTO = re.compile(r"怎么|怎样|如何|在哪|哪里|能不能|可不可以|支持|请问|求助")
PRODUCT = re.compile(
    r"好友|群聊|建群|拉人|消息|未读|已读|朗读|语音|记忆|注册|登录|密码|头像|设置|离线|在线|说明|手册|历史记录"
)
RECALL = re.compile(r"还记得|记得|记不记得|上次|之前|我说过|忘了吗|我说的话|聊过|那次")

CANNED = "这个你可以问小知哦，它专门管说明书～"
PERSONA = "你是一个名为沐雪的可爱AI女孩子"

MODEL_PROMPT = """判断用户这句话的意图，只输出一个英文标签：
howto = 询问本产品怎么用（加好友、建群、朗读、密码等）
recall = 询问过去聊过的事情（你还记得…）
chat = 其他闲聊
只输出标签，不要解释。

用户：{text}
标签："""


def rule_intent(text: str) -> tuple[str, float]:
    t0 = time.perf_counter()
    if HOWTO.search(text) and PRODUCT.search(text):
        label = "howto"
    elif RECALL.search(text):
        label = "recall"
    else:
        label = "chat"
    return label, (time.perf_counter() - t0) * 1000


def model_intent(client: httpx.Client, text: str) -> tuple[str, float]:
    t0 = time.perf_counter()
    r = client.post(
        f"{DEVICE}/chat/completions",
        json={
            "model": MODEL,
            "messages": [{"role": "user", "content": MODEL_PROMPT.format(text=text)}],
            "max_tokens": 6,
            "temperature": 0.0,
            "stream": False,
        },
        timeout=120,
    )
    dt = (time.perf_counter() - t0) * 1000
    try:
        content = r.json()["choices"][0]["message"]["content"].strip().lower()
    except Exception:
        return "chat", dt
    for label in ("howto", "recall", "chat"):
        if label in content:
            return label, dt
    return "chat", dt


def generate_ttft(client: httpx.Client, text: str) -> tuple[float, float, str]:
    """返回 (ttft_ms, total_ms, reply)"""
    t0 = time.perf_counter()
    ttft = 0.0
    out: list[str] = []
    payload = {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": PERSONA},
            {"role": "user", "content": text},
        ],
        "max_tokens": 40,
        "temperature": 0.7,
        "stream": True,
    }
    with client.stream("POST", f"{DEVICE}/chat/completions", json=payload, timeout=None) as r:
        for line in r.iter_lines():
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                obj = json.loads(data)
            except json.JSONDecodeError:
                continue
            delta = (obj.get("choices") or [{}])[0].get("delta") or {}
            piece = delta.get("content")
            if piece:
                if ttft == 0.0:
                    ttft = (time.perf_counter() - t0) * 1000
                out.append(piece)
    return ttft, (time.perf_counter() - t0) * 1000, "".join(out)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", type=int, default=1, help="每条跑几次取均值")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    cases = LABELED[: args.limit] if args.limit else LABELED
    rows = []

    with httpx.Client() as client:
        # 预热
        print("预热模型…")
        generate_ttft(client, "你好")

        for i, (text, truth) in enumerate(cases, 1):
            rule_lbl, rule_ms = rule_intent(text)
            model_lbl, model_ms = model_intent(client, text)

            # A 规则管线：分类后按规则分流
            a_ttft = rule_ms
            a_total = rule_ms
            if rule_lbl != "howto":
                g_ttft, g_total, _ = generate_ttft(client, text)
                a_ttft += g_ttft
                a_total += g_total

            # B 模型管线：分类（模型）后同样分流
            b_ttft = model_ms
            b_total = model_ms
            if model_lbl != "howto":
                g_ttft, g_total, _ = generate_ttft(client, text)
                b_ttft += g_ttft
                b_total += g_total

            row = {
                "text": text,
                "truth": truth,
                "rule_label": rule_lbl,
                "model_label": model_lbl,
                "rule_ok": rule_lbl == truth,
                "model_ok": model_lbl == truth,
                "rule_cls_ms": round(rule_ms, 2),
                "model_cls_ms": round(model_ms, 1),
                "a_ttft_ms": round(a_ttft, 1),
                "b_ttft_ms": round(b_ttft, 1),
                "a_total_ms": round(a_total, 1),
                "b_total_ms": round(b_total, 1),
            }
            rows.append(row)
            print(
                "[%2d] %-18s 真值=%-6s 规则=%-6s%s 模型=%-6s%s  首字 A=%.0f B=%.0f ms"
                % (
                    i, text[:18], truth,
                    rule_lbl, "✓" if row["rule_ok"] else "✗",
                    model_lbl, "✓" if row["model_ok"] else "✗",
                    a_ttft, b_ttft,
                )
            )

    def avg(key: str) -> float:
        return statistics.mean(r[key] for r in rows)

    rule_acc = sum(r["rule_ok"] for r in rows) / len(rows)
    model_acc = sum(r["model_ok"] for r in rows) / len(rows)
    print("\n=== 汇总（%d 条）===" % len(rows))
    print("准确率：规则 %.0f%% | 模型 %.0f%%" % (rule_acc * 100, model_acc * 100))
    print("分类耗时：规则 %.2f ms | 模型 %.0f ms" % (avg("rule_cls_ms"), avg("model_cls_ms")))
    print("首字延迟：A规则 %.0f ms | B模型 %.0f ms（+%.0f ms，%.0f%%）" % (
        avg("a_ttft_ms"), avg("b_ttft_ms"),
        avg("b_ttft_ms") - avg("a_ttft_ms"),
        (avg("b_ttft_ms") / avg("a_ttft_ms") - 1) * 100 if avg("a_ttft_ms") else 0,
    ))
    print("总耗时：A规则 %.0f ms | B模型 %.0f ms" % (avg("a_total_ms"), avg("b_total_ms")))

    mism = [r for r in rows if not r["rule_ok"]]
    if mism:
        print("\n规则判错的：")
        for r in mism:
            print("  %-20s 真值=%s 规则=%s" % (r["text"], r["truth"], r["rule_label"]))
    mism2 = [r for r in rows if not r["model_ok"]]
    if mism2:
        print("\n模型判错的：")
        for r in mism2:
            print("  %-20s 真值=%s 模型=%s" % (r["text"], r["truth"], r["model_label"]))

    out = Path(__file__).resolve().parents[1] / "docs" / "data" / "intent_ab.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps(
            {
                "cases": len(rows),
                "rule_acc": round(rule_acc, 3),
                "model_acc": round(model_acc, 3),
                "avg_rule_cls_ms": round(avg("rule_cls_ms"), 2),
                "avg_model_cls_ms": round(avg("model_cls_ms"), 1),
                "avg_a_ttft_ms": round(avg("a_ttft_ms"), 1),
                "avg_b_ttft_ms": round(avg("b_ttft_ms"), 1),
                "avg_a_total_ms": round(avg("a_total_ms"), 1),
                "avg_b_total_ms": round(avg("b_total_ms"), 1),
                "rows": rows,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print("\n明细写入", out)


if __name__ == "__main__":
    main()
