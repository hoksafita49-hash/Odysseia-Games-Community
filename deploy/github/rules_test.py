"""仅验证规则文件的结构与明确拒绝项。"""
import json
from pathlib import Path
import unittest

from rules import check


def template():
    return json.loads(Path(__file__).with_name("main.ruleset.json").read_text("utf8"))


class OwnerRules(unittest.TestCase):
    def test_own_pr_possible_without_self_approval(self):
        self.assertTrue(check(template()))

    def test_no_bypass_and_no_missing_protection(self):
        for key, value in (("bypass_actors", [{}]), ("bypass_actors", None),
                           ("enforcement", "evaluate"), ("target", "tag"),
                           ("conditions", {})):
            with self.subTest(field=key), self.assertRaises(ValueError):
                check({**template(), key: value})
        for i in range(4):
            doc = template()
            del doc["rules"][i]
            with self.subTest(rule=i), self.assertRaises(ValueError):
                check(doc)

    def test_no_untrusted_context_or_inapplicable_approvals(self):
        for rule, key, value in (
            ("pull_request", "required_approving_review_count", 1),
            ("pull_request", "require_code_owner_review", True),
            ("pull_request", "require_last_push_approval", True),
            ("pull_request", "required_review_thread_resolution", False),
            ("required_status_checks", "strict_required_status_checks_policy", False),
            ("required_status_checks", "required_status_checks", [{"context": "verify"}]),
            ("required_status_checks", "required_status_checks", [{"context": "verify", "integration_id": 1}]),
        ):
            doc = template()
            next(r for r in doc["rules"] if r["type"] == rule)["parameters"][key] = value
            with self.subTest(field=key), self.assertRaises(ValueError):
                check(doc)
