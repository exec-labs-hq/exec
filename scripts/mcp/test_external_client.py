"""Protocol-client regression tests, deliberately separate from native tool QA."""
import argparse
import asyncio
import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).parent))
import external_client as client
from mcp_stdio import McpError, McpProcess

HERE = Path(__file__).parent
PEER = [sys.executable, str(HERE / "fixture_peer.py")]
STEPS = [
    {"id": "open", "tool": "browser_open", "arguments": {}},
    {"tool": "browser_read", "arguments": {"tab": {"$ref": "open.structuredContent.tab"}}},
    {"tool": "memory_retrieve", "arguments": {}},
    {"tool": "orchestration_delegate", "arguments": {}, "expect": "denied"},
]


def args(**overrides):
    values = dict(deadline=1, read_only=False, client="all", require_coverage=False)
    values.update(overrides)
    return argparse.Namespace(**values)


class Profiles(unittest.IsolatedAsyncioTestCase):
    async def test_all_five_profiles_negotiate_and_call_ordered_fixture_steps(self):
        reports = await client.run_all(args(require_coverage=True), PEER, STEPS)
        self.assertEqual(len(reports), 5)
        for report in reports:
            self.assertTrue(report["ok"], report)
            self.assertEqual(set(report["tools"].values()), {"functional_success"})
            self.assertTrue(report["steps"][1]["image"])
            self.assertTrue(report["steps"][1]["structured"])
            self.assertEqual(report["steps"][-1]["status"], "expected_denial")
            self.assertEqual(report["steps"][-1]["rpc_code"], -32602)

    async def test_discovery_does_not_call_tools_or_count_functional_success(self):
        report = await client.profile(args(), PEER, "Cursor", [])
        self.assertTrue(report["ok"])
        self.assertEqual(report["steps"], [])
        self.assertEqual(set(report["tools"].values()), {"untested"})
        self.assertNotIn("fixture-sensitive-value", json.dumps(report))

    async def test_missing_required_tool_is_failure_even_when_denied(self):
        report = await client.profile(args(), PEER, "Cursor", [
            {"tool": "orchestration_delegate", "arguments": {}, "expect": "success"}])
        self.assertFalse(report["ok"])

    async def test_malformed_tool_success_cannot_count_as_functional(self):
        report = await client.profile(args(), PEER + ["empty-result"], "Cursor", STEPS[:1])
        self.assertFalse(report["ok"])

    async def test_empty_offline_catalog_cannot_pass_complete_coverage(self):
        report = await client.profile(args(require_coverage=True), PEER + ["empty"], "Cursor", [])
        self.assertFalse(report["ok"])

    async def test_empty_catalog_reports_the_relays_fixed_reason_without_running_a_tool(self):
        report = await client.profile(args(), PEER + ["empty"], "Cursor", [])
        self.assertEqual(report["problems"], ["empty tool catalog (credential_store_denied)"])
        self.assertEqual(report["steps"], [])

    async def test_empty_discovery_and_invalid_negotiation_cannot_pass(self):
        for mode in ("empty", "bad-version", "missing-tools"):
            report = await client.profile(args(), PEER + [mode], "Cursor", [])
            self.assertFalse(report["ok"], report)
            self.assertNotIn("fixture-sensitive-value", json.dumps(report))

    async def test_visible_bad_arguments_are_not_evidence_of_denial(self):
        for command in (PEER, PEER + ["visible-rpc"]):
            report = await client.profile(args(), command, "Cursor", [
                {"tool": "browser_read", "arguments": {}, "expect": "denied"}])
            self.assertFalse(report["ok"])

    async def test_server_ping_is_answered_without_advertising_roots(self):
        report = await client.profile(args(), PEER + ["server-ping"], "Cursor", [])
        self.assertTrue(report["ok"], report)

    async def test_profile_has_a_total_deadline(self):
        report = await asyncio.wait_for(client.profile(
            args(total_deadline=0.05), PEER + ["slow"], "Cursor", []), 0.8)
        self.assertFalse(report["ok"])

    async def test_incomplete_fixture_does_not_pass_complete_coverage(self):
        report = await client.profile(args(require_coverage=True), PEER, "Cursor", STEPS[:1])
        self.assertFalse(report["ok"])

    async def test_paginated_catalog_is_complete_and_repeated_cursor_fails_closed(self):
        report = await client.profile(args(require_coverage=True), PEER + ["paged"], "Cursor", STEPS)
        self.assertTrue(report["ok"], report)
        self.assertEqual(len(report["tools"]), 3)
        report = await client.profile(args(), PEER + ["repeated-cursor"], "Cursor", [])
        self.assertFalse(report["ok"])

    async def test_bad_reference_or_invalid_arguments_is_failure(self):
        for step in [{"tool": "browser_read", "arguments": {"tab": 99}},
                     {"tool": "browser_read", "arguments": {"tab": {"$ref": "missing.tab"}}}]:
            report = await client.profile(args(), PEER, "Zed", [step])
            self.assertFalse(report["ok"])
        self.assertEqual(report["steps"][0]["problem"], "invalid or unavailable prior result reference")
        report = await client.profile(args(), PEER, "Zed", [
            {"tool": "browser_read", "arguments": {"tab": 99}}])
        self.assertEqual(report["steps"][0]["error_code"], "invalid_arguments")

    async def test_read_only_catalog_leak_is_failure(self):
        report = await client.profile(args(read_only=True), PEER, "Zed", [])
        self.assertFalse(report["ok"])

    async def test_bad_frames_and_missing_executable_are_bounded_failures(self):
        for command in [PEER + ["malformed"], PEER + ["oversized"], PEER + ["bad-id"], ["/absent/mcp"]]:
            report = await asyncio.wait_for(client.profile(args(), command, "Zed", []), 4)
            self.assertFalse(report["ok"])

    async def test_invalid_rpc_error_code_is_not_copied_into_report(self):
        report = await client.profile(args(), PEER + ["bad-error-code"], "Cursor", STEPS[:1])
        self.assertFalse(report["ok"])
        self.assertNotIn("fixture-sensitive-value", json.dumps(report))

    async def test_credential_diagnostics_only_copy_an_allowlisted_reason(self):
        report = await client.profile(args(), PEER + ["credential-failure"], "Cursor", STEPS[:1])
        self.assertFalse(report["ok"])
        self.assertEqual(report["steps"][0]["reason"], "credential_read_timeout")
        self.assertNotIn("fixture-sensitive-value", json.dumps(report))

    async def test_deadline_sends_cancel_and_process_is_reaped(self):
        process = McpProcess(PEER)
        await process.start()
        try:
            with self.assertRaises(McpError):
                await process.request("slow", deadline=0.05)
            await process.request("ping")
            self.assertIn("notifications/probe_cancelled", process.notifications)
        finally:
            await process.close()
        self.assertIsNotNone(process.proc.returncode)


class Inputs(unittest.TestCase):
    def test_classification_never_turns_unavailable_or_bad_arguments_into_success(self):
        for code in ("invalid_arguments", "provider_unavailable", "timeout", "not_allowed"):
            self.assertNotEqual(client.classify({"isError": True, "structuredContent": {"code": code}}, "success"),
                                "functional_success")

    def test_manifest_requires_exact_disposable_workspace_and_typed_steps(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "manifest.json"
            value = {"disposable": True, "workspace": directory, "steps": STEPS}
            path.write_text(json.dumps(value))
            options = argparse.Namespace(manifest=str(path), call=True, workspace=directory)
            self.assertEqual(client.manifest(options), STEPS)
            options.workspace = "/other"
            with self.assertRaises(ValueError):
                client.manifest(options)
            options.workspace = directory
            for steps in ([None], [{"tool": "browser_read", "arguments": []}],
                          [{"id": "dup", "tool": "browser_open"}] * 2):
                value["steps"] = steps
                path.write_text(json.dumps(value))
                with self.assertRaises(ValueError):
                    client.manifest(options)

    def test_invalid_deadlines_and_coverage_without_calls_are_refused(self):
        for flags in (["--deadline", "nan"], ["--deadline", "-1"], ["--require-coverage"]):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                client.parse([*flags, "--command", *PEER])

    def test_cli_writes_five_profile_report(self):
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory) / "report.json"
            result = subprocess.run([sys.executable, str(HERE / "external_client.py"),
                                     "--report", str(report), "--command", *PEER],
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(len(json.loads(report.read_text())["profiles"]), 5)


if __name__ == "__main__":
    unittest.main()
