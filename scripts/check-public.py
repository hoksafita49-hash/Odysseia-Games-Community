"""扫描索引中的实际字节。只输出路径和检查类别，不回显疑似私密内容。"""
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
from subprocess import PIPE, Popen, check_output
import sys


ROOT = Path(__file__).resolve().parents[1]
MAX = 8 * 1024 * 1024
LICENSE = '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0'
COLOUR = '12afb4d9953adee0607d347daee5b78b18d6b3cab2d572b88970703f5edb37bc'
BAD_PATH = re.compile(
    r'(?:^|/)(?:node_modules|__pycache__|credentials?|\.ssh|\.aws|\.codex|'
    r'\.pnpm-store|\.cache|dist|test-results|backups?|playwright-report|\.git)(?:/|$)'
    r'|(?:^|/)(?:\.env(?:\..+)?|\.npmrc|\.netrc|id_(?:rsa|ed25519)|'
    r'botToken|clientSecret|sessionSecret|backupKey|postgresPassword|redisPassword|'
    r'postgresAdmin|settings\.json|deployment\.json|.*\.local\.\w+)$'
    r'|\.(?:key|pfx|p12|pem|kdbx|csr|crt|der|jks|pyc|dump|bak|db|sqlite3?|log|'
    r'aesgcm|og|zip|[7g]z|tgz|tar|bz2|xz|zst|rar|exe|dll|bin|map|tsbuildinfo)$', re.I)
RULES = {
 '私钥': r'-----BEGIN (?:[A-Z\d ]+ )?PRIVATE KEY-----',
 '内嵌连接凭据': r'(?i)(?:https?|postgres(?:ql)?|rediss?)://[^/\s:@"]+:[^/\s@"<>]+@',
 'Webhook': r'(?i)discord(?:app)?\.com/api/webhooks/\d+/',
 '访问凭据': r'(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]{25,}|\bAKIA[A-Z0-9]{16}\b'
        r'|(?:mfa\.[\w-]{60,})|(?<![\w-])[A-Za-z\d_-]{23,28}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,}',
 '配置值': r'''(?ix)\b(?:client[_-]?secret|bot[_-]?token|database[_-]?url|api[_-]?key|
                redis[_-]?password|postgres[_-]?password|session[_-]?secret|private[_-]?key)
                ["']?\s*[:=]\s*["'][a-z0-9_./+=:-]{24,}["']''',
 '开发机路径': r'(?i)(?:[a-z]:[/\\]+users[/\\]+|/Users/)[\w.-]+[/\\]|/mnt/[a-z]/Users/',
 '网络标识': r'\b[\w.-]+\.(?:workers\.dev|pages\.dev|trycloudflare\.com|cfargotunnel\.com)\b',
 '频道地址': r'(?:discord(?:app)?\.com/channels/\d{15,}|cdn\.discordapp\.com/avatars/\d{15,})',
}
TEXT = {k: re.compile(v) for k,v in RULES.items()}


def picture(blob, kind):
    if kind == '.png':
        if blob[:8] != b'\x89PNG\r\n\x1a\n':
            return False
        pos = 8
        while pos + 12 <= len(blob):
            label = blob[pos+4:pos+8]
            if label not in (b'IHDR', b'IDAT', b'IEND', b'PLTE', b'tRNS', b'sRGB', b'gAMA', b'pHYs'):
                return False
            pos += 12 + int.from_bytes(blob[pos:pos+4], 'big')
            if label == b'IEND':
                return pos == len(blob)
        return False
    if blob[:4] != b'RIFF' or blob[8:12] != b'WEBP' or int.from_bytes(blob[4:8], 'little')+8 != len(blob):
        return False
    pos = 12
    while pos + 8 <= len(blob):
        label = blob[pos:pos+4]
        size = int.from_bytes(blob[pos+4:pos+8], 'little')
        if label == b'ICCP':
            if hashlib.sha256(blob[pos+8:pos+8+size]).hexdigest() != COLOUR:
                return False
        elif label not in (b'VP8 ', b'VP8L', b'VP8X', b'ALPH'):
            return False
        pos += size + 8 + size % 2
    return pos == len(blob)


def inspect(path, data):
    if path != '.env.example' and BAD_PATH.search(path):
        return '不应分发的路径'
    if len(data) > MAX:
        return '超出单件检查范围'
    if path == 'apps/web/src/prints.webp' and hashlib.sha256(data).hexdigest() != (
            '9a59693cd0adbc039182b7e20480eb0607954c31eaf5d97f6949a37c9fb66755'):
        return '登录与大厅图集与已确认原件不符'
    p = PurePosixPath(path)
    if p.suffix in ('.png', '.webp'):
        return None if picture(data, p.suffix) else '图片内容或元数据需复核'
    try:
        body = data.decode('utf8')
    except UnicodeDecodeError:
        return '未经审核的二进制内容'
    if '\0' in body:
        return '非文本内容'
    if path == 'LICENSE' and hashlib.sha256(data).hexdigest() != LICENSE:
        return 'AGPL 正文与固定版本不符'
    if p.name == 'package.json' and json.loads(body).get('license') != 'AGPL-3.0-only':
        return '项目清单许可错误'
    if p.suffix == '.svg' and re.search(r'(?i)<(?:script|foreignObject|metadata)\b|(?:href|src)\s*=\s*["\x27](?!#)',body):
        return 'SVG 需人工审核'
    if path.startswith('.github/workflows/') and re.search(
            r'pull_request_target|self-hosted|(?i:secrets\s*[.\[])|(?:^|\s)write-all\b',body):
        return '公开工作流权限不符'
    for label, pattern in TEXT.items():
        if pattern.search(body):
            return label
    return None


def main():
    index = check_output(['git','ls-files','--stage','-z'],cwd=ROOT)
    rows = [s.split(b'\t',1) for s in index.split(b'\0') if s]
    required = {
        'apps/web/src/prints.webp',
        'README.md', 'LICENSE', 'AUTHORS.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md',
        'THIRD_PARTY_NOTICES.md', 'CHANGELOG.md', '.env.example', 'compose.yaml',
        'docs/licenses/browser.txt', 'docs/licenses/server.txt', 'docs/ARCHITECTURE.md',
        'docs/DEVELOPMENT.md', 'docs/DEPLOY.md', 'docs/CONFIG.md', 'docs/DISCORD.md',
        'docs/GAMES.md', 'docs/ASSETS.md', 'docs/OPERATIONS.md', 'docs/DATABASE.md',
        'docs/RELEASE.md', 'docs/GITHUB.md', 'docs/EDGE.md', '.github/PULL_REQUEST_TEMPLATE.md',
        '.github/ISSUE_TEMPLATE/bug.yml', '.github/ISSUE_TEMPLATE/feature.yml',
        '.github/workflows/ci.yml', '.github/workflows/release.yml',
    }
    with Popen(['git','cat-file','--batch'],cwd=ROOT,stdin=PIPE,stdout=PIPE) as git:
        failed, images, files = check_blobs(git, rows, required)
        git.stdin.close()
        if git.wait() != 0:
            raise SystemExit('未能读取索引')
    if required or failed:
        raise SystemExit(f'缺件 {len(required)}，待核 {failed}')
    print(f'公开候选检查完成，文件 {files}，含图形 {images}。仍须人工核对内容、来源及历史。')


def check_blobs(git, rows, required):
    failed = images = files = 0
    for meta, raw in rows:
        path = raw.decode('utf8')
        mode, oid, stage = meta.split()
        problem = '不允许子模块、链接或未合并条目'
        if mode in (b'100644', b'100755') and stage == b'0':
            git.stdin.write(oid+b'\n')
            git.stdin.flush()
            digest, kind, raw_size = git.stdout.readline().split()
            if digest != oid or kind != b'blob':
                raise SystemExit('索引读取不完整')
            size = int(raw_size)
            if size > MAX:
                raise SystemExit('存在大于 8 MiB 的单文件，需单独审核')
            data = git.stdout.read(size)
            if len(data) != size or git.stdout.read(1) != b'\n':
                raise SystemExit('索引长度不一致')
            problem = inspect(path, data)
        if problem:
            print('未通过',problem,ascii(path), file=sys.stderr)
            failed += 1
        required.discard(path)
        images += path.endswith(('.png','.svg','.webp'))
        files += 1
    return failed, images, files


if __name__ == '__main__':
    main()
