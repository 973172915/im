# -*- coding: utf-8 -*-
"""单条消息端到端计时：发一条，等沐雪回复稳定，打印耗时。"""
from __future__ import annotations

import json
import sys
import time
import urllib.request

BASE = "http://127.0.0.1:3000"


def req(path, method="GET", body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    r = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(r, timeout=60) as resp:
        return json.loads(resp.read().decode())


def main():
    text = sys.argv[1] if len(sys.argv) > 1 else "在吗"
    login = req("/api/auth/login", "POST", {"username": "alice_demo", "password": "123456"})
    token = login["token"]
    convs = req("/api/conversations", token=token)["conversations"]
    conv = next(c["id"] for c in convs if any(m.get("username") == "ai_muxue" for m in c["members"]))

    msgs = req("/api/conversations/%s/messages?limit=3" % conv, token=token)["messages"]
    last = max([m["id"] for m in msgs], default=0)
    print("发送: %s（当前最后一条 id=%s）" % (text, last))

    t0 = time.time()
    req("/api/conversations/%s/messages" % conv, "POST", {"content": text}, token=token)
    print("已提交: +%.1fs" % (time.time() - t0))

    seen = None
    quiet_until = 0.0
    while time.time() - t0 < 180:
        cur = req("/api/conversations/%s/messages?limit=5" % conv, token=token)["messages"]
        ai = [m for m in cur if m["senderKind"] == "ai" and m["id"] > last]
        if ai:
            if seen != ai[-1]["id"]:
                seen = ai[-1]["id"]
                print("沐雪回复: +%.1fs  %s" % (time.time() - t0, ai[-1]["content"][:40]))
                quiet_until = time.time() + 2
            elif time.time() >= quiet_until:
                break
        time.sleep(0.4)

    print("端到端总耗时: %.1fs" % (time.time() - t0))


if __name__ == "__main__":
    main()
