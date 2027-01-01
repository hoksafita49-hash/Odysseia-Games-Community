"""从当前在服版本比较完整树。提交摘要、PR 文件数和补丁截断都不参与跳过决定。"""
from base64 import b64decode
import json
import re

from gate import digest, oid, require


# 六款运行库仍锁定 007。源码包含七款完整迁移，不能据此自动切换运行库。
LOCK = "68f7b2c383b42c030886f7c508a7de678ff9c8cc0ccea86d24285cdfc7362377"
SCHEMA = "b341f2c83ca5fc86dbd9ff550f73d6452ec3ac8bd46efd02af14a0c2074619ca"
SEVEN_SCHEMA = "41793085d190d9477e568889ace290eeeb9a7e332ded84d8974bbce844a78613"
SEAT_008 = "packages/database/fenghuo/008_private_seat.sql"
NOTICES = {
    "LICENSE": "LICENSE",
    "docs/licenses/server.txt": "docs/licenses/server.txt",
    "THIRD_PARTY_NOTICES.txt": "docs/licenses/browser.txt",
}


def files(get, tree):
    result = get(f"/git/trees/{oid(tree)}?recursive=1")
    require(result["sha"] == tree and result["truncated"] is False, "树不完整")
    items = {}
    for item in result["tree"]:
        if item["type"] == "tree":
            continue
        path = item["path"]
        require(item["type"] == "blob" and item["mode"] in ("100644", "100755")
                and path not in items and "\\" not in path
                and not set(path.split("/")).intersection(("", ".", "..")), "文件类型或路径不符")
        items[path] = (item["mode"], oid(item["sha"]))
    return items


def blob(get, key):
    doc = get(f"/git/blobs/{oid(key)}")
    require(doc["sha"] == key and doc["encoding"] == "base64")
    return b64decode(doc["content"])


def remove_preface(body):
    # 仅去掉连续的文件头说明。保留指令、三斜杠、模板字符串内文本和行内注释。
    lines = body.splitlines(keepends=True)
    pos = 0
    while pos < len(lines) and re.fullmatch(
            rb"// [^@#!/<\r\n][^@\r\n]*\r?\n", lines[pos]):
        pos += 1
    return b"".join(lines[pos:])


def runtime_changed(before, after, read):
    budget = 4
    for name in sorted(before.keys() | after.keys()):
        old, new = before.get(name), after.get(name)
        if old == new:
            continue
        if name in ("README.md", "CONTRIBUTING.md", "SECURITY.md", "AUTHORS.md",
                    "CHANGELOG.md", "AGENTS.md", ".github/PULL_REQUEST_TEMPLATE.md") or (
                name.startswith(".github/ISSUE_TEMPLATE/") and name.endswith((".md", ".yml", ".yaml"))) or (
                name.startswith("docs/") and name.endswith(".md")):
            continue
        if (budget and old and new and old[0] == new[0] == "100644"
                and name.endswith((".ts", ".mts", ".js", ".mjs"))):
            budget -= 1
            if remove_preface(read(old[1])) == remove_preface(read(new[1])):
                continue
        return True
    return False


def migration_digest(rows):
    return digest(json.dumps(sorted(rows), separators=(",", ":")).encode())


def review(get, previous, ticket):
    compare = get(f"/compare/{oid(previous)}...{ticket.sha}?per_page=1")
    require(compare["base_commit"]["sha"] == previous and compare["status"] == "ahead"
            and compare["merge_base_commit"]["sha"] == previous, "非在服版本后继")
    old = get(f"/git/commits/{previous}")
    require(old["sha"] == previous)
    before = files(get, old["tree"]["sha"])
    after = files(get, ticket.tree)
    if not runtime_changed(before, after, lambda key: blob(get, key)):
        return False
    lock = "pnpm-lock.yaml"
    require(digest(blob(get, after[lock][1])) == LOCK, "依赖待核准")
    migrations = [(name, digest(blob(get, key))) for name, (_, key) in after.items()
                  if name.startswith("packages/database/") and name.lower().endswith(".sql")]
    require(migration_digest(migrations) == SEVEN_SCHEMA, "完整迁移清单待核准")
    require(migration_digest(row for row in migrations if row[0] != SEAT_008) == SCHEMA,
            "六款迁移待核准")
    # 摘要来自受控端读取的精确提交，不采信构建包自报的许可内容。
    notices = {}
    for name, path in NOTICES.items():
        body = blob(get, after[path][1])
        marker = b"GNU AFFERO GENERAL PUBLIC LICENSE" if name == "LICENSE" else b"AGPL-3.0-only"
        require(marker in body, "许可来源不完整")
        notices[name] = digest(body)
    return notices
