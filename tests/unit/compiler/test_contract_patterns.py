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

"""The patterns of Weave's own contracts, whose searches their work decides, are each reviewed here."""

from dataclasses import dataclass

from firefly_weave.compiler import schemas

# A reference to a node, an agent or a tool, as the contracts write it.
_INDEX = (
    r"(?:0|[1-9][0-9]{0,14}|[1-8][0-9]{15}|900[0-6][0-9]{12}|90070[0-9]{11}|90071[0-8][0-9]{10}|900719[0-8][0-9]{9}"
    r"|9007199[0-1][0-9]{8}|90071992[0-4][0-9]{7}|900719925[0-3][0-9]{6}|9007199254[0-6][0-9]{5}"
    r"|90071992547[0-3][0-9]{4}|9007199254740[0-8][0-9]{2}|90071992547409[0-8][0-9]|9007199254740990|9007199254740991)"
)
_COUNT = (
    r"(?:[1-9][0-9]{0,14}|[1-8][0-9]{15}|900[0-6][0-9]{12}|90070[0-9]{11}|90071[0-8][0-9]{10}|900719[0-8][0-9]{9}"
    r"|9007199[0-1][0-9]{8}|90071992[0-4][0-9]{7}|900719925[0-3][0-9]{6}|9007199254[0-6][0-9]{5}"
    r"|90071992547[0-3][0-9]{4}|9007199254740[0-8][0-9]{2}|90071992547409[0-8][0-9]|9007199254740990|9007199254740991)"
)
_NODE = r"(?:@?[A-Za-z0-9][A-Za-z0-9_.:@-]*(?:\[" + _INDEX + r"\])*(?:#[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?(?:~" + _COUNT
_NODE += r")?)"
_IDENTIFIER = r"(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)"
_SEMVER = (
    r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:"
    + _IDENTIFIER
    + r")(?:\."
    + _IDENTIFIER
    + r")*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$"
)
_ACTION = r"action:[A-Za-z0-9][A-Za-z0-9_.-]*@(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?"
_ACTION += r"(\+[0-9A-Za-z.-]+)?"

REVIEWED = frozenset(
    {
        "^(0|[1-9][0-9]{0,11})$",
        "^(?:/(?:[^~/]|~[01])*)*$",
        "^(?:/[A-Za-z]+)*$",
        "^" + _SEMVER,
        "^" + _NODE + "$",
        "^" + _NODE + "?$",
        "^(?:node:" + _NODE + "|agent:" + _NODE + "|tool:" + _NODE + "/[A-Za-z][A-Za-z0-9_-]{0,63}|" + _ACTION + ")$",
        "^WV-[A-Z0-9]+(?:-[A-Z0-9_]+)+$",
        "^[!-~]+$",
        "^[0-9]{1,15}$",
        "^[0-9a-f]{64}$",
        "^[A-Z][A-Z0-9_-]{0,63}$",
        "^[A-Z][A-Z0-9_.-]*$",
        "^[A-Za-z0-9.-]+$",
        "^[A-Za-z0-9][A-Za-z0-9.!+_-]{0,127}$",
        "^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$",
        "^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$",
        "^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$",
        "^[A-Za-z0-9][A-Za-z0-9._:/-]*$",
        "^[A-Za-z0-9][A-Za-z0-9_.-]*$",
        "^[A-Za-z0-9][A-Za-z0-9_.-]*@" + _SEMVER,
        "^[A-Za-z0-9_-]+$",
        "^[A-Za-z0-9_. /-]{1,100}$",
        "^[A-Za-z][A-Za-z0-9_-]{0,63}$",
        "^[A-Za-z][A-Za-z0-9_.-]*$",
        "^[^\\x00-\\x1f\\x7f-\\x9f]*$",
        "^[^\\x00-\\x1f\\x7f-\\x9f]+$",
        "^[a-f0-9]{64}$",
        "^[a-zA-Z0-9!#$&^_.+-]+/[a-zA-Z0-9!#$&^_.+-]+$",
        "^[a-zA-Z0-9.+-]+/[a-zA-Z0-9.+-]+$",
        "^[a-zA-Z0-9/][a-zA-Z0-9_./:@-]*$",
        "^[a-zA-Z0-9][a-zA-Z0-9._:/-]*@sha256:[0-9a-f]{64}$",
        "^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$",
        "^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$",
        "^[a-z][a-z0-9_-]{0,31}$",
        "^[a-z][a-z0-9_]{0,63}$",
        "^sha256:[a-f0-9]{64}$",
        "^workflow\\.schema\\.json#/\\$defs/[A-Za-z]+$",
    }
)

# The characters of a pattern in ASCII mode, and one more for every other character.
_ALL = frozenset(range(129))


@dataclass(frozen=True)
class _Node:
    """What a part of a pattern matches: characters, a sequence, a choice, a repeat or an anchor."""

    kind: str
    chars: frozenset[int] = frozenset()
    parts: tuple["_Node", ...] = ()
    unbounded: bool = False
    least: int = 1


class _Parser:
    """The syntax that the patterns of the contracts use."""

    def __init__(self, pattern: str) -> None:
        self.pattern, self.index = pattern, 0

    def peek(self) -> str:
        return self.pattern[self.index] if self.index < len(self.pattern) else ""

    def take(self) -> str:
        char = self.peek()
        self.index += 1
        return char

    def parse(self) -> _Node:
        node = self.choice()
        assert self.index == len(self.pattern), self.pattern[self.index :]
        return node

    def choice(self) -> _Node:
        branches = [self.sequence()]
        while self.peek() == "|":
            self.take()
            branches.append(self.sequence())
        return branches[0] if len(branches) == 1 else _Node("choice", parts=tuple(branches))

    def sequence(self) -> _Node:
        items = []
        while self.peek() not in {"", "|", ")"}:
            items.append(self.repeat(self.atom()))
        return _Node("sequence", parts=tuple(items))

    def atom(self) -> _Node:
        char = self.take()
        if char == "(":
            if self.pattern.startswith("?:", self.index):
                self.index += 2
            inner = self.choice()
            assert self.take() == ")"
            return inner
        if char == "[":
            return _Node("chars", chars=self.members())
        if char in "^$":
            return _Node("anchor")
        if char == ".":
            return _Node("chars", chars=_ALL - {ord("\n")})
        return _Node("chars", chars=frozenset({self.escaped() if char == "\\" else ord(char)}))

    def escaped(self) -> int:
        char = self.take()
        if char == "x":
            digits = self.take() + self.take()
            return int(digits, 16)
        assert not char.isalnum(), char
        return ord(char)

    def members(self) -> frozenset[int]:
        negated = self.peek() == "^"
        if negated:
            self.take()
        found: set[int] = set()
        first = True
        while first or self.peek() != "]":
            first = False
            char = self.take()
            low = self.escaped() if char == "\\" else ord(char)
            if self.peek() == "-" and self.pattern[self.index + 1] != "]":
                self.take()
                char = self.take()
                high = self.escaped() if char == "\\" else ord(char)
                found.update(range(low, high + 1))
            else:
                found.add(low)
        self.take()
        chars = frozenset(min(char, 128) for char in found)
        return _ALL - chars if negated else chars

    def repeat(self, node: _Node) -> _Node:
        char = self.peek()
        if char in {"*", "+", "?"}:
            self.take()
            return _Node("repeat", parts=(node,), unbounded=char != "?", least=int(char == "+"))
        if char == "{":
            end = self.pattern.index("}", self.index)
            least, comma, most = self.pattern[self.index + 1 : end].partition(",")
            self.index = end + 1
            return _Node("repeat", parts=(node,), unbounded=bool(comma) and not most, least=int(least))
        return node


def _nullable(node: _Node) -> bool:
    if node.kind == "chars":
        return False
    if node.kind == "anchor":
        return True
    if node.kind == "sequence":
        return all(_nullable(part) for part in node.parts)
    if node.kind == "choice":
        return any(_nullable(part) for part in node.parts)
    return node.least == 0 or _nullable(node.parts[0])


def _first(node: _Node) -> frozenset[int]:
    """The characters that a match of the node can begin with."""
    if node.kind == "chars":
        return node.chars
    if node.kind == "sequence":
        found: frozenset[int] = frozenset()
        for part in node.parts:
            found |= _first(part)
            if not _nullable(part):
                break
        return found
    return frozenset().union(*(_first(part) for part in node.parts))


def _chars(node: _Node) -> frozenset[int]:
    """Every character that a match of the node can hold."""
    return node.chars.union(*(_chars(part) for part in node.parts))


def _repeats(node: _Node) -> list[_Node]:
    """The unbounded repeats inside a node, at any depth, and the node itself if it is one."""
    found = [node] if node.kind == "repeat" and node.unbounded else []
    for part in node.parts:
        found += _repeats(part)
    return found


def problems(pattern: str) -> list[str]:
    """Why a pattern isn't safe to search without a time limit: an anchor missing, or a repeat that may match its
    characters in more than one way."""
    root = _Parser(pattern).parse()
    found = []
    items = root.parts if root.kind == "sequence" else ()
    if not items or items[0].kind != "anchor" or items[-1].kind != "anchor" or not pattern.startswith("^"):
        found.append("not anchored at both ends")
    for outer in _repeats(root):
        body = outer.parts[0]
        if _nullable(body):
            found.append("a repeat of what may be empty")
        starts = _first(body)
        for inner in _repeats(body):
            if _chars(inner.parts[0]) & starts:
                found.append("a repeat inside a repeat over the characters that begin it")
    return found


NESTED = "a repeat inside a repeat over the characters that begin it"
EMPTY = "a repeat of what may be empty"
UNSAFE = {
    "^(?:a*)*$": [EMPTY, NESTED],
    "^(?:/?a+)+$": [NESTED],
    "^(?:/a|b*)*$": [EMPTY, NESTED],
    "^(?:a{2,})+$": [NESTED],
    "^a|b$": ["not anchored at both ends"],
    "[a-z]+$": ["not anchored at both ends"],
}


def test_every_pattern_of_the_contracts_is_reviewed():
    # The review finds what isn't safe; every pattern of the contracts is on the list, and the review passes each.
    assert {pattern: problems(pattern) for pattern in UNSAFE} == UNSAFE
    assert schemas._contract_patterns() == REVIEWED
    assert {pattern: problems(pattern) for pattern in sorted(REVIEWED) if problems(pattern)} == {}
