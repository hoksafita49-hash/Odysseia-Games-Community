"""按锁文件核验 npm 发布包。只读归档与声明，不展开文件，不运行包内程序。"""

import base64
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tarfile
from urllib.error import URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
DOCS = ROOT / "docs/licenses"
PACKAGE = r"(?:@[a-z0-9._-]+/)?[a-z0-9._-]+@[0-9][a-zA-Z0-9.+-]*"
FILE = re.compile(
    r"(?:^|[/.-])(?:licen[cs]es?|notices?|credits|copyright(?:notice)?|"
    r"third[-_ ]?party(?:notices?|noticetext|[-_ ]?licenses)?|patents|copying|authors)(?:[-./]|$)",
    re.I,
)
MB = 1024 * 1024


def normalize(text):
    return "\n".join(line.rstrip() for line in text.splitlines()).strip("\n")


def download(url):
    for attempt in range(3):
        try:
            with urlopen(url, timeout=90) as response:
                if response.url != url:
                    raise ValueError("npm 发布包地址发生变更")
                data = response.read(96 * MB + 1)
                if len(data) > 96 * MB:
                    raise ValueError("发布包超出核验大小限制")
                return data
        except (TimeoutError, URLError):
            if attempt == 2:
                raise
    raise RuntimeError("未读到发布包")


def inspect(key, integrity, declaration, notices):
    name, version = key.rsplit("@", 1)
    filename = name.split("/")[-1] + "-" + version + ".tgz"
    raw = download(f"https://registry.npmjs.org/{name}/-/{filename}")
    if base64.b64encode(hashlib.sha512(raw).digest()).decode() != integrity:
        raise ValueError("与锁文件的 SHA-512 不符")
    manifest = None
    checked = 0
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as archive:
        for item in archive:
            if not item.isfile():
                continue
            path = item.name.partition("/")[2]
            readme = name in ("pg-types", "pgpass") and path.lower() == "readme.md"
            if path != "package.json" and not readme and not FILE.search(path):
                continue
            if item.size > 8 * MB:
                raise ValueError("需人工核验大文件")
            data = archive.extractfile(item).read()
            if path == "package.json":
                if manifest is not None:
                    raise ValueError("清单重复")
                manifest = json.loads(data)
                continue
            if path.endswith(".gz"):
                with gzip.GzipFile(fileobj=io.BytesIO(data)) as compressed:
                    data = compressed.read(8 * MB + 1)
                if len(data) > 8 * MB:
                    raise ValueError("需人工核验压缩声明")
            text = data.decode("utf-8-sig")
            if readme:
                text = re.split(r"^## license\s*$", text, flags=re.M | re.I)[-1].strip()
            if not text.strip() or normalize(text) not in notices:
                raise ValueError(f"需复核声明 {path}")
            checked += 1
    if not manifest or (manifest["name"], manifest["version"]) != (name, version):
        raise ValueError("包名或版本与锁文件不符")
    if manifest.get("license") != declaration:
        raise ValueError("包内许可与索引不同")
    if not checked and key not in notices:
        raise ValueError("缺少补充声明")
    return checked, len(raw)


def main():
    lock = (ROOT / "pnpm-lock.yaml").read_text("utf-8")
    rows = re.findall(
        rf"^  '?({PACKAGE})'?:\n    resolution: \{{integrity: sha512-([A-Za-z0-9+/]{{86}}==)\}}$",
        lock, re.M,
    )
    index = (DOCS / "README.md").read_text("utf-8")
    declarations = dict(re.findall(
        rf"^\| \[({PACKAGE})\]\([^)]+\) \| [^|]+ \| ([^|]+) \|", index, re.M,
    ))
    if not rows or len(rows) != lock.count("    resolution:") or len(rows) != len(declarations):
        sys.exit("锁文件格式或索引数量变更，请重新核验。")
    if {key for key, _ in rows} != declarations.keys():
        sys.exit("索引与锁文件中的包不一致。")
    notices = "\n".join(
        normalize((DOCS / f"{target}.txt").read_text("utf-8"))
        for target in ("server", "browser", "tools")
    )
    failed = 0
    files = 0
    size = 0
    with ThreadPoolExecutor(4) as pool:
        jobs = {
            key: pool.submit(inspect, key, digest, declarations[key], notices)
            for key, digest in rows
        }
        for key, job in jobs.items():
            try:
                count, length = job.result()
                files += count
                size += length
            except (OSError, ValueError, KeyError, tarfile.TarError) as error:
                print(f"{key} 核验失败，{error}", file=sys.stderr)
                failed += 1
    if failed:
        sys.exit(f"{failed} 个发布包未通过核验。")
    print(f"已核验 {len(rows)} 个 npm 发布包，{size} 字节，匹配 {files} 份包内声明。")
    print("文件内注释、外部补充授权和实际分发内容仍需结合来源表复核。")


if __name__ == "__main__":
    main()
