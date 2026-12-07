# -*- coding: utf-8 -*-
"""端到端：经 IM 发消息给沐雪，验证模型意图识别是否生效。"""
from __future__ import annotations

import json
import time
import urllib.request

BASE = "http://127.0.0.1:3000"


def req(path, method="GET", body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    r = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(r, timeout=30) as resp:
        return json.loads(resp.read().decode())


def wait_ai(token, conv, after_id, timeout=120):
    """等沐雪回复，返回 (content, 耗时秒)"""
    t0 = time.time()
    while time.time() - t0 < timeout:
        msgs = req("/api/conversations/%s/messages?limit=6" % conv, token=token)["messages"]
        ai = [m for m in msgs if m["senderKind"] == "ai" and m["id"] > after_id]
        if ai:
            return ai[-1]["content"], time.time() - t0
        time.sleep(0.5)
    return "", time.time() - t0


def main():
    login = req("/api/auth/login", "POST", {"username": "alice_demo", "password": "123456"})
    token = login["token"]
    convs = req("/api/conversations", token=token)["conversations"]
    conv = next(c["id"] for c in convs if any(m.get("username") == "ai_muxue" for m in c["members"]))
    print("沐雪会话:", conv[:12])

    cases = [
        ("能视频通话吗", "howto：应回固定引导「问小知」"),
        ("你还记得我养了什么吗", "recall：应触发情景检索"),
        ("今天好累啊", "chat：正常生成"),
    ]
    for text, note in cases:
        before = req("/api/conversations/%s/messages?limit=5" % conv, token=token)["messages"]
        last = max([m["id"] for m in before], default=0)
        t0 = time.time()
        req("/api/conversations/%s/messages" % conv, "POST", {"content": text}, token=token)
        reply, waited = wait_ai(token, conv, last)
        print("\n[%s]  %s" % (text, note))
        print("  回复: %s" % reply)
        print("  端到端: %.1f s（含分类 + 生成）" % (time.time() - t0))


if __name__ == "__main__":
    main()
