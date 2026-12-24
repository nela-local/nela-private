import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))
COMPILER = ROOT.parent / "presentation-compiler"

from brief_to_deck import brief_to_deck  # noqa: E402
from dataset_adapter import load_samples, summarize  # noqa: E402
from nela_validator import InfrastructureError, NelaPresentationValidator  # noqa: E402
from rewards import NelaJsonReward, zero_variance_fraction  # noqa: E402

VALID_SLIDE = json.dumps({
    "id": "s1",
    "layout": "comparison",
    "title": "Cloud vs Local AI",
    "left": {"heading": "Cloud", "points": ["Remote inference"]},
    "right": {"heading": "Local", "points": ["On-device inference"]},
})
VALID_DECK = Path(COMPILER / "fixtures" / "local_ai.json").read_text(encoding="utf-8")


class ValidatorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.validator = NelaPresentationValidator(str(COMPILER), timeout_seconds=10)
        cls.validator._ensure()

    @classmethod
    def tearDownClass(cls):
        cls.validator.close()

    def test_valid_slide_and_deck(self):
        slide = self.validator.validate(VALID_SLIDE, expected_slide_count=1, kind="slide")
        self.assertTrue(slide.valid, slide.errors)
        deck = self.validator.validate(VALID_DECK, expected_slide_count=5, kind="deck")
        self.assertTrue(deck.valid, deck.errors)
        self.assertGreater(deck.validation_time_ms, 0)

    def test_invalid_syntax_fence_truncated(self):
        self.assertFalse(self.validator.validate("{").json_parse_valid)
        fenced = self.validator.validate("```json\n" + VALID_SLIDE + "\n```")
        self.assertFalse(fenced.json_parse_valid)
        self.assertFalse(fenced.schema_valid)

    def test_schema_and_semantic_failures(self):
        unsupported = self.validator.validate(json.dumps({"id": "s1", "layout": "origami", "title": "X"}))
        self.assertTrue(unsupported.json_parse_valid)
        self.assertFalse(unsupported.schema_valid)
        theme = self.validator.validate(json.dumps({
            "schema_version": "1.0.0", "title": "T", "theme": "not-a-theme",
            "slides": [{"id": "s1", "layout": "title", "title": "Hello"}],
        }))
        self.assertFalse(theme.schema_valid)
        self.assertTrue(any(item["code"] == "UNKNOWN_THEME" for item in theme.errors))
        missing = self.validator.validate(json.dumps({"id": "s1", "layout": "comparison", "title": "T"}))
        self.assertFalse(missing.valid)
        self.assertTrue(any(item["code"] == "MISSING_CONTENT" for item in missing.errors))
        empty = self.validator.validate(json.dumps({
            "schema_version": "1.0.0", "title": "T", "theme": "corporate_light", "slides": [],
        }))
        self.assertFalse(empty.schema_valid)
        count = self.validator.validate(VALID_DECK, expected_slide_count=9)
        self.assertTrue(count.schema_valid)
        self.assertFalse(count.complete)
        chart = self.validator.validate(json.dumps({
            "schema_version": "1.0.0", "title": "T", "theme": "corporate_light",
            "slides": [{"id": "s1", "layout": "chart", "title": "C", "chart": {"type": "bar", "data_ref": "nope", "x": "year", "y": ["revenue"]}}],
        }))
        self.assertFalse(chart.semantic_valid)
        image = self.validator.validate(json.dumps({
            "schema_version": "1.0.0", "title": "T", "theme": "corporate_light",
            "slides": [{"id": "s1", "layout": "image_text", "title": "I", "asset_id": "missing", "body": "Text"}],
        }))
        self.assertTrue(any(item["code"] == "MISSING_ASSET" for item in image.errors))
        duplicate = self.validator.validate(json.dumps({
            "schema_version": "1.0.0", "title": "T", "theme": "corporate_light",
            "slides": [
                {"id": "s1", "layout": "title", "title": "A"},
                {"id": "s1", "layout": "title", "title": "B"},
            ],
        }))
        self.assertTrue(any(item["code"] == "DUPLICATE_ID" for item in duplicate.errors))
        version = self.validator.validate(json.dumps({
            "schema_version": "9.0.0", "title": "T", "theme": "corporate_light",
            "slides": [{"id": "s1", "layout": "title", "title": "A"}],
        }))
        self.assertFalse(version.schema_valid)

    def test_batch_and_repeat_and_reward_order(self):
        results = self.validator.validate_batch([VALID_SLIDE, "{", VALID_DECK], expected_slide_count=[1, 1, 5])
        self.assertEqual([item.json_parse_valid for item in results], [True, False, True])
        reward = NelaJsonReward(self.validator)
        scores = reward.score_batch(
            [VALID_DECK, VALID_SLIDE, "{", "```json\n{}\n```"],
            metadata=[
                {"expected_slide_count": 5, "task_kind": "deck"},
                {"expected_slide_count": 1, "task_kind": "slide"},
                {"expected_slide_count": 1, "task_kind": "slide"},
                {"expected_slide_count": 1, "task_kind": "slide"},
            ],
        )
        self.assertGreater(scores[0].total, scores[2].total)
        self.assertGreater(scores[1].total, scores[2].total)
        self.assertLess(scores[2].total, 0.2)
        again = reward.score_batch([VALID_SLIDE], metadata={"expected_slide_count": 1, "task_kind": "slide"})
        self.assertEqual(scores[1].total, again[0].total)
        self.assertEqual(zero_variance_fraction([[0, 0, 0, 0], [0.1, 0.2]]), 0.5)

    def test_large_input_is_infrastructure(self):
        result = self.validator.validate("{" + ("x" * 250_000))
        self.assertIsNotNone(result.infrastructure_error)
        self.assertNotEqual(result.infrastructure_error["code"], "INVALID_JSON")

    def test_worker_survives_bad_request_line(self):
        worker = COMPILER / "dist" / "src" / "worker.js"
        completed = subprocess.run(
            ["node", str(worker)],
            input='not-json\n' + json.dumps({"request_id": "ok", "candidate": VALID_SLIDE, "mode": "strict", "kind": "slide", "expected_slide_count": 1}) + "\n",
            text=True,
            capture_output=True,
            check=False,
        )
        lines = [json.loads(line) for line in completed.stdout.splitlines() if line.strip()]
        self.assertEqual(lines[0]["infrastructure_error"]["code"], "BAD_REQUEST")
        self.assertTrue(lines[1]["renderer_compatible"])

    def test_timeout(self):
        slow = NelaPresentationValidator(str(COMPILER), timeout_seconds=0.2, env={"NELA_TEST_SLEEP_MS": "2000"})
        with self.assertRaises(InfrastructureError):
            slow.validate("__SLEEP__")
        slow.close()

    def test_brief_becomes_compiler_valid_deck(self):
        root = ROOT.parents[1] / "nela-sdk" / "python" / "dataset"
        brief = (root / "prompts" / "prompt-001").read_text(encoding="utf-8")
        deck = brief_to_deck(brief)
        result = self.validator.validate(json.dumps(deck), expected_slide_count=5, kind="deck")
        self.assertTrue(result.valid, result.errors)
        self.assertNotIn(json.dumps(deck), brief)

    def test_dataset_has_no_fabricated_targets(self):
        root = ROOT.parents[1] / "nela-sdk" / "python" / "dataset"
        if not root.is_dir():
            self.skipTest("local dataset is absent")
        samples = load_samples(root, task_kind="deck")
        summary = summarize(samples)
        self.assertGreater(summary["count"], 0)
        self.assertEqual(summary["sft_targets"], 0)
        self.assertNotIn("target_json", samples[0].prompt)


if __name__ == "__main__":
    unittest.main()
