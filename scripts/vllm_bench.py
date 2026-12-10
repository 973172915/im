# -*- coding: utf-8 -*-
"""vLLM / 任意 OpenAI 兼容端点的性能评测：TTFT、吞吐、并发。

用法：
    python scripts/vllm_bench.py --base-url http://127.0.0.1:18000/v1 --model muixue-4b
    python scripts/vllm_bench.py --base-url ... --model ... --concurrency 4 --runs 3

输出：逐条结果 + 汇总（TTFT 中位/p90、tokens/s、并发吞吐），并写 docs/data/vllm_bench.json
"""
from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import time
from pathlib import Path

import httpx

PROMPTS = [
    "在吗",
    "今天好累啊",
    "你真好",
    "陪我聊会天吧",
    "我升职了！",
    "晚安",
    "周末想去爬山",
    "我最近总失眠",
    "给我讲个笑话",
    "你觉得我这个人怎么样",
    "外面下雨了",
    "明天要早起",
]

PERSONA = "你是一个名为沐雪的可爱AI女孩子"


async def one(client: httpx.AsyncClient, base: str, model: str, text: str, max_tokens: int):
    t0 = time.perf_counter()
    first = 0.0
    chunks = 0
    chars = 0
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": PERSONA},
            {"role": "user", "content": text},
        ],
        "max_tokens": max_tokens,
        "temperature": 0.7,
        "stream": True,
    }
    async with client.stream("POST", f"{base}/chat/completions", json=payload) as r:
        r.raise_for_status()
        async for line in r.aiter_lines():
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                obj = json.loads(data)
            except json.JSONDecodeError:
                continue
            piece = ((obj.get("choices") or [{}])[0].get("delta") or {}).get("content") or ""
            if piece:
                if not first:
                    first = (time.perf_counter() - t0) * 1000
                chunks += 1
                chars += len(piece)
    total = (time.perf_counter() - t0) * 1000
    return {"prompt": text, "ttft_ms": round(first, 1), "total_ms": round(total, 1),
            "chars": chars, "chunks": chunks}


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--runs", type=int, default=1, help="每条 prompt 重复次数")
    ap.add_argument("--concurrency", type=int, default=1)
    ap.add_argument("--max-tokens", type=int, default=64)
    args = ap.parse_args()

    base = args.base_url.rstrip("/")
    async with httpx.AsyncClient(timeout=180) as client:
        # 预热
        await one(client, base, args.model, "你好", 8)

        rows = []
        for _ in range(args.runs):
            sem = asyncio.Semaphore(args.concurrency)

            async def task(text: str):
                async with sem:
                    return await one(client, base, args.model, text, args.max_tokens)

            started = time.perf_counter()
            rows.extend(await asyncio.gather(*[task(p) for p in PROMPTS]))
            wall = time.perf_counter() - started

    ttfts = [r["ttft_ms"] for r in rows]
    totals = [r["total_ms"] for r in rows]
    chars = sum(r["chars"] for r in rows)
    # 中文约 1 字 1 token，作为近似
    tps = chars / (sum(totals) / 1000) if totals else 0

    print("模型:", args.model, "| 并发:", args.concurrency, "| 样本:", len(rows))
    print("TTFT   中位 %.0f ms | p90 %.0f ms | 最小 %.0f" % (
        statistics.median(ttfts), sorted(ttfts)[int(len(ttfts) * 0.9) - 1], min(ttfts)))
    print("总耗时 中位 %.0f ms" % statistics.median(totals))
    print("吞吐   单请求平均 %.1f token/s（按字符数估算）" % tps)
    print("并发   墙钟 %.1f s，等效 %.2f req/s" % (wall, len(rows) / wall))

    out = Path(__file__).resolve().parents[1] / "docs" / "data" / "vllm_bench.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        "base_url": base,
        "model": args.model,
        "concurrency": args.concurrency,
        "runs": args.runs,
        "n": len(rows),
        "ttft_median_ms": round(statistics.median(ttfts), 1),
        "ttft_p90_ms": round(sorted(ttfts)[int(len(ttfts) * 0.9) - 1], 1),
        "total_median_ms": round(statistics.median(totals), 1),
        "tokens_per_sec_est": round(tps, 1),
        "req_per_sec": round(len(rows) / wall, 2),
        "rows": rows,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print("明细写入", out)


if __name__ == "__main__":
    asyncio.run(main())
