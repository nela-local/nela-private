"""Supervised targets keep whole phrases and do not teach layout tags or a repeated closing title."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from brief_to_deck import brief_to_deck, training_prompt  # noqa: E402


BRIEF = """Title: Tea
Style: academic

Deck
Slide 1: From Garden to Cup (TITLE)
Role: Open
- A short opener.

Slide 2: A Leaf Born in the Misty Mountains (IMAGE_LEFT)
Role: Show the leaf
A Leaf Born in the Misty Mountains
- The journey of a tea leaf begins in the gentle embrace of misty mountains where the sun nurtures the plants.

Slide 3: Where Teams Use This (CARDS)
Role: Uses
- In business settings, RAG enhances customer support, market analysis, and knowledge of the source documents.

Slide 4: Takeaway (CENTERED)
Role: Close
- Fresher answers from the documents you supply.
- Grounded in your data.
"""


class BriefToDeckTests(unittest.TestCase):
    def test_layout_tag_leaves_the_prompt_and_the_title(self):
        prompt = training_prompt(BRIEF)
        deck = brief_to_deck(BRIEF)
        self.assertNotIn("(IMAGE_LEFT)", prompt)
        self.assertIn("[bullets]", prompt)
        titles = [slide["title"] for slide in deck["slides"]]
        self.assertEqual(titles[1], "A Leaf Born in the Misty Mountains")
        self.assertNotIn("IMAGE_LEFT", json.dumps(deck))

    def test_card_heading_ends_on_a_word_and_keeps_the_rest(self):
        card = brief_to_deck(BRIEF)["slides"][2]["cards"][0]
        self.assertFalse(card["heading"].endswith("knowl"))
        self.assertEqual(card["heading"], "In business settings, RAG enhances customer support, market analysis, and")
        self.assertIn("knowledge", card["body"])

    def test_closing_keeps_points_and_does_not_repeat_the_title(self):
        slide = brief_to_deck(BRIEF)["slides"][3]
        self.assertEqual(slide["layout"], "closing")
        self.assertNotIn("message", slide)
        self.assertEqual(slide["points"][0], "Fresher answers from the documents you supply.")


if __name__ == "__main__":
    unittest.main()
