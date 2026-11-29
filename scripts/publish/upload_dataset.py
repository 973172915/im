# -*- coding: utf-8 -*-
"""把数据集发布到 ModelScope（repo_type=dataset）。

用法：
    $env:MODELSCOPE_API_TOKEN = "<token>"
    $env:MODELSCOPE_USER = "<用户名>"
    python scripts/publish/upload_dataset.py --dir F:\\modelscope-publish\\muixue-dataset-v5 \
        --name muixue-dataset-v5 --license cc-by-nc-4.0
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True, help="本地数据目录")
    ap.add_argument("--name", required=True, help="仓库名")
    ap.add_argument("--license", default="cc-by-nc-4.0")
    ap.add_argument("--message", default="发布数据集")
    args = ap.parse_args()

    token = os.environ.get("MODELSCOPE_API_TOKEN", "").strip()
    user = os.environ.get("MODELSCOPE_USER", "").strip()
    if not token or not user:
        print("请设置 MODELSCOPE_API_TOKEN 与 MODELSCOPE_USER")
        return 2

    folder = Path(args.dir)
    if not folder.exists():
        print("目录不存在:", folder)
        return 2

    from modelscope.hub.api import HubApi

    api = HubApi()
    api.login(token)

    repo_id = "%s/%s" % (user, args.name)
    print("=== %s ===" % repo_id)

    try:
        api.create_dataset(repo_id, visibility=5, license=args.license)
        print("已创建数据集仓库")
    except Exception as e:  # 已存在则忽略
        print("仓库已存在或创建跳过:", str(e)[:80])

    size = sum(f.stat().st_size for f in folder.rglob("*") if f.is_file())
    print("上传 %.1f MB …" % (size / 1024 / 1024))

    api.upload_folder(
        repo_id=repo_id,
        folder_path=str(folder),
        repo_type="dataset",
        commit_message=args.message,
    )
    print("完成: https://modelscope.cn/datasets/%s" % repo_id)
    return 0


if __name__ == "__main__":
    sys.exit(main())
