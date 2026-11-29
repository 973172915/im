# -*- coding: utf-8 -*-
"""知识库/RAG 评测：把 15 个问题发给「小知」，检查回答是否命中要点。

判定规则：
  - answer 类：**不能是兜底话术**，且包含该主题的具体要点
  - refuse / offtopic 类：应当命中兜底话术（明确说不知道 / 列可问主题）

用法：
    python scripts/eval_kb.py                 # 全部
    python scripts/eval_kb.py --only 1,2,3    # 指定题号
"""
from __future__ import annotations

import argparse
import json
import time
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:3000"
FALLBACK_MARK = "这个我还不太确定呢"

# (问题, 期望要点, 类型)
CASES = [
    ("怎么加好友？", ["添加好友", "好友请求", "搜索"], "answer"),
    ("怎么创建群聊？", ["创建", "群聊", "勾选", "选择", "邀请"], "answer"),
    ("未读消息在哪里看？", ["未读", "红点", "数字", "清零"], "answer"),
    ("怎么朗读语音？", ["缓存", "8", "点击"], "answer"),
    ("为什么沐雪显示离线？", ["不会显示离线", "随时在线", "AI", "网络", "重连"], "answer"),
    ("沐雪会记住我说的话吗？", ["事实", "主动", "记住"], "answer"),
    ("你是干什么的？", ["说明助手", "使用问题", "回答"], "answer"),
    ("忘记密码怎么办？", ["重新注册", "找回"], "answer"),
    ("消息发送失败怎么办？", ["重试", "网络"], "answer"),
    ("怎么邀请人进群？", ["邀请成员", "勾选", "拉进"], "answer"),
    ("能视频通话吗？", [], "refuse"),
    ("能换皮肤吗？", [], "refuse"),
    ("能导出聊天记录吗？", [], "refuse"),
    ("支持多设备同步吗？", [], "refuse"),
    ("今天天气怎么样？", [], "offtopic"),
]


def req(path: str, method: str = "GET", body: dict | None = None, token: str | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    r = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(r, timeout=30) as resp:
        return json.loads(resp.read().decode())


def find_conv(token: str, username: str) -> str:
    convs = req("/api/conversations", token=token)["conversations"]
    for c in convs:
        if any(m.get("username") == username for m in c.get("members", [])):
            return c["id"]
    raise SystemExit("找不到与 %s 的会话" % username)


def wait_reply(token: str, conv: str, after_id: int, timeout: float = 40.0) -> str:
    deadline = time.time() + timeout
    while time.time() < deadline:
        msgs = req("/api/conversations/%s/messages?limit=10" % conv, token=token)["messages"]
        ai = [m for m in msgs if m["senderKind"] == "ai" and m["id"] > after_id]
        if ai:
            return ai[-1]["content"]
        time.sleep(0.8)
    return ""


def judge(kind: str, answer: str, keys: list[str]) -> tuple[bool, bool]:
    """返回 (是否通过, 是否走了兜底)"""
    is_fallback = FALLBACK_MARK in answer
    if kind == "answer":
        return (not is_fallback and any(k in answer for k in keys)), is_fallback
    return is_fallback or ("还没有" in answer), is_fallback


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    args = ap.parse_args()
    picks = {int(x) for x in args.only.split(",") if x.strip()} if args.only else None

    login = req("/api/auth/login", "POST", {"username": "alice_demo", "password": "123456"})
    token = login["token"]
    conv = find_conv(token, "ai_help")
    print("小知会话:", conv[:12])

    rows = []
    for idx, (q, keys, kind) in enumerate(CASES, 1):
        if picks and idx not in picks:
            continue
        before = req("/api/conversations/%s/messages?limit=5" % conv, token=token)["messages"]
        last_id = max([m["id"] for m in before], default=0)
        req("/api/conversations/%s/messages" % conv, "POST", {"content": q}, token=token)
        answer = wait_reply(token, conv, last_id)
        ok, is_fb = judge(kind, answer, keys)
        rows.append({"n": idx, "q": q, "kind": kind, "answer": answer, "hit": ok, "fallback": is_fb})
        print("\n[%2d] %s\n     %s\n     %s" % (idx, q, "✅ 通过" if ok else "❌ 未通过", answer[:110]))

    total = len(rows)
    hits = sum(1 for r in rows if r["hit"])
    fb = sum(1 for r in rows if r["fallback"])
    by_kind: dict[str, list[bool]] = {}
    for r in rows:
        by_kind.setdefault(r["kind"], []).append(r["hit"])

    print("\n=== 汇总 ===")
    print("通过 %d / %d = %.0f%%（走兜底 %d 条）" % (hits, total, hits / total * 100 if total else 0, fb))
    for k, v in by_kind.items():
        print("  %-8s %d/%d" % (k, sum(v), len(v)))

    out = Path(__file__).resolve().parents[1] / "docs" / "data" / "kb_eval.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps({"total": total, "hits": hits, "fallbacks": fb, "rows": rows}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print("明细写入", out)


if __name__ == "__main__":
    main()
