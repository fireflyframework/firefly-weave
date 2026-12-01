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

"""Where a value may hold one that a schema marks secret (``x-secret`` or ``writeOnly``), beside its inferred type.

The type a compile infers for a value keeps a mark only where it copies a schema: an operator's result is a new string
or boolean, and a reference that reads through ``$ref``, a combinator or a schema without ``type`` is unknown. So the
compile keeps a ``Mark`` beside each computed value, and a read of the value follows it back to what the value was
computed from:

- a reference is the value at its path in the input, a step's output, or a loop's item;
- an object or a list keeps each of its parts in its place, and ``coalesce`` is one of its arguments;
- every other operator makes a new value from all of its arguments, marked as a whole when any of them holds a marked
  value;
- a read that ends in a schema follows it as the schema reads: properties, items, combinators, local ``$defs`` and the
  schema bundle. Where the path can't be followed exactly, every schema it may reach counts.

A mark never changes the inferred type, which an artifact keeps as a runtime guard. Each part of a mark a compile makes,
and each step and schema node a read walks, counts in the work of the compile around it.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Final, cast

from firefly_weave.compiler.expressions import ExpressionFailure, array_index, pointer_segments
from firefly_weave.compiler.schemas import spend
from firefly_weave.contracts.values import JsonObject, JsonValue

# What each part of a mark, each step of a read and each schema node it walks counts in the work of a compile.
_MARK_WORK: Final = 1
# How many paths a read follows into one value, and how many more it follows only by their first segment, before it
# reads the value whole.
_PATHS: Final = 16
_FIRST_SEGMENTS: Final = 256


class _Every:
    """The path segment of every element of a list, which is what a loop's item may be."""

    __slots__ = ()

    def __repr__(self) -> str:
        return "EVERY"


EVERY: Final = _Every()
type Path = tuple[str | _Every, ...]


class Mark:
    """Where a value may hold one that a schema marks secret."""

    __slots__ = ()


@dataclass(frozen=True, eq=False, slots=True)
class Schema(Mark):
    """A value of a schema document: marked where the schema marks it."""

    document: JsonObject


@dataclass(frozen=True, eq=False, slots=True)
class Within(Mark):
    """The value at ``path`` inside another value."""

    value: Mark
    path: Path


@dataclass(frozen=True, eq=False, slots=True)
class Fields(Mark):
    """An object with these fields and no other, as an object expression makes it."""

    fields: Mapping[str, Mark]


@dataclass(frozen=True, eq=False, slots=True)
class Items(Mark):
    """A list with these items and no other, as a list expression makes it."""

    items: tuple[Mark, ...]


@dataclass(frozen=True, eq=False, slots=True)
class Each(Mark):
    """A list whose every item is such a value, as a loop collects it."""

    item: Mark


@dataclass(frozen=True, eq=False, slots=True)
class Either(Mark):
    """One of these values."""

    options: tuple[Mark, ...]


@dataclass(frozen=True, eq=False, slots=True)
class Made(Mark):
    """A new value made from all of these, marked as a whole when any of them holds a marked value."""

    sources: tuple[Mark, ...]


# A value that holds nothing a schema marks, and one that is marked as a whole.
CLEAR: Final[Mark] = Either(())
SECRET: Final[Mark] = Schema({"x-secret": True})


def within(value: Mark, path: Path) -> Mark:
    """The value at ``path`` inside ``value``."""
    if not path:
        return value
    if isinstance(value, Within):
        return Within(value.value, value.path + path)
    return Within(value, path)


def expression_mark(expression: JsonValue, read: Callable[[tuple[str, ...]], Mark]) -> Mark:
    """Where the value of an expression may hold a marked one; ``read`` gives that of what a reference reads.

    The expression is walked by its grammar: each node is one ``{tag: value}``, an object's keys are data, and a
    literal holds data. A node outside the grammar, or a pointer that doesn't parse, may read anything, so it reads the
    whole context (the pointer ``""``). Every expression a compile reaches was counted against its depth limit.
    """
    spend(work=_MARK_WORK)
    if not isinstance(expression, dict) or len(expression) != 1:
        return read(())
    tag, value = next(iter(expression.items()))
    if tag == "literal":
        return CLEAR
    if tag == "ref" and isinstance(value, str):
        try:
            segments = pointer_segments(value)
        except ExpressionFailure:
            segments = ()
        return read(segments)
    if tag == "object" and isinstance(value, dict):
        return Fields({key: expression_mark(child, read) for key, child in value.items()})
    if tag == "array" and isinstance(value, list):
        return Items(tuple(expression_mark(child, read) for child in value))
    if tag == "op" and isinstance(value, dict) and isinstance(value.get("args"), list):
        args = tuple(expression_mark(arg, read) for arg in cast(list[JsonValue], value["args"]))
        return Either(args) if value.get("name") == "coalesce" else Made(args)
    return read(())


class MarkReader:
    """Reads marks in one compile; what it finds at a path of a schema document is kept for the reads after it."""

    def __init__(self, bundle: Mapping[str, JsonObject]) -> None:
        self.bundle = bundle
        # By the identity of a document and a path in it; each entry keeps its document, so no identity is reused.
        self.found: dict[tuple[int, Path], tuple[JsonObject, bool]] = {}

    def marked(self, value: Mark, path: Path = ()) -> bool:
        """Whether the value at ``path`` in ``value`` may be marked secret, or hold a value that is."""
        pending: list[tuple[Mark, Path]] = [(value, path)]
        # The paths each value was read at, by its identity. A read at the start of a path finds whatever a read at the
        # whole path finds, and a value read at the empty path is read whole. So a value reached by many paths is read
        # at their first segments instead, of which it has few beside its fields, and read whole after many of them.
        reached: dict[int, set[Path]] = {}
        while pending:
            value, path = pending.pop()
            paths = reached.setdefault(id(value), set())
            if () in paths or path in paths:
                continue
            if len(paths) >= _PATHS + _FIRST_SEGMENTS:
                path = ()
            elif len(paths) >= _PATHS:
                path = path[:1]
                if path in paths:
                    continue
            paths.add(path)
            # What a step keeps grows with its path, so its path counts too.
            spend(work=_MARK_WORK * max(1, len(path)))
            if isinstance(value, Schema):
                if self.schema(value.document, path):
                    return True
            elif isinstance(value, Within):
                pending.append((value.value, value.path + path))
            elif isinstance(value, Made):
                pending.extend((source, ()) for source in value.sources)
            elif isinstance(value, Either):
                pending.extend((option, path) for option in value.options)
            elif isinstance(value, Each):
                pending.append((value.item, path[1:]))
            elif isinstance(value, Fields | Items):
                pending.extend(_parts(value, path))
        return False

    def schema(self, document: JsonObject, path: Path) -> bool:
        found = self.found.get((id(document), path))
        if found is None or found[0] is not document:
            found = self.found[(id(document), path)] = (document, _secret_at(document, path, self.bundle))
        return found[1]


def _parts(value: Fields | Items, path: Path) -> list[tuple[Mark, Path]]:
    """Where a read at ``path`` in an object or a list an expression made goes on: every part for the whole value or
    for every element, else the one part the path names. A part the value doesn't have holds nothing."""
    every = list(value.fields.values()) if isinstance(value, Fields) else list(value.items)
    if not path or isinstance(path[0], _Every):
        return [(part, path[1:]) for part in every]
    if isinstance(value, Fields):
        part = value.fields.get(path[0])
    else:
        index = array_index(path[0], len(value.items))
        part = None if index is None else value.items[index]
    return [] if part is None else [(part, path[1:])]


def carries_secret(schema: JsonValue, bundle: Mapping[str, JsonObject], document: JsonValue = None) -> bool:
    """Whether a schema marks anything secret (``x-secret`` or ``writeOnly``), in it or in a schema it references.

    ``document`` is the root a local ``#/...`` reference resolves against; a bundled reference brings its own document
    and is read whole.
    """
    pending: list[tuple[JsonValue, JsonValue]] = [(schema, schema if document is None else document)]
    seen: set[tuple[str, str]] = set()
    while pending:
        node, root = pending.pop()
        spend(work=_MARK_WORK)
        if isinstance(node, list):
            pending.extend((item, root) for item in node)
        elif isinstance(node, dict):
            if _marked(node):
                return True
            if isinstance(node.get("$dynamicRef"), str) and (str(id(root)), "") not in seen:
                # A dynamic reference may resolve anywhere in its document, as a read through it does.
                seen.add((str(id(root)), ""))
                pending.append((root, root))
            reference = node.get("$ref")
            if isinstance(reference, str):
                name, _, fragment = reference.partition("#")
                key = (name or str(id(root)), fragment if not name else "")
                if key not in seen:
                    seen.add(key)
                    if name:
                        if name in bundle:
                            pending.append((bundle[name], bundle[name]))
                    else:
                        pending.append((_fragment(root, fragment), root))
            pending.extend((value, root) for value in node.values())
    return False


def _marked(node: JsonObject) -> bool:
    return node.get("x-secret") is True or node.get("writeOnly") is True


def _fragment(document: JsonValue, fragment: str) -> JsonValue:
    """The schema a local reference names, or the whole document when the fragment doesn't resolve."""
    try:
        segments = pointer_segments(fragment) if fragment else ()
    except ExpressionFailure:
        return document
    node = document
    for segment in segments:
        if isinstance(node, dict) and segment in node:
            node = node[segment]
        elif isinstance(node, list) and (index := array_index(segment, len(node))) is not None:
            node = node[index]
        else:
            return document
    return node


_BRANCHES: Final = ("allOf", "anyOf", "oneOf")
_CONDITIONS: Final = ("if", "then", "else", "not")
# Where every element of a list may be, and every field of an object, which a loop over anything else would read.
_EVERY_CHILD: Final = ("additionalProperties", "unevaluatedProperties", "items", "unevaluatedItems", "contains")


def _secret_at(document: JsonObject, path: Path, bundle: Mapping[str, JsonObject]) -> bool:
    """Whether the value at ``path`` in a document's values may be marked secret, or hold a value that is."""
    pending: list[tuple[JsonValue, JsonValue, int]] = [(document, document, 0)]
    seen: set[tuple[int, int]] = set()
    while pending:
        node, root, depth = pending.pop()
        if not isinstance(node, dict) or (id(node), depth) in seen:
            continue
        seen.add((id(node), depth))
        spend(work=_MARK_WORK)
        if _marked(node):
            return True
        if depth == len(path):
            if carries_secret(node, bundle, root):
                return True
            continue
        reference = node.get("$ref")
        if isinstance(reference, str):
            name, _, fragment = reference.partition("#")
            if not name:
                pending.append((_fragment(root, fragment), root, depth))
            elif name in bundle:
                pending.append((_fragment(bundle[name], fragment), bundle[name], depth))
        if isinstance(node.get("$dynamicRef"), str) and carries_secret(root, bundle):
            return True
        for keyword in _BRANCHES:
            branches = node.get(keyword)
            if isinstance(branches, list):
                pending.extend((branch, root, depth) for branch in branches)
        pending.extend((node[keyword], root, depth) for keyword in _CONDITIONS if keyword in node)
        for keyword in ("dependentSchemas", "patternProperties"):
            group = node.get(keyword)
            if isinstance(group, dict):
                step = 0 if keyword == "dependentSchemas" else 1
                pending.extend((value, root, depth + step) for value in group.values())
        segment = path[depth]
        properties = node.get("properties")
        prefix = node.get("prefixItems")
        if isinstance(segment, _Every):
            children = [*(properties.values() if isinstance(properties, dict) else ())]
            children += [*(prefix if isinstance(prefix, list) else ()), *(node.get(key) for key in _EVERY_CHILD)]
            pending.extend((child, root, depth + 1) for child in children)
            continue
        if isinstance(properties, dict) and segment in properties:
            pending.append((properties[segment], root, depth + 1))
        else:
            for keyword in ("additionalProperties", "unevaluatedProperties"):
                pending.append((node.get(keyword), root, depth + 1))
        index = array_index(segment)
        if index is not None:
            if isinstance(prefix, list) and index < len(prefix):
                pending.append((prefix[index], root, depth + 1))
            else:
                pending.extend((node.get(keyword), root, depth + 1) for keyword in ("items", "unevaluatedItems"))
            pending.append((node.get("contains"), root, depth + 1))
    return False
