# -*- coding: utf-8 -*-
"""意图分类 prompt 长度 vs 准确率/延迟（端侧）。"""
import json
import statistics
import time

import httpx

DEVICE = "http://127.0.0.1:9000/v1"
MODEL = "qwen3-4b-roleplay"

CASES = [
    ("怎么加好友？", "howto"),
    ("能视频通话吗", "howto"),
    ("上次那个群怎么弄", "howto"),
    ("这个软件支持导出记录吗", "howto"),
    ("语音为什么没声音", "howto"),
    ("怎么邀请人进群", "howto"),
    ("你还记得我养了什么吗", "recall"),
    ("我之前说过我加班多吗", "recall"),
    ("我们上次聊到哪了", "recall"),
    ("今天好累啊", "chat"),
    ("你真好", "chat"),
    ("你觉得我这个人怎么样", "chat"),
    ("周末想去爬山", "chat"),
    ("你是谁", "chat"),
]

P0 = """你是意图分类器，只输出一个标签：howto / recall / chat

howto = 询问本产品（灵犀 IM）怎么用：加好友、建群、发消息、未读、朗读、密码、导出、视频通话等
recall = 询问过去聊过的内容：你还记得…、上次…、我之前说过…
chat = 其他：情绪、闲聊、评价、问候

示例：
怎么加好友 → howto
能视频通话吗 → howto
你还记得我养猫吗 → recall
今天好累 → chat
你觉得我这个人怎么样 → chat

用户：{t}
标签："""

P1 = """只输出标签：howto（问产品怎么用）/ recall（问过去聊过的事）/ chat（其他）
用户：{t}
标签："""

P2 = """判断意图，只输出 howto / recall / chat 之一。
howto = 问这个产品怎么用；recall = 问过去聊过的事；chat = 闲聊情绪
用户：{t}
标签："""


def classify(client, prompt: str, text: str):
    t0 = time.perf_counter()
    buf, first = "", 0.0
    payload = {
        "model": MODEL,
        "messages": [{"role": "user", "content": prompt.format(t=text)}],
        "max_tokens": 8, "temperature": 0.0, "stream": True,
    }
    with client.stream("POST", f"{DEVICE}/chat/completions", json=payload, timeout=None) as r:
        for line in r.iter_lines():
            if not line.startswith("data:"):
                continue
            d = line[5:].strip()
            if d == "[DONE]":
                break
            obj = json.loads(d)
            piece = ((obj.get("choices") or [{}])[0].get("delta") or {}).get("content") or ""
            if piece:
                if not first:
                    first = (time.perf_counter() - t0) * 1000
                buf += piece
                low = buf.lower()
                for lab in ("howto", "recall", "chat"):
                    if lab in low:
                        return lab, first, len(prompt.format(t=text))
    return "", first, len(prompt.format(t=text))


def main():
    with httpx.Client() as c:
        # 预热
        classify(c, P1, "你好")
        for name, prompt in (("P0 246字", P0), ("P1 极简", P1), ("P2 简版", P2)):
            ok, lats = 0, []
            for text, truth in CASES:
                lab, first, plen = classify(c, prompt, text)
                if lab == truth:
                    ok += 1
                lats.append(first)
            print("%-10s prompt≈%d字  准确率 %2d/%2d = %3.0f%%  首token 中位 %.0f ms"
                  % (name, plen, ok, len(CASES), ok / len(CASES) * 100, statistics.median(lats)))


if __name__ == "__main__":
    main()
