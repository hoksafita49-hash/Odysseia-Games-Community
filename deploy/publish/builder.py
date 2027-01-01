"""部署在一次性 Linux 构建机。与发布端分开，无运行密钥，不接收 PR 产物。"""
from dataclasses import dataclass
import io
import re
import subprocess
import tarfile
import tempfile
from pathlib import Path

from gate import Ticket, digest, oid, require


MiB = 1024**2
MAX = 64 * MiB


@dataclass(frozen=True)
class Build:
    ticket: Ticket
    origin: str
    image: str
    source: str
    archive: bytes
    checksum: str


def settings(ticket, origin, image):
    require(re.fullmatch(r"https://[a-z0-9-]+(?:\.[a-z0-9-]+)+", origin)
            and not origin.endswith(".invalid"), "站点未核准")
    require(re.fullmatch(r"[a-z0-9][a-z0-9./_-]*@sha256:[0-9a-f]{64}", image),
            "镜像未固定")
    require(re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", ticket.repository)
            and ticket.repository.split("/")[1] not in (".", ".."))
    return {
        "ODYSSEIA_ORIGIN": origin,
        "ODYSSEIA_REVISION": oid(ticket.sha),
        "ODYSSEIA_SOURCE_URL": f"https://github.com/{ticket.repository}/tree/{ticket.sha}",
    }


# 镜像内预装冻结依赖仓和独立核定的打包器。源码不能改写它们。
SCRIPT = r"""
set -eu
umask 077
exec 3>&1 1>/dev/null
mkdir -m 700 /work/job
cd /work/job
head=$ODYSSEIA_REVISION
short=$(printf %.12s "$head")
input=verify-src-$short.tar.gz
cat > "$input"
printf '%s  %s\n' "$2" "$input" | sha256sum -c -
mkdir "$head"
tar -xzf "$input" --no-same-owner -C "$head"
cd "$head"
test "$(node -v)" = v24.24.0
test "$(pnpm -v)" = 12.30.1
cp -R /opt/store /work/store
export XDG_CACHE_HOME=/work/cache
mkdir "$XDG_CACHE_HOME"
cp -R /opt/pnpm-cache "$XDG_CACHE_HOME/pnpm"
pnpm install --offline --ignore-scripts --frozen-lockfile --store-dir /work/store
pnpm build
pnpm build:six-web
cd ..
python3 -I -B /opt/release.py "$head" "$1" "$2"
mv "production-$short.tar.gz" runtime.tar.gz
web="$head/apps/web/.cache/six-client/dist"
test -s "$web/index.html"
test -s "$web/THIRD_PARTY_NOTICES.txt"
tar --sort=name --mtime=@0 --owner=0 --group=0 -czf client.tar.gz -C "$web" .
tar --mtime=@0 --owner=0 --group=0 -cf - runtime.tar.gz client.tar.gz >&3
"""


def command(ticket, origin, image, source):
    require(re.fullmatch("[a-f0-9]{64}", source))
    args = ["podman", "--remote=false", "run", "--rm", "--pull=never",
            "--network=none", "--read-only",
            "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=65532:65532",
            "--pids-limit=256", "--memory=4g", "--cpus=2", "--http-proxy=false",
            "--tmpfs=/work:rw,exec,nosuid,nodev,mode=1777,size=3g",
            "--tmpfs=/tmp:rw,nosuid,nodev,mode=1777,size=256m",
            "--env=HOME=/work/job", "--env=CI=true", "--entrypoint=/bin/sh", "-i"]
    for name, value in settings(ticket, origin, image).items():
        args.append("--env=" + name + "=" + value)
    return [*args, image, "-ec", SCRIPT, "build", oid(ticket.tree), source]


def output(args, cwd, data=b"", timeout=90, env=None):
    # 构建机对临时目录设置磁盘限额。进程不返显仓库或外部命令输出。
    with tempfile.TemporaryFile(dir=cwd) as out:
        subprocess.run(args, input=data, stdout=out, stderr=subprocess.DEVNULL, env=env,
                       cwd=cwd, check=True, timeout=timeout)
        require(out.tell() <= MAX, "产物过大")
        out.seek(0)
        return out.read()


def build(ticket, origin, image):
    """受控构建机入口。私有通道调用，构建机只持有公开输入。"""
    settings(ticket, origin, image)
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        env = dict(PATH="/usr/bin:/bin", HOME=tmp, GIT_CONFIG_NOSYSTEM="1",
                   GIT_CONFIG_GLOBAL="/dev/null", GIT_TERMINAL_PROMPT="0",
                   GIT_ALLOW_PROTOCOL="https", GIT_NO_REPLACE_OBJECTS="1")

        def git(*args):
            return output(["git", "-c", "http.followRedirects=false", *args], root, env=env)

        git("init", "--bare", "-q")
        git("fetch", "--depth=1", "--no-tags", "--no-recurse-submodules",
            f"https://github.com/{ticket.repository}.git", ticket.sha)
        require(git("rev-parse", "FETCH_HEAD").strip().decode() == ticket.sha
                and git("rev-parse", "FETCH_HEAD^{tree}").strip().decode() == ticket.tree,
                "检出对象不符")
        src = git("archive", "--format=tar.gz", ticket.sha)
    return offline_build(ticket, origin, image, src)


def offline_build(ticket, origin, image, src):
    """仅在隔离构建机使用已经核准的源码归档。禁止联网和自动拉取镜像。"""
    source = digest(src)
    with tempfile.TemporaryDirectory() as tmp:
        archive = output(command(ticket, origin, image, source), Path(tmp), src, timeout=1200)
    return Build(ticket, origin, image, source, archive, digest(archive))


def unpack(build, ticket, origin, image):
    """只在内存中读两个固定成员。最终安装器还须独立复核内部文件清单。"""
    settings(ticket, origin, image)
    require(build.ticket == ticket and build.origin == origin and build.image == image
            and re.fullmatch("[a-f0-9]{64}", build.source)
            and len(build.archive) <= MAX and digest(build.archive) == build.checksum, "产物来源不符")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(build.archive), mode="r:") as archive:
        for item in archive:
            require(item.name in ("runtime.tar.gz", "client.tar.gz")
                    and item.name not in files and item.isreg() and 0 < item.size <= MAX)
            files[item.name] = archive.extractfile(item).read()
    require(len(files) == 2)
    return files
