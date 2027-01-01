"""只读检查归档。拒绝版本错配、越界名称和未列入清单的运行件。"""
import gzip
import io
import json
from pathlib import PurePosixPath
import posixpath
import re
import tarfile

from builder import MiB, settings, unpack
from gate import digest, require
from source import LOCK, NOTICES


def members(data, client, entry=None):
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
        body = stream.read(160 * MiB + 1)
    require(len(body) <= 160 * MiB)
    hashes, links, names = {}, {}, set()
    manifest = None
    with tarfile.open(fileobj=io.BytesIO(body), mode="r:") as tar:
        for item in tar:
            name = item.name.removeprefix("./") if client else item.name
            if client and name == "." and item.isdir():
                continue
            require(name and not name.startswith("/") and "\\" not in name
                    and not set(name.split("/")).intersection({"", ".", ".."})
                    and name not in names and len(names) < 10000)
            names.add(name)
            if item.isdir() and client:
                continue
            if item.issym() and not client:
                target = posixpath.normpath(posixpath.join(posixpath.dirname(name), item.linkname))
                require("/node_modules/" in name and not target.startswith(("/", "."))
                        and "\\" not in target)
                links[name] = target
                continue
            require(item.isreg() and item.size <= 16 * MiB and not item.sparse)
            data = tar.extractfile(item).read()
            if not client and name == "manifest.json":
                manifest = json.loads(data)
                continue
            require(not any(p.startswith(".") for p in name.split("/"))
                    and not name.endswith((".map", ".key", ".pem")))
            if client and entry is not None and (name == "index.html" or name.endswith(".js")):
                entry[name] = data
            hashes[name] = digest(data)
    require(not any(str(parent) in links for path in names for parent in PurePosixPath(path).parents))
    for target in links.values():
        require(target + "/package.json" in hashes)
    return hashes, links, manifest


def verify(build, ticket, origin, image, notices):
    files = unpack(build, ticket, origin, image)
    hashes, links, m = members(files["runtime.tar.gz"], False)
    require(m and m["catalog"] == "six" and m["schema"] == "007" and m["lock"] == LOCK
            and m["head"] == ticket.sha and m["tree"] == ticket.tree
            and m["inputs"] == build.source and m["files"] == hashes and m["links"] == links
            and m["entries"] == {
                "server": "apps/server/production-linux.mjs",
                "bot": "apps/bot/friend-linux.mjs",
                "policy": "apps/bot/dist/config/authorization.js",
            } and set(m["entries"].values()) <= hashes.keys(), "运行清单不符")
    # 七款临时专库入口、适配器及引擎不得随六款运行包安装，即使清单自报为六款。
    require("apps/server/dist/seven.js" not in hashes
            and "apps/server/four/fenghuo-port.mjs" not in hashes
            and not any(path.startswith("games/fenghuo-sanguo/") for path in hashes)
            and not any(path.endswith("/@odysseia/fenghuo-sanguo") for path in links),
            "六款运行包包含未开放的测试模块")
    entry = {}
    web, _, _ = members(files["client.tar.gz"], True, entry)
    empty = digest(b"")
    require(web.get("index.html", empty) != empty
            and any(name.endswith(".js") and value != empty for name, value in web.items()),
            "网页不完整")
    # 配置必须来自首页实际加载的入口；旧分片中的同名文字不能替代。
    scripts = re.findall(rb'<script\b[^>]*\bsrc="/(assets/[a-zA-Z0-9_-]+\.js)"', entry["index.html"])
    require(len(scripts) == 1, "无法确认网页入口")
    main = entry.get(scripts[0].decode("ascii"), b"")
    config = settings(ticket, origin, image)
    for value in (origin, config["ODYSSEIA_SOURCE_URL"]):
        require(any(q + value.encode() + q in main for q in (b"'", b'"', b"`")),
                "网页入口的站点或源码版本与申请不符")
    require(notices.keys() == NOTICES.keys()
            and hashes.get("LICENSE") == notices["LICENSE"]
            and hashes.get("docs/licenses/server.txt") == notices["docs/licenses/server.txt"]
            and web.get("THIRD_PARTY_NOTICES.txt") == notices["THIRD_PARTY_NOTICES.txt"],
            "许可或第三方声明缺失、与核准版本不符")
    return files
