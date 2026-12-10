# -*- coding: utf-8 -*-
"""假的"云端 vLLM"：OpenAI 兼容接口，用于验证网关的 cloud 路由与失败回退。

    MOCK_MODE=ok    正常流式返回（默认）
    MOCK_MODE=fail  一律 500，用于验证回退
    MOCK_MODE=slow  返回 200 但流里报错（模拟中途断流）

    python scripts/mock_cloud.py --port 18000
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

MODE = os.environ.get("MOCK_MODE", "ok")
HITS = {"count": 0}
TEXT = "我是云端模型，回答来自 A10 上的 vLLM。"

app = FastAPI(title="Mock Cloud vLLM")


@app.get("/healthz")
def healthz():
    return {"ok": True, "mode": MODE, "hits": HITS["count"]}


@app.get("/stats")
def stats():
    return {"hits": HITS["count"], "mode": MODE}


@app.post("/v1/chat/completions")
async def chat(request: Request):
    HITS["count"] += 1
    if MODE == "fail":
        return JSONResponse({"error": {"message": "mock cloud failure"}}, status_code=500)

    body = await request.json()
    if not body.get("stream"):
        return {
            "choices": [{"message": {"role": "assistant", "content": TEXT}}],
            "model": body.get("model", "mock"),
        }

    async def gen():
        for ch in TEXT:
            yield "data: " + json.dumps(
                {"choices": [{"index": 0, "delta": {"content": ch}}]}, ensure_ascii=False
            ) + "\n\n"
            await asyncio.sleep(0.01)
        if MODE == "slow":
            raise RuntimeError("mock stream broke")
        yield "data: [DONE]\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream")


if __name__ == "__main__":
    import uvicorn

    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=18000)
    args = ap.parse_args()
    uvicorn.run(app, host="127.0.0.1", port=args.port)
