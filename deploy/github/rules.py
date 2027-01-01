"""核对本地模板或仓库所有者导出的单条 main 规则。只读，无联网、上传或写入能力。"""
import json
from pathlib import Path
import sys


def need(value, label):
    if not value:
        raise ValueError(label)


def check(doc):
    need(doc.get("enforcement") == "active" and doc.get("target") == "branch", "启用状态")
    need(doc.get("bypass_actors") == [], "显式空绕过名单")
    need(doc.get("conditions") == {"ref_name": {"include": ["refs/heads/main"], "exclude": []}},
         "main 目标范围")
    rules = {entry["type"]: entry.get("parameters") for entry in doc["rules"]}
    need(len(rules) == len(doc["rules"]) and set(rules) == {
        "deletion", "non_fast_forward", "pull_request", "required_status_checks"
    }, "禁止删除、禁止强推、PR 和持续集成规则")
    pr = rules["pull_request"]
    need(type(pr["required_approving_review_count"]) is int
         and pr["required_approving_review_count"] == 0
         and pr["require_code_owner_review"] is False
         and pr["require_last_push_approval"] is False
         and pr["dismiss_stale_reviews_on_push"] is True
         and pr["required_review_thread_resolution"] is True
         and not pr.get("required_reviewers"), "讨论与审批设置")
    methods = pr.get("allowed_merge_methods", ["merge"])
    need(methods and set(methods) <= {"merge","squash","rebase"}, "允许的合并方式")
    ci = rules["required_status_checks"]
    need(ci.get("strict_required_status_checks_policy") is True
         and ci.get("required_status_checks") == [
             {"context": "verify", "integration_id": 15368}
         ], "最新主线与 GitHub Actions 的 verify")
    return True


if __name__ == "__main__":
    try:
        if len(sys.argv) == 1:
            data = Path(__file__).with_name("main.ruleset.json").read_text("utf8")
        elif sys.argv[1:] == ["--stdin"]:
            data = sys.stdin.buffer.read(1024 * 1024).decode("utf8")
        else:
            raise ValueError()
        check(json.loads(data))
    except (ValueError, TypeError, AttributeError, KeyError, OSError):
        sys.exit("规则不完整或存在差异，请核对目标、权限、状态检查和审批条件。")
    print("单条主线规则结构通过。另需核实仓库身份、其他规则、协作者、应用和自动化的实际写权限。")
