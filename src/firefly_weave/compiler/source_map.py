# Copyright 2026 Firefly Software Foundation.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
# Author: Firefly Software Foundation
# SPDX-License-Identifier: Apache-2.0

"""Source-independent pointers and Unicode code-point source ranges."""

import bisect
import re
from array import array
from functools import cached_property

from firefly_weave.contracts.diagnostics import MAX_PATH_CHARACTERS, SourceRange, bounded_path


def pointer_segment(key: str) -> str:
    return key.replace("~", "~0").replace("/", "~1")


def pointer_child(parent: str, key: str) -> str:
    return f"{parent}/{pointer_segment(key)}"


# A JSON pointer: its text, or the place of the parent and the last segment. What visits many nodes keeps their places,
# because the texts of all of them repeat the names above each one.
type Place = tuple[Place, str] | str


def pointer_text(place: Place) -> str:
    segments: list[str] = []
    while not isinstance(place, str):
        place, segment = place
        segments.append(pointer_child("", segment))
    return place + "".join(reversed(segments))


def bounded_pointer(place: Place) -> str:
    """What ``bounded_path`` makes of the pointer of a place, without a text longer than that."""
    segments: list[str] = []
    while not isinstance(place, str):
        place, segment = place
        segments.append(segment)
    path = bounded_path(place)
    if len(path) < len(place):
        return path
    for segment in reversed(segments):
        if len(path) + len(segment) >= MAX_PATH_CHARACTERS:
            return path
        child = pointer_child(path, segment)
        if len(child) > MAX_PATH_CHARACTERS:
            return path
        path = child
    return path


class SourceMap:
    """The ranges of a text; its lines are only counted once someone asks for one."""

    def __init__(self, text: str, filename: str | None, *, yaml_line_breaks: bool = False) -> None:
        self.filename = filename
        self._text = text
        self._line_breaks = r"\r\n|[\r\n\x85\u2028\u2029]" if yaml_line_breaks else r"\r\n|[\r\n]"

    @cached_property
    def line_starts(self) -> array[int]:
        starts = array("Q", [0])
        starts.extend(match.end() for match in re.finditer(self._line_breaks, self._text))
        return starts

    def span(self, start: int, end: int) -> SourceRange:
        line = bisect.bisect_right(self.line_starts, start)
        end_line = bisect.bisect_right(self.line_starts, end)
        return SourceRange(
            file=self.filename,
            line=line,
            column=start - self.line_starts[line - 1] + 1,
            endLine=end_line,
            endColumn=end - self.line_starts[end_line - 1] + 1,
        )
