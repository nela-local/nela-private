"""Reward behavior that must hold before any paid GRPO run."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "python"))

from phase2.reward.aggregate import aggregate_reward
from phase2.reward.color_metrics import analyze_ir_color, contrast_ratio
from phase2.reward.content_metrics import numeric_fidelity
from phase2.reward.evaluate import compile_strict
from phase2.reward.judge_rubric import validate_judge_scores
from phase2.reward.openrouter_judge import JudgeUnavailable, OpenRouterJudge
from phase2.reward.reward_profiles import select_profile
from phase2.rendering.pptx_renderer import render_pptx

COMPILER = ROOT.parent / "presentation-compiler"


def _judge(factual: float = 4.0, visual: float = 4.0) -> dict:
    scores = {name: visual for name in (
        "layout_suitability", "information_hierarchy", "visual_balance", "color_harmony", "color_consistency",
        "typography", "readability", "design_consistency", "professional_polish",
    )}
    scores.update({
        "prompt_adherence": factual,
        "content_relevance": factual,
        "factual_fidelity": factual,
        "narrative_flow": factual,
        "communication_effectiveness": factual,
        "chart_diagram_quality": None,
    })
    return {"rubric_version": "1.0", "scores": scores, "slide_evaluations": [{"slide_index": 0, "score": visual, "issues": []}], "critical_issues": [], "strengths": [], "weaknesses": [], "confidence": 0.8}


class RewardTests(unittest.TestCase):
    def test_invalid_json_skips_quality_credit(self):
        record = aggregate_reward(brief="Academic lecture for students.", validation={"json_parse_valid": False, "schema_valid": False, "compiled": False})
        self.assertEqual(record.total, -1.0)
        self.assertTrue(record.skipped_judge)
        self.assertEqual(record.profile, "academic")

    def test_valid_json_is_not_a_perfect_reward(self):
        record = aggregate_reward(
            brief="Academic lecture for students about rivers.",
            validation={"json_parse_valid": True, "schema_valid": True, "compiled": True, "renderer_compatible": True},
            deterministic={"geometry_score": 1, "contrast_score": 1, "typography_score": 1, "numeric_fidelity": 1, "low_contrast_text_count": 0, "text_overflow_count": 0, "missing_numbers": []},
            judge=_judge(4, 4),
        )
        self.assertLess(record.total, 0.9)
        self.assertGreater(record.total, 0.4)
        self.assertFalse(record.skipped_judge)

    def test_compiled_deck_refuses_compiler_only_reward(self):
        with self.assertRaises(RuntimeError):
            aggregate_reward(
                brief="A general update.",
                validation={"json_parse_valid": True, "schema_valid": True, "compiled": True},
                judge=None,
            )

    def test_wrong_number_cuts_an_attractive_deck(self):
        pretty = aggregate_reward(
            brief="Investor pitch. Revenue is 48%.",
            validation={"json_parse_valid": True, "schema_valid": True, "compiled": True, "renderer_compatible": True},
            deterministic={"geometry_score": 1, "contrast_score": 1, "typography_score": 1, "numeric_fidelity": 0, "low_contrast_text_count": 0, "text_overflow_count": 0, "missing_numbers": ["48%"]},
            judge=_judge(5, 5),
        )
        honest = aggregate_reward(
            brief="Investor pitch. Revenue is 48%.",
            validation={"json_parse_valid": True, "schema_valid": True, "compiled": True, "renderer_compatible": True},
            deterministic={"geometry_score": 1, "contrast_score": 1, "typography_score": 1, "numeric_fidelity": 1, "low_contrast_text_count": 0, "text_overflow_count": 0, "missing_numbers": []},
            judge=_judge(5, 5),
        )
        self.assertLess(pretty.total, honest.total)
        self.assertLess(pretty.total, 0.85)
        self.assertEqual(pretty.profile, "investor")

    def test_academic_and_marketing_weight_the_same_scores_differently(self):
        measured = {"geometry_score": 1, "contrast_score": 1, "typography_score": 1, "numeric_fidelity": 1, "low_contrast_text_count": 0, "text_overflow_count": 0, "missing_numbers": []}
        validation = {"json_parse_valid": True, "schema_valid": True, "compiled": True, "renderer_compatible": True}
        judge = _judge(factual=1.0, visual=5.0)
        judge["scores"]["prompt_adherence"] = 5
        judge["scores"]["communication_effectiveness"] = 5
        judge["scores"]["narrative_flow"] = 5
        academic = aggregate_reward(brief="Academic lecture for students.", validation=validation, deterministic=measured, judge=judge)
        marketing = aggregate_reward(brief="Marketing campaign for the brand.", validation=validation, deterministic=measured, judge=judge)
        self.assertNotEqual(academic.total, marketing.total)
        self.assertLess(academic.semantic, marketing.semantic)

    def test_low_contrast_is_measured(self):
        self.assertLess(contrast_ratio("777777", "888888"), 2)
        report = analyze_ir_color({
            "slides": [{
                "background": "FFFFFF",
                "elements": [
                    {"kind": "text", "z": 2, "box": {"x": 1, "y": 1, "w": 4, "h": 1}, "color": "DDDDDD", "fontSize": 14},
                ],
            }]
        })
        self.assertGreater(report["low_contrast_text_count"], 0)
        self.assertLess(report["contrast_score"], 0.5)
        caption = analyze_ir_color({
            "slides": [{
                "background": "F4F7FB",
                "elements": [
                    {"kind": "text", "role": "caption", "z": 5, "box": {"x": 12, "y": 7, "w": 0.5, "h": 0.22}, "color": "6A7C90", "fontSize": 12},
                ],
            }]
        })
        self.assertEqual(caption["low_contrast_text_count"], 0)

    def test_missing_number_detection(self):
        report = numeric_fidelity("Revenue grew 48% in 2024.", '{"title":"Update"}')
        self.assertIn("48%", report["missing_numbers"])

    def test_judge_schema_rejects_a_free_reward(self):
        with self.assertRaises(ValueError):
            validate_judge_scores({"scores": {"prompt_adherence": 11}})

    def test_openrouter_outage_is_not_a_candidate_score(self):
        os.environ.pop("OPENROUTER_API_KEY", None)
        judge = OpenRouterJudge(model="test/model", cache_dir=tempfile.mkdtemp(), max_retries=0)
        with self.assertRaises(JudgeUnavailable):
            judge.score("brief", [], "missing-key")

    def test_profile_is_stable_for_one_brief(self):
        brief = "Technical architecture of the API gateway."
        self.assertEqual(select_profile(brief), select_profile(brief))
        self.assertEqual(select_profile(brief), "technical")


class CompilerRenderTests(unittest.TestCase):
    def test_fixture_compiles_and_renders_actual_pptx(self):
        fixture = (COMPILER / "fixtures" / "closing.json").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as tmp:
            compiled = compile_strict(COMPILER, "node", fixture, Path(tmp) / "deck")
            self.assertTrue(compiled["compiled"], compiled["stderr"])
            self.assertGreater(compiled["ir"].get("slides", []).__len__(), 0)
            images = render_pptx(compiled["pptx_path"], Path(tmp) / "png")
            self.assertGreaterEqual(len(images), 1)
            self.assertGreater(images[0].stat().st_size, 1000)
            from phase2.reward.color_metrics import analyze_image_palette
            palette = analyze_image_palette([str(images[0])])
            self.assertIn("dominant_colors", palette)
            self.assertGreater(len(palette["dominant_colors"]), 0)


if __name__ == "__main__":
    unittest.main()
