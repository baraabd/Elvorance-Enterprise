"""Keep candidate-repeat evidence on the same rendering path as the first capture."""
from pathlib import Path
import shlex
import unittest

ROOT = Path(__file__).resolve().parents[2]


def validate_capture_commands(source):
    commands = [
        shlex.split(line.strip())
        for line in source.splitlines()
        if line.strip().startswith('python tests/ux/browser_audit.py ')
    ]
    if len(commands) != 3:
        raise ValueError('Expected baseline, candidate and independent repeat captures.')
    for index, command in enumerate(commands):
        for flag, value in [('--chromium', '$CHROMIUM'),
                            ('--widths', '$DEMO_CAPTURE_WIDTHS'),
                            ('--axe', '$AXE')]:
            if flag not in command or command[command.index(flag) + 1] != value:
                raise ValueError('All captures must use the same browser, viewport order and axe pass.')
        if '--screenshots' not in command or (index > 0 and '--strict' not in command):
            raise ValueError('Candidate and repeat must retain screenshots and strict checks.')
    if "DEMO_CAPTURE_WIDTHS: '320,390,768,1440'" not in source:
        raise ValueError('All original viewports, including the 320px pass, are required.')


class CaptureWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = (ROOT / '.github/workflows/enterprise-ux.yml').read_text()

    def test_baseline_candidate_and_repeat_use_equivalent_capture_conditions(self):
        validate_capture_commands(self.source)

    def test_repeat_without_accessibility_pass_is_rejected(self):
        before, repeat = self.source.split('--output "$E/after/repeat"', 1)
        changed = before + '--output "$E/after/repeat"' + repeat.replace(' --axe "$AXE"', '', 1)
        with self.assertRaises(ValueError):
            validate_capture_commands(changed)

    def test_repeat_with_different_viewport_history_is_rejected(self):
        before, repeat = self.source.split('--output "$E/after/repeat"', 1)
        changed = before + '--output "$E/after/repeat"' + repeat.replace('"$DEMO_CAPTURE_WIDTHS"', '390,768,1440', 1)
        with self.assertRaises(ValueError):
            validate_capture_commands(changed)

    def test_repeat_cannot_drop_strict_checks(self):
        before, repeat = self.source.split('--output "$E/after/repeat"', 1)
        changed = before + '--output "$E/after/repeat"' + repeat.replace(' --strict', '', 1)
        with self.assertRaises(ValueError):
            validate_capture_commands(changed)
