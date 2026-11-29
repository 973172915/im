# 实测：本地 IM + v5 模型
# 用法：python tools/run_demo.py            （会依次测网关/IM/TTS/记忆）
import json
import urllib.request

GATEWAY = "http://127.0.0.1:9200/v1/reply"
WEB = "http://127.0.0.1:3000"
PERSONA = "你是一个名为沐雪的可爱AI女孩子"


def sse_reply(prompt: str) -> str:
    body = json.dumps({
        "messages": [{"role": "user", "content": prompt}],
        "persona": PERSONA, "session_id": "demo", "max_tokens": 64,
    }).encode()
    req = urllib.request.Request(GATEWAY, data=body, headers={"Content-Type": "application/json"})
    text, decision = "", "?"
    with urllib.request.urlopen(req, timeout=180) as r:
        for raw in r:
            line = raw.decode("utf-8", "ignore").strip()
            if not line.startswith("data:"):
                continue
            evt = json.loads(line[5:].strip())
            if evt.get("type") == "delta":
                text += evt.get("text", "")
            elif evt.get("type") == "route":
                decision = evt.get("decision")
            elif evt.get("type") == "done":
                break
    return "[%s] %s" % (decision, text)


def main() -> None:
    prompts = ["在吗", "今天好累啊", "叫我老公", "你是谁"]
    print("=== 端侧推理（v5 int4）===")
    for p in prompts:
        print("  你: %s\n  沐雪: %s\n" % (p, sse_reply(p)))

    print("=== IM 接口 ===")
    body = json.dumps({"username": "alice_demo", "password": "123456"}).encode()
    req = urllib.request.Request(WEB + "/api/auth/login", data=body,
                                 headers={"Content-Type": "application/json"})
    login = json.loads(urllib.request.urlopen(req, timeout=30).read())
    headers = {"Authorization": "Bearer " + login["token"]}
    convs = json.loads(urllib.request.urlopen(
        urllib.request.Request(WEB + "/api/conversations", headers=headers), timeout=30).read())
    print("  登录: %s | 会话数: %d" % (login["user"]["nickname"], len(convs["conversations"])))
    mem = json.loads(urllib.request.urlopen(
        urllib.request.Request(WEB + "/api/memory", headers=headers), timeout=30).read())
    print("  长期记忆: %d 条" % mem["count"])
    for item in mem.get("items", [])[:3]:
        print("    - %s（命中 %d 次）" % (item["content"], item["usedCount"]))


if __name__ == "__main__":
    main()
