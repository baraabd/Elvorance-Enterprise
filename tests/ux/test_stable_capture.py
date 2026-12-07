import tempfile
import unittest
from io import BytesIO
from pathlib import Path

from PIL import Image

from stable_capture import stable_screenshot


def png(value, size=(4, 4)):
    output = BytesIO()
    Image.new('RGB', size, (value, value, value)).save(output, format='PNG')
    return output.getvalue()


class FakePage:
    def __init__(self, frames):
        self.frames = iter(frames)
        self.captures = 0
        self.fonts_ready = False

    def wait_for_function(self, expression, *, timeout):
        assert expression == "document.fonts.status === 'loaded'" and timeout == 5000
        self.fonts_ready = True

    def wait_for_timeout(self, timeout):
        assert self.fonts_ready and timeout == 50

    def screenshot(self, **options):
        assert options == dict(full_page=True, animations='disabled', caret='hide', timeout=5000)
        self.captures += 1
        return next(self.frames)


class StableCaptureTests(unittest.TestCase):
    def test_requires_two_consecutive_exact_frames(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'capture.png'
            page = FakePage([png(10), png(20), png(10), png(10)])
            self.assertEqual(stable_screenshot(page, path), 4)
            self.assertEqual(path.read_bytes(), png(10))

    def test_does_not_accept_even_one_level_difference(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'capture.png'
            path.write_bytes(png(0))
            page = FakePage([png(10), png(11)] * 3)
            with self.assertRaisesRegex(RuntimeError, 'after 6 captures'):
                stable_screenshot(page, path)
            self.assertEqual(page.captures, 6)
            self.assertFalse(path.exists(), 'Stale evidence must not survive a failed capture')

    def test_dimensions_must_stabilize_too(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'capture.png'
            page = FakePage([png(10), png(10, (5, 4)), png(10, (5, 4))])
            self.assertEqual(stable_screenshot(page, path), 3)

    def test_corrupt_capture_fails_without_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'capture.png'
            with self.assertRaises(OSError):
                stable_screenshot(FakePage([b'not an image']), path)
            self.assertFalse(path.exists())

    def test_cannot_disable_stability_with_one_attempt(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(ValueError):
                stable_screenshot(FakePage([]), Path(directory) / 'capture.png', max_attempts=1)


if __name__ == '__main__':
    unittest.main()
