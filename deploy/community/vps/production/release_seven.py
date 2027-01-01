"""七款离线打包器。仅由独立的固定版本构建镜像调用。"""
import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from release import pack

if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("head", "tree", "source_hash"):
        parser.add_argument(key)
    print(json.dumps(pack(Path.cwd(), seven=True, **vars(parser.parse_args()))))
