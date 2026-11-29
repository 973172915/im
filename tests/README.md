# tests

网关的离线单测，不依赖模型与网络。

```bash
# 需要 pytest（不在运行依赖里）
pip install pytest
python -m pytest tests/ -q
```

不装 pytest 也可以直接跑：

```bash
python - <<'PY'
import sys, inspect
sys.path.insert(0, "tests")
import test_ai_gateway as t
for name, fn in inspect.getmembers(t, inspect.isfunction):
    if name.startswith("test_"):
        fn(); print("PASS", name)
PY
```

## 覆盖内容

| 用例 | 验证点 |
| --- | --- |
| `test_estimate_tokens` | token 估算（中文 1 字≈1 token） |
| `test_build_messages_injects_persona` | persona 注入到 system |
| `test_build_messages_drops_empty` | 空消息被丢弃 |
| `test_privacy_prefers_device` | `privacy=True` 强制端侧 |
| `test_device_forced` | `INFERENCE_MODE=device` 不走云端 |
| `test_long_context_goes_cloud` | 超预算上下文路由到云端 |
| `test_long_context_without_cloud_falls_back` | 无云端时降级回端侧 |
