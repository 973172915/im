# -*- coding: utf-8 -*-
"""验证网关的端云路由与失败回退（配 scripts/mock_cloud.py 使用）。

    python scripts/gateway_route_check.py --privacy     # 应走 device
    python scripts/gateway_route_check.py --long        # 长上下文，应走 cloud
"""
from __future__ import annotations

import argparse
import json
import time

import httpx

GATEWAY = "http://127.0.0.1:9200"


def call(messages: list[dict], privacy: bool, timeout: float = 120):
    payload = {
        "messages": messages,
        "persona": "你是一个名为沐雪的可爱AI女孩子",
        "session_id": "route-check",
        "max_tokens": 40,
        "temperature": 0.7,
        "privacy": privacy,
    }
    routes: list[dict] = []
    text = ""
    done = ""
    err = ""
    t0 = time.perf_counter()
    first = 0.0
    with httpx.Client(timeout=timeout) as c:
        with c.stream("POST", f"{GATEWAY}/v1/reply", json=payload) as r:
            for line in r.iter_lines():
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data:
                    continue
                evt = json.loads(data)
                if evt.get("type") == "route":
                    routes.append(evt)
                elif evt.get("type") == "delta":
                    if not first:
                        first = (time.perf_counter() - t0) * 1000
                    text += evt.get("text", "")
                elif evt.get("type") == "done":
                    done = evt.get("decision", "")
                elif evt.get("type") == "error":
                    err = evt.get("message", "")
    return routes, text, done, err, round((time.perf_counter() - t0) * 1000, 1), round(first, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--privacy", action="store_true", help="隐私模式，应强制端侧")
    ap.add_argument("--long", action="store_true", help="超预算上下文，应走云端")
    args = ap.parse_args()

    if args.privacy:
        messages = [{"role": "user", "content": "在吗" * 50}]
        privacy = True
    else:
        # 约 2000 字 ≈ 2000 token，超过 1200 预算
        messages = [{"role": "user", "content": "我想聊聊最近的工作和生活。" * 130}]
        privacy = False

    routes, text, done, err, ms, first = call(messages, privacy)
    print("路由事件:")
    for r in routes:
        print("  - decision=%s reasons=%s" % (r.get("decision"), "；".join(r.get("reasons") or [])))
    print("最终 decision:", done or "(无)")
    print("首字 %.0f ms / 总 %.0f ms" % (first, ms))
    print("错误:", err or "无")
    print("回复片段:", (text[:40] + "…") if len(text) > 40 else text)


if __name__ == "__main__":
    main()
