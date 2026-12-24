"""Phase I is supervised fine-tuning, not GRPO.

Run training/phase1_sft.py. The reward module remains available for scoring
generations after training. It is not used to update weights in this phase.
"""

import runpy
import sys
from pathlib import Path

if __name__ == "__main__":
    target = Path(__file__).with_name("phase1_sft.py")
    sys.argv[0] = str(target)
    runpy.run_path(str(target), run_name="__main__")
