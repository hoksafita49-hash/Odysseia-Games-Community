"""受控发布端只读复核。公开工作流、仓库代码和请求内容都没有发布权。"""
from base64 import b64decode
from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
import json
import re
from time import time
from urllib.request import HTTPRedirectHandler, Request, build_opener


class Denied(Exception):
    """仅用固定原因码，不把响应、凭据、脚本输出写入审计。"""


def require(ok, reason="不符合发布条件"):
    if not ok:
        raise Denied(reason)


def number(value):
    require(type(value) is int and value > 0)
    return value


def oid(value):
    require(isinstance(value, str) and re.fullmatch("[a-f0-9]{40}", value))
    return value


def digest(value):
    return sha256(value).hexdigest()


def timestamp(value):
    date = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(date.tzinfo is not None)
    return int(date.timestamp())


@dataclass(frozen=True)
class Trust:
    # 由独立发布端持有。两个摘要须由所有者在受控副本中另行核定。
    repository: str
    repository_id: int
    owner_id: int
    merger_id: int
    ci_id: int
    release_id: int
    ci_digest: str
    release_digest: str
    jobs: tuple[str, ...] = ("verify",)
    enabled: bool = False
    since: int = 0
    ttl: int = 86400

    def check(self, now):
        require(self.enabled is True and 0 < number(self.since) <= now, "未启用")
        require(re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", self.repository)
                and self.repository.split("/")[1] not in (".", ".."))
        for value in (self.repository_id, self.owner_id, self.merger_id, self.ci_id,
                      self.release_id, self.ttl):
            number(value)
        require(self.ci_id != self.release_id and self.ttl <= 7 * 86400)
        require("verify" in self.jobs and len(set(self.jobs)) == len(self.jobs))
        for value in (self.ci_digest, self.release_digest):
            require(re.fullmatch("[a-f0-9]{64}", value))


@dataclass(frozen=True)
class Ticket:
    repository: str
    repository_id: int
    sha: str
    tree: str
    pr: int
    ci: int
    attempt: int
    request: int
    merged: int


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise Denied("拒绝重定向")


class GitHub:
    """只访问固定官方 API。默认匿名，私有适配可注入独立只读身份。"""
    def __init__(self):
        self.http = build_opener(NoRedirect())

    def __call__(self, path):
        request = Request("https://api.github.com/repos/" + path, headers={
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2026-03-10",
            "User-Agent": "odysseia-release-verifier",
        })
        with self.http.open(request, timeout=15) as response:
            data = response.read(8 * 1024**2)
            # compare 只用首屏的祖先关系。判断是否仅文档改动另查完整树。
            require(response.status == 200 and len(data) < 8 * 1024**2
                    and ("/compare/" in path or 'rel="next"' not in response.headers.get("Link", "")),
                    "响应不完整")
            return json.loads(data)


class Gate:
    def __init__(self, trust, read=None, clock=time):
        self.trust, self.read, self.clock = trust, read or GitHub(), clock

    def get(self, path=""):
        return self.read(self.trust.repository + path)

    def repository(self, repo):
        t = self.trust
        require(number(repo["id"]) == t.repository_id and repo["full_name"] == t.repository
                and number(repo["owner"]["id"]) == t.owner_id and repo["fork"] is False
                and repo["private"] is False, "仓库不匹配")

    def owner(self, user):
        require(number(user["id"]) == self.trust.merger_id and user["type"] == "User",
                "非所有者操作")

    def tip(self):
        ref = self.get("/git/ref/heads/main")
        require(ref["ref"] == "refs/heads/main" and ref["object"]["type"] == "commit")
        return oid(ref["object"]["sha"])

    def run(self, sha, workflow, event, name, path, expected, title=None):
        data = self.get(f"/actions/workflows/{workflow}/runs?event={event}"
                        f"&branch=main&head_sha={sha}&per_page=100")
        runs = data["workflow_runs"]
        require(len(runs) == data["total_count"])
        if title is not None:
            runs = [r for r in runs if r["display_title"] == title]
        require(len(runs) == 1, "未找到唯一运行")
        run = runs[0]
        run_id, attempt = number(run["id"]), number(run["run_attempt"])
        self.repository(run["repository"])
        self.repository(run["head_repository"])
        require(number(run["workflow_id"]) == workflow and run["name"] == name
                and run["path"] in (path, path + "@main", path + "@refs/heads/main", path + "@" + sha)
                and run["event"] == event and run["head_branch"] == "main"
                and run["head_sha"] == sha and run["status"] == "completed"
                and run["conclusion"] == "success", "工作流不匹配")
        if event == "push":
            self.owner(run["actor"])
            self.owner(run["triggering_actor"])
        else:
            require(attempt == 1, "拒绝重跑申请")
        data = self.get(f"/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100")
        jobs = data["jobs"]
        require(len(jobs) == data["total_count"] and
                all(sum(j["name"] == name for j in jobs) == 1 for name in expected),
                "必要检查缺失或重名")
        for job in jobs:
            require(number(job["run_id"]) == run_id and job["head_sha"] == sha
                    and job["status"] == "completed" and job["conclusion"] == "success"
                    and "self-hosted" not in job["labels"], "检查未通过")
        return run_id, attempt, timestamp(run["created_at"])

    def verify(self):
        t, now = self.trust, int(self.clock())
        t.check(now)
        repo = self.get()
        self.repository(repo)
        require(repo["visibility"] == "public" and repo["default_branch"] == "main"
                and repo["archived"] is False and repo["disabled"] is False
                and repo.get("allow_auto_merge") is not True
                and (repo["owner"]["type"] == "Organization" or
                     (repo["owner"]["type"] == "User" and t.owner_id == t.merger_id)))
        sha = self.tip()
        branch = self.get("/branches/main")
        require(branch["name"] == "main" and branch["protected"] is True
                and branch["commit"]["sha"] == sha, "主线未保护或已前进")
        associated = self.get(f"/commits/{sha}/pulls?per_page=100")
        matches = [pr for pr in associated if pr["merge_commit_sha"] == sha]
        require(len(matches) == 1, "无唯一合并请求")
        pr_id = number(matches[0]["number"])
        pr = self.get(f"/pulls/{pr_id}")
        self.repository(pr["base"]["repo"])
        self.owner(pr["merged_by"])
        require(number(pr["number"]) == pr_id and pr["base"]["ref"] == "main"
                and pr["state"] == "closed" and pr["merged"] is True and pr["draft"] is False
                and pr["merge_commit_sha"] == sha and pr["auto_merge"] is None, "合并信息不符")
        merged = timestamp(pr["merged_at"])
        require(max(t.since, now - t.ttl) <= merged <= now, "合并不在有效期")
        ci, release = ".github/workflows/ci.yml", ".github/workflows/release.yml"
        for path, pin in ((ci, t.ci_digest), (release, t.release_digest)):
            doc = self.get(f"/contents/{path}?ref={sha}")
            require(doc["path"] == path and doc["type"] == "file" and doc["encoding"] == "base64"
                    and digest(b64decode(doc["content"])) == pin, "工作流未核准")
        run, attempt, started = self.run(sha, t.ci_id, "push", "CI", ci, t.jobs)
        request, _, issued = self.run(sha, t.release_id, "workflow_run", "Release request",
                                      release, ("request",), f"candidate-{run}-{attempt}")
        require(merged - 60 <= started <= issued <= now and issued >= t.since, "运行时间不符")
        commit = self.get(f"/git/commits/{sha}")
        require(commit["sha"] == sha and self.tip() == sha, "主线已前进")
        return Ticket(t.repository, t.repository_id, sha, oid(commit["tree"]["sha"]),
                      pr_id, run, attempt, request, merged)
