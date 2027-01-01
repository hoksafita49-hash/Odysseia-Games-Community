"""一次性离线核验。只接受固定输入，不连接 GitHub、站点或任何部署接口。"""
import argparse
from dataclasses import asdict, replace
import gzip
from hashlib import sha1
import io
import json
from pathlib import Path
import re
import sys
import tarfile
from time import time

if __name__ == "__main__":
    # 支持 python3 -I -B。调用者必须使用独立核定的工具副本。
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from builder import Build, MAX, MiB, offline_build, settings
from gate import Gate, Trust, digest, require
from package import verify
from source import files, review


def unique(items):
    result = dict(items)
    require(len(result) == len(items))
    return result


def read_file(path, limit):
    path = Path(path)
    require(not path.is_symlink() and path.is_file() and 0 < path.stat().st_size <= limit)
    with path.open("rb") as stream:
        body = stream.read(limit + 1)
    require(0 < len(body) <= limit)
    return body


def source_check(body, ticket, tree):
    """对 Git tar.gz 逐件核对版本、完整路径、权限和 Git 对象。全程不在宿主解压。"""
    with gzip.GzipFile(fileobj=io.BytesIO(body)) as stream:
        raw = stream.read(160 * MiB + 1)
    require(len(raw) <= 160 * MiB)
    seen = set()
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
        require(archive.pax_headers.get("comment") == ticket.sha)
        for item in archive:
            name = item.name
            require(name and "\\" not in name and not set(name.split("/")) & {"", ".", ".."}
                    and name not in seen)
            if item.isdir():
                continue
            require(name in tree and item.isreg() and not item.sparse and item.size < 8 * MiB)
            data = archive.extractfile(item).read()
            # Git 的对象标识仅用于对应树中条目。整个输入另以独立的 SHA-256 锁定。
            key = sha1(b"blob %d\0" % len(data) + data, usedforsecurity=False).hexdigest()
            mode = "100755" if item.mode & 0o111 else "100644"
            require(tree[name] == (mode, key))
            seen.add(name)
    require(seen == tree.keys())


def check(packet, approval, payload, rebuild=False, clock=time):
    require(isinstance(approval, str) and re.fullmatch("[0-9a-f]{64}", approval)
            and digest(packet) == approval)
    info = json.loads(packet, object_pairs_hook=unique)
    require(set(info) == {"format", "trust", "reads", "ticket", "previous",
                          "origin", "image", "source", "archive"}
            and info["format"] == "odysseia-offline-1")
    records = info["reads"]
    require(type(records) is dict)
    gate = Gate(Trust(**info["trust"]), read=lambda path: records[path], clock=clock)
    ticket = gate.verify()
    require(asdict(ticket) == info["ticket"] and ticket.sha != info["previous"])
    notices = review(gate.get, info["previous"], ticket)
    if not notices:
        return {"status": "skipped", "message": "仅说明变动，无需构建。"}
    origin, image = info["origin"], info["image"]
    settings(ticket, origin, image)
    require(re.fullmatch("[a-f0-9]{64}", info["source"]))
    if rebuild:
        require(info["archive"] is None and len(payload) < 48 * MiB
                and digest(payload) == info["source"])
        source_check(payload, ticket, files(gate.get, ticket.tree))
        build = offline_build(ticket, origin, image, payload)
    else:
        require(re.fullmatch("[a-f0-9]{64}", info["archive"]))
        build = Build(ticket, origin, image, info["source"], payload, info["archive"])
    verify(build, ticket, origin, image, notices)
    require(build.source == info["source"] and gate.verify() == ticket)
    return {"status": "checked", "sha": ticket.sha, "tree": ticket.tree,
            "archive": build.checksum, "boundary": "systemd + Worker",
            "message": "仅输入快照和产物通过核对。未连接现场，未授权切换。"}


def sample(now):
    from rehearsal import BEFORE, IMAGE, ORIGIN, Fixture, iso, simulate_build

    f = Fixture()
    f.pr["merged_at"] = iso(now - 180)
    f.ci["created_at"] = iso(now - 160)
    f.signal["created_at"] = iso(now - 10)
    trust = replace(f.trust, since=now - 300)
    ticket = Gate(trust, f.read, lambda: now).verify()
    build = simulate_build(ticket, ORIGIN, IMAGE)
    info = dict(format="odysseia-offline-1", trust=asdict(trust),
                reads={f.trust.repository + key: val for key, val in f.data.items()},
                ticket=asdict(ticket), previous=BEFORE, origin=ORIGIN, image=IMAGE,
                source=build.source, archive=build.checksum)
    return json.dumps(info, separators=(",", ":")).encode("utf8"), build.archive


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        # 未知选项和缺少参数也返回同一种拒绝结果，不回显调用者提供的值。
        raise ValueError("参数不符合离线核验要求")


def run(argv):
    parser = Arguments(description=__doc__, allow_abbrev=False)
    parser.add_argument("--example", action="store_true", help="仅演练内置样本")
    parser.add_argument("--save-example", type=Path, help="仅把合成样本写入一个新目录")
    parser.add_argument("--packet", type=Path, help="独立核定的只读输入 JSON")
    parser.add_argument("--sha256", help="从独立可信渠道得到的输入文件 SHA-256")
    parser.add_argument("--bundle", type=Path, help="已导出的候选外包")
    parser.add_argument("--source", type=Path, help="在隔离 Linux 构建机断网重建核准的 Git 归档")
    args = parser.parse_args(argv)
    if args.example:
        require(not any((args.packet, args.sha256, args.bundle, args.source)))
        packet, payload = sample(int(time()))
        approval = digest(packet)
        if args.save_example:
            args.save_example.mkdir(mode=0o700)
            for name, data in (("sample.json", packet), ("sample.tar", payload)):
                with (args.save_example / name).open("xb") as file:
                    file.write(data)
    else:
        require(args.packet and args.sha256 and not args.save_example
                and bool(args.bundle) != bool(args.source))
        packet = read_file(args.packet, 32 * MiB)
        approval = args.sha256
        require(digest(packet) == approval)
        payload = read_file(args.bundle or args.source, MAX)
    return dict(check(packet, approval, payload, rebuild=bool(args.source)),
                example=args.example, packet=approval)


def main(argv):
    try:
        result = run(argv)
    except Exception:
        result = {"status": "rejected", "message": "输入、版本、构建或产物核对失败。未连接现场。"}
    print(json.dumps(dict(result, mode="dry-run", deployed=False), ensure_ascii=False))
    return 1 if result["status"] == "rejected" else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
