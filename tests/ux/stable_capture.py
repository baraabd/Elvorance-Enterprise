"""Bounded, exact screenshot stabilization, independent of any golden image.

A single screenshot after a fixed sleep can catch an unfinished compositor frame.
Require two consecutive *pixel-identical* captures before publishing evidence.
The downstream cross-run pixel gate remains unchanged and is still authoritative.
"""
from __future__ import annotations

from io import BytesIO
from pathlib import Path
from typing import Protocol

from PIL import Image


class CapturePage(Protocol):
    def wait_for_function(self, expression: str, *, timeout: int) -> object: ...
    def wait_for_timeout(self, timeout: int) -> None: ...
    def screenshot(self, *, full_page: bool, animations: str, caret: str, timeout: int) -> bytes: ...


def stable_screenshot(page: CapturePage, path: Path, *, max_attempts: int = 6) -> int:
    """Return captures used; fail closed without retaining stale/unstable evidence."""
    if max_attempts < 2:
        raise ValueError('At least two captures are required for stability.')
    path.unlink(missing_ok=True)
    page.wait_for_function("document.fonts.status === 'loaded'", timeout=5000)
    previous: tuple[tuple[int, int], bytes] | None = None
    for attempt in range(1, max_attempts + 1):
        page.wait_for_timeout(50)
        content = page.screenshot(full_page=True, animations='disabled', caret='hide', timeout=5000)
        with Image.open(BytesIO(content)) as image:
            pixels = (image.size, image.convert('RGBA').tobytes())
        if pixels == previous:
            path.write_bytes(content)
            return attempt
        previous = pixels
    raise RuntimeError(f'Screenshot did not stabilize after {max_attempts} captures: {path.name}')
