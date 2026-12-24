"""Offline tests for the trusted-broker contract and durable exposure ledger."""
from contextlib import redirect_stdout
import hashlib
import importlib.util
from io import StringIO
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

RUNNER = Path(__file__).resolve().parents[2] / "scripts/agentstoz-maintainer.py"

BROKER = r"""
import json
from pathlib import Path
import sys
import time

root = Path(__file__).parent
req = json.load(sys.stdin)
binding = req["binding"]
mode = (root / "mode").read_text().strip()
with (root / "calls").open("a") as log:
    log.write(json.dumps([req["operation"], binding["attemptId"], binding["setSha256"], binding["setKind"]]) + "\n")

reply = {"schemaVersion": 1, "binding": binding, "state": "completed"}
if req["operation"] == "receipt":
    reply["state"] = "pending" if mode == "pending" else "retired"
elif mode == "pending":
    reply["state"] = "pending"
elif mode == "sleep":
    time.sleep(15)
elif mode == "exit-after-crash":
    time.sleep(0.5)
    (root / "provider-stopped").touch()
    reply["state"] = "retired"
else:
    count = binding["sampleCount"]
    strong = {"metrics": {"completion": 1.0, "latency": 2}, "sampleCount": count,
              "criticalErrors": 0, "noInputFalseActivations": 0}
    candidate = json.loads(json.dumps(strong))
    if mode == "low" or (mode == "holdout-low" and binding["setKind"] == "holdout"):
        candidate["metrics"]["completion"] = 1 / 6
    if mode == "noise":
        candidate["noInputFalseActivations"] = 1
    if mode == "critical":
        candidate["criticalErrors"] = 1
    if mode == "paired-regression":
        candidate["metrics"]["latency"] = 2.5
    if mode == "drift":
        (root.parent / "project" / "candidate.bin").write_bytes(b"changed during evaluation")
    reply.update(baseline=strong, candidate=candidate, elapsedSeconds=0.01,
                 costMicros=req["budget"]["costMicros"] + (mode == "over-cost"),
                 namespaceReservation=(mode != "no-reservation"), capsEnforced=True)
    if mode == "wrong-binding":
        reply["binding"]["sampleCount"] = 999
    if mode == "raw-output":
        reply["transcript"] = "private fixture sentence"
print(json.dumps(reply))
print("private fixture stderr", file=sys.stderr)
"""


def sha(value):
    return hashlib.sha256(value.encode() if isinstance(value, str) else value).hexdigest()


@unittest.skipIf(os.name == "nt", "Fresh-set broker v1 requires POSIX execution")
class FreshSetTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        parent = Path(temp.name).resolve()
        self.root = parent / "project"
        self.external = parent / "broker"
        self.external.mkdir()
        self.config_path = self.root / ".agentstoz" / "fresh-set.json"
        self.config_path.parent.mkdir(parents=True)
        self.state = self.config_path.parent / "maintainer" / "fresh-set"
        self.executable = self.external / "broker.py"
        self.executable.write_text("#!" + sys.executable + "\n" + BROKER, encoding="utf-8")
        self.executable.chmod(0o700)
        self.catalog_path = self.external / "catalog.json"
        (self.root / "candidate.bin").write_bytes(b"candidate fixture")
        (self.root / "baseline.bin").write_bytes(b"baseline fixture")
        self.regression = {"schemaVersion": 1, "profiles": {"quick": ["fixed"]},
                           "checks": [{"id": "fixed", "argv": [sys.executable, "-c",
                                                               "import hashlib, os, pathlib; "
                                                               "p = pathlib.Path(os.environ['AGENTSTOZ_FRESH_SET_CANDIDATE_ARTIFACT']); "
                                                               "assert hashlib.sha256(p.read_bytes()).hexdigest() == "
                                                               "os.environ['AGENTSTOZ_FRESH_SET_CANDIDATE_SHA256']; "
                                                               "print('private fixed output')"]}]}
        self.write(self.config_path.with_name("maintainer.json"), self.regression)
        self.catalog = {"schemaVersion": 1, "namespace": "fixture",
                        "excluded": {"groups": [sha("training-group")], "sampleDigests": [sha("training-sample")]},
                        "sets": [self.sample_set("q1"), self.sample_set("q2"), self.sample_set("h1", "holdout")]}
        self.config = {
            "schemaVersion": 1, "campaignId": "fixture-run", "regressionProfile": "quick", "requiredPasses": 2,
            "budget": {"maxAttempts": 5, "maxSeconds": 40, "maxCostMicros": 500,
                       "attemptSeconds": 5, "attemptCostMicros": 100},
            "candidate": self.pin("candidate.bin"), "baseline": self.pin("baseline.bin"),
            "evaluator": {"executable": str(self.executable), "sha256": sha(self.executable.read_bytes())},
            "catalog": {"path": str(self.catalog_path), "sha256": ""},
            "metrics": [{"id": "completion", "goal": "min", "threshold": 0.8, "maxRegression": 0.2},
                        {"id": "latency", "goal": "max", "threshold": 3, "maxRegression": 0.2}],
        }
        self.configure()
        self.mode("pass")

    def pin(self, relative):
        return {"artifact": relative, "sha256": sha((self.root / relative).read_bytes()), "model": "fixture-1",
                "promptSha256": sha("prompt"), "toolsSha256": sha("tools"), "settingsSha256": sha("settings")}

    def sample_set(self, key, kind="qualification"):
        return {"id": key, "kind": kind, "sha256": sha(key), "sampleCount": 6,
                "groups": [sha("group-" + key)], "sampleDigests": [sha(f"sample-{key}-{i}") for i in range(6)]}

    def write(self, path, value):
        path.write_text(json.dumps(value) + "\n", encoding="utf-8")

    def configure(self):
        self.write(self.catalog_path, self.catalog)
        self.config["catalog"]["sha256"] = sha(self.catalog_path.read_bytes())
        self.write(self.config_path, self.config)

    def mode(self, name):
        (self.external / "mode").write_text(name)

    def invocation(self, action="run"):
        return [sys.executable, "-B", str(RUNNER), "fresh-set", action, "--root", str(self.root), "--json"]

    def command(self, action="run", *args, expected=None):
        result = subprocess.run([*self.invocation(action), *args], capture_output=True, text=True, timeout=35)
        if expected is not None:
            self.assertEqual(result.returncode, expected, (result.stdout, result.stderr))
        self.assertNotIn("private fixture", result.stdout + result.stderr)
        self.assertNotIn("private fixed", result.stdout + result.stderr)
        return result.returncode, json.loads(result.stdout)

    def calls(self):
        path = self.external / "calls"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def report(self):
        text = (self.state / "report.json").read_text()
        for forbidden in ("private fixture", "private fixed", "sampleDigests", "setSha256",
                          "namespace", self.catalog_path.name, str(self.root), sha("group-q1")):
            self.assertNotIn(forbidden, text)
        return json.loads(text)

    def test_three_private_sets_require_two_qualification_rounds_and_holdout(self):
        _, result = self.command(expected=0)
        self.assertEqual((result["state"], result["streak"], result["attempts"], result["passed"]),
                         ("passed", 2, 3, 3))
        self.assertEqual(result["reservedCostMicros"], 300)
        self.assertEqual(result["configurationSha256"], sha(self.config_path.read_bytes()))
        self.assertEqual([entry[3] for entry in self.calls()], ["qualification", "qualification", "holdout"])
        self.assertEqual(self.command("status", expected=0)[1], result)
        self.assertEqual(self.command(expected=0)[1], result)
        self.assertEqual(len(self.calls()), 3)
        self.assertEqual(len(self.report()["rounds"]), 3)
        fixed = (self.state / "fixed-regression.json").read_text()
        self.assertEqual(json.loads(fixed)["state"], "passed")
        self.assertNotIn("private fixed", fixed)
        self.assertFalse((self.state.parent / "runs").exists())

    def test_candidate_one_of_six_below_pinned_baseline_stops_before_holdout(self):
        self.mode("low")
        _, result = self.command(expected=1)
        self.assertEqual((result["state"], result["reason"], result["streak"]),
                         ("failed", "quality-threshold", 0))
        pairs = self.report()["rounds"][0]["aggregate"]
        self.assertEqual(pairs["baseline"]["metrics"]["completion"], 1.0)
        self.assertEqual(pairs["candidate"]["metrics"]["completion"], 1 / 6)
        self.assertEqual(pairs["candidate"]["sampleCount"], 6)
        self.assertEqual(len(self.calls()), 1)
        self.assertEqual(self.command(expected=1)[1], result)
        self.assertEqual(len(self.calls()), 1)

    def test_no_input_false_activation_independent_of_good_mean(self):
        self.mode("noise")
        _, result = self.command(expected=1)
        self.assertEqual(result["reason"], "no-input-false-activations")
        pair = self.report()["rounds"][0]["aggregate"]
        self.assertEqual(pair["candidate"]["metrics"]["completion"], 1)
        self.assertEqual(pair["candidate"]["noInputFalseActivations"], 1)
        self.assertEqual(pair["candidate"]["criticalErrors"], 0)

    def test_critical_and_relative_baseline_gates(self):
        self.mode("critical")
        self.assertEqual(self.command(expected=1)[1]["reason"], "critical-errors")
        self.config["candidate"]["model"] = "fixture-2"
        self.configure()
        self.mode("paired-regression")
        self.assertEqual(self.command(expected=1)[1]["reason"], "quality-threshold")
        self.assertEqual(len(self.calls()), 2)

    def test_holdout_failure_is_final_for_same_candidate(self):
        self.mode("holdout-low")
        _, result = self.command(expected=1)
        self.assertEqual((result["state"], result["attempts"], result["streak"]), ("failed", 3, 0))
        self.assertEqual(self.report()["rounds"][-1]["kind"], "holdout")
        self.mode("pass")
        self.command(expected=1)
        self.assertEqual(len(self.calls()), 3)

    def test_registry_exposure_survives_candidate_and_campaign_changes(self):
        self.mode("low")
        self.command(expected=1)
        first = self.calls()[0][2]
        old_pin = self.config["candidate"]["promptSha256"]
        self.config["candidate"]["promptSha256"] = sha("changed-prompt")
        self.configure()
        self.mode("pass")
        _, retained = self.command(expected=2)
        self.assertEqual((retained["reason"], retained["streak"], retained["attempts"]),
                         ("insufficient-fresh-sets", 1, 2))
        self.assertNotEqual(self.calls()[1][2], first)
        self.config["candidate"]["promptSha256"] = old_pin
        self.configure()
        self.assertEqual(self.command(expected=2)[1]["reason"], "candidate-already-tested")
        self.config["campaignId"] = "another-campaign"
        self.catalog["sets"][0]["id"] = "renamed-source"
        self.catalog["sets"][0]["sha256"] = sha("source transformed")
        self.configure()
        _, result = self.command(expected=2)
        self.assertEqual((result["reason"], result["attempts"]), ("insufficient-fresh-sets", 0))
        self.assertEqual(len(self.calls()), 2)

    def test_append_catalog_for_blocked_fresh_data_preserves_streak(self):
        self.catalog["sets"].pop(1)
        self.configure()
        self.assertEqual(self.command(expected=2)[1]["streak"], 1)
        self.catalog["sets"].append(self.sample_set("final", "holdout"))
        self.configure()
        self.assertEqual(self.command(expected=2)[1]["reason"], "catalog-not-append-only")
        self.catalog["sets"][-1] = self.sample_set("later")
        self.configure()
        self.assertEqual(self.command("status", expected=2)[1]["reason"], "configuration-changed")
        _, result = self.command(expected=0)
        self.assertEqual((result["state"], result["streak"], result["attempts"]), ("passed", 2, 3))
        self.assertEqual(len({entry[2] for entry in self.calls()}), 3)

    def test_reject_source_overlap_and_inconsistent_app_revision_before_ledger(self):
        wrong_revision = sha("old config")
        self.assertEqual(self.command("run", "--revision", wrong_revision, expected=2)[1]["reason"],
                         "configuration-changed")
        self.assertFalse(self.state.exists())
        holdout = self.catalog["sets"].pop()
        self.configure()
        self.assertEqual(self.command(expected=2)[1]["reason"], "invalid-fresh-set-catalog")
        holdout["groups"] = self.catalog["sets"][0]["groups"]
        self.catalog["sets"].append(holdout)
        self.configure()
        self.assertEqual(self.command(expected=2)[1]["reason"], "invalid-fresh-set-catalog")
        self.assertEqual(self.calls(), [])
        self.assertFalse(self.state.exists())

    def test_unconfirmed_attempt_is_read_only_and_new_set_after_receipt(self):
        self.mode("pending")
        _, pending = self.command(expected=2)
        self.assertEqual((pending["state"], pending["reason"], pending["reservedCostMicros"]),
                         ("recovery-required", "broker-receipt-required", 100))
        self.command(expected=2)
        self.mode("pass")
        self.assertEqual(self.command(expected=2)[1]["reason"], "insufficient-fresh-sets")
        calls = self.calls()
        self.assertEqual([entry[0] for entry in calls], ["evaluate", "receipt", "receipt", "evaluate"])
        self.assertEqual(calls[0][1], calls[1][1])
        self.assertEqual(calls[1][1], calls[2][1])
        self.assertNotEqual(calls[2][2], calls[3][2])
        self.assertEqual(self.report()["interrupted"], 1)

    def test_sigint_cancels_owned_evaluator_without_retiring_its_exposure(self):
        self.mode("sleep")
        proc = subprocess.Popen(self.invocation(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            deadline = time.monotonic() + 10
            while not self.calls() and time.monotonic() < deadline:
                time.sleep(0.03)
            self.assertTrue(self.calls())
            proc.send_signal(signal.SIGINT)
            stdout, stderr = proc.communicate(timeout=10)
            self.assertEqual(proc.returncode, 130, (stdout, stderr))
            self.assertEqual(json.loads(stdout)["state"], "interrupted")
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.communicate(timeout=10)
        self.mode("pass")
        self.command(expected=2)
        self.assertEqual([entry[0] for entry in self.calls()], ["evaluate", "receipt", "evaluate"])
        self.assertNotEqual(self.calls()[0][2], self.calls()[-1][2])

    def test_sigint_during_detached_broker_spawn_still_cleans_child(self):
        spec = importlib.util.spec_from_file_location("fresh_set_runner", RUNNER)
        runner = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(runner)
        detached = []
        original_popen = subprocess.Popen

        def interrupt_before_return(argv, **kwargs):
            child = original_popen(argv, **kwargs)
            if argv[0] == str(self.executable):
                detached.append(child)
                os.kill(os.getpid(), signal.SIGINT)
            return child

        previous_handler = signal.getsignal(signal.SIGINT)
        stdout = StringIO()
        with patch.object(subprocess, "Popen", side_effect=interrupt_before_return), redirect_stdout(stdout):
            code = runner.main(["fresh-set", "run", "--root", str(self.root), "--json"])
        self.assertEqual(code, 130)
        self.assertEqual(json.loads(stdout.getvalue())["reservedCostMicros"], 100)
        self.assertEqual(len(detached), 1)
        self.assertIsNotNone(detached[0].poll())
        self.assertEqual(signal.getsignal(signal.SIGINT), previous_handler)

    def test_hard_runner_crash_retains_reservation_and_reads_only_original_receipt(self):
        self.mode("exit-after-crash")
        proc = subprocess.Popen(self.invocation(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            deadline = time.monotonic() + 10
            while not self.calls() and time.monotonic() < deadline:
                time.sleep(0.03)
            self.assertEqual(len(self.calls()), 1)
            proc.kill()
            proc.communicate(timeout=10)
            self.assertEqual(proc.returncode, -signal.SIGKILL)
            while not (self.external / "provider-stopped").exists() and time.monotonic() < deadline:
                time.sleep(0.03)
            self.assertTrue((self.external / "provider-stopped").exists())
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.communicate(timeout=10)
        _, checkpoint = self.command("status", expected=2)
        self.assertEqual((checkpoint["state"], checkpoint["reservedCostMicros"]), ("recovery-required", 100))
        self.mode("pass")
        _, stopped = self.command(expected=2)
        self.assertEqual(stopped["interrupted"], 1)
        calls = self.calls()
        self.assertEqual([entry[0] for entry in calls], ["evaluate", "receipt", "evaluate"])
        self.assertEqual(calls[0][1], calls[1][1])
        self.assertNotEqual(calls[0][2], calls[2][2])

    def test_attempt_timeout_and_campaign_deadline_block_without_replay(self):
        self.config["budget"]["maxSeconds"] = 2
        self.config["budget"]["attemptSeconds"] = 1
        self.configure()
        self.mode("sleep")
        started = time.monotonic()
        _, stopped = self.command(expected=2)
        self.assertEqual((stopped["reason"], stopped["attempts"]), ("broker-timeout", 1))
        time.sleep(max(0, started + 2.1 - time.monotonic()))
        self.mode("pass")
        _, result = self.command(expected=2)
        self.assertEqual((result["reason"], result["attempts"]), ("budget-exhausted", 1))
        self.assertEqual([entry[0] for entry in self.calls()], ["evaluate", "receipt"])

    def test_precharged_cost_stops_before_holdout(self):
        self.config["budget"]["maxCostMicros"] = 200
        self.configure()
        _, result = self.command(expected=2)
        self.assertEqual((result["reason"], result["streak"], result["reservedCostMicros"]),
                         ("budget-exhausted", 2, 200))
        self.assertEqual(len(self.calls()), 2)

    def test_fixed_regression_required_before_broker(self):
        self.regression["checks"][0]["argv"] = [sys.executable, "-c", "raise SystemExit(1)"]
        self.write(self.config_path.with_name("maintainer.json"), self.regression)
        self.assertEqual(self.command(expected=1)[1]["reason"], "regression-failed")
        self.assertEqual(self.calls(), [])

    def test_pin_change_during_broker_discards_pass_verdict(self):
        self.mode("drift")
        _, result = self.command(expected=2)
        self.assertEqual((result["state"], result["reason"], result["passed"]),
                         ("blocked", "candidate-pin-changed", 0))
        self.assertEqual(self.report()["rounds"][0]["aggregate"]["candidate"]["sampleCount"], 6)
        self.assertEqual(len(self.calls()), 1)

    def test_fail_closed_for_raw_invalid_or_unattested_result(self):
        for index, invalid in enumerate(("raw-output", "over-cost", "no-reservation", "wrong-binding")):
            with self.subTest(mode=invalid):
                if index:
                    self.mode("pass")
                    self.command(expected=2)  # retire, never replay the prior attempt
                    self.config["campaignId"] = "fixture-run-" + str(index)
                    self.catalog["sets"] = [self.sample_set("fresh-" + str(index)), self.sample_set("h1", "holdout")]
                    self.configure()
                self.mode(invalid)
                _, result = self.command(expected=2)
                self.assertEqual((result["state"], result["reason"], result["passed"]),
                                 ("recovery-required", "invalid-broker-receipt", 0))
                self.assertIsNone(self.report()["rounds"][0]["aggregate"])


if __name__ == "__main__":
    unittest.main()
