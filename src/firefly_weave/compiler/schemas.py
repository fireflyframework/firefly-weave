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

"""Network-free schema preparation and bounded Draft 2020-12 payload evaluation."""

from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import sys
import time
from collections import ChainMap, OrderedDict
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from decimal import Decimal
from functools import cache
from types import MappingProxyType
from typing import Any, NamedTuple, NoReturn, cast

import regex
import rfc8785
from jsonschema import Draft202012Validator, FormatChecker, validators
from jsonschema.exceptions import SchemaError, ValidationError
from pydantic import TypeAdapter
from pydantic import ValidationError as ModelValidationError
from referencing import Registry, Resource
from referencing.exceptions import NoSuchResource
from referencing.jsonschema import DRAFT202012

from firefly_weave.compiler.schema_profile import (
    DEFAULT_CONTRACT_LIMITS,
    DIALECT,
    SCHEMA_ARRAYS,
    SCHEMA_MAPS,
    SCHEMA_SINGLE,
    SUPPORTED_FORMATS,
    SUPPORTED_KEYWORDS,
    SchemaLimits,
)
from firefly_weave.compiler.source_map import Place, pointer_child, pointer_text
from firefly_weave.contracts.diagnostics import Diagnostic
from firefly_weave.contracts.schema_export import contract_models, export_schemas
from firefly_weave.contracts.values import MAX_SAFE_INTEGER, JsonObject, JsonValue

_LOG = logging.getLogger(__name__)
_DEFAULT_LIMITS = SchemaLimits()
_LOCAL_NAME = re.compile(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*")
_FORMATS = FormatChecker(formats=sorted(SUPPORTED_FORMATS))
# A search that the engine stops before its thread spent the CPU budget is tried again, each time with twice the time.
_SEARCH_TRIES = 8
# What the stopped tries of one validation, or of one compile, may last together, in seconds for each second of the CPU
# budget of a validation.
_WAIT_PER_CPU_SECOND = 100
# The largest search, as the length of its pattern times the length of its string, that keeps the interpreter. The
# slowest one of this size measured keeps it for 44 ms. At a quarter of it, 20 ms, a valid string of 8,000 characters
# can still use up its tries beside two threads busy in Python, as a larger search can at this size.
_HELD_SEARCH = 262_144
# In a check of Weave's own contracts, a search with one of their patterns that keeps the interpreter counts one unit
# of the work of its validation for each 16 of its size, and its time decides nothing. The slowest one measured, of a
# JSON pointer that repeats an escape, takes about 20 ns for each part of its size, as its time grows with the square
# of its length: 0.3 µs a unit, and about 5 ms on the machine measured. A unit of an ordinary check of the contracts
# takes about 1 µs. One that lasts a second is a fault.
_OWN_SEARCH_SIZE = 16
_OWN_SEARCH_SECONDS = 1.0
# How many characters a shorthand such as \d or [:alpha:] in a character class counts as in the size of a search.
_CLASS_SHORTHAND = 12
_CLASS_TOKEN = re.compile(r"\\(?P<escaped>.)|(?P<named>\[:[^\[\]\\]*:\])|(?P<opened>\[\^?\]?)|\]", re.DOTALL)
# A POSIX class in a class, such as "[:alpha:]", as the engine reads one: a name, or a name and a value after ":" or
# "=", between "[:" and ":]". Its "]" doesn't end the class; anything else that begins with "[:" is characters of it.
_POSIX_CLASS = re.compile(r"\[:\^?[A-Za-z0-9 &_.-]*(?:[:=][A-Za-z0-9 &_./-]*[A-Za-z0-9&_./-][A-Za-z0-9 &_./-]*)?:\]")
# How far the thread's CPU clock moves at a time: Windows charges a whole tick to the thread that runs at its end.
_CPU_STEP = 1 / 64 if sys.platform == "win32" else 0.0
# What a schema counts as in the work of a whole definition each time that it is checked, what a new one counts more,
# and each of its nodes: those of a new one are prepared, and those of another one with the same content only read.
_SCHEMA_WORK = 10
_NEW_SCHEMA_WORK = 40
_NODE_WORK = 8
_READ_NODE_WORK = 1
# How many bytes of a schema count as one unit of work. Compiling a pattern counts 60 and 4 for each of its characters,
# and each search that the engine runs counts 4 more than one that is already known: a short pattern takes about 16 µs
# to compile, a long one 2.3 to 3.6 µs a character, so 0.6 to 0.9 µs a unit, and a search about 4 µs with its clocks.
_WORK_BYTES = 200
_COMPILE_WORK = 60
_PATTERN_WORK = 4
_SEARCH_WORK = 4
# How deep the groups of a pattern nest at most where the work of a definition counts. The engine's parser takes about
# 6 frames of Python's stack for each, so 32 take about 200 of the 1,000 that Python allows; how many more a pattern
# can have would depend on what called it, and on what the engine already compiled.
_PATTERN_DEPTH = 32
# How much work is done at most between two readings of the clock, and what a node that is checked against the
# metaschema counts as in it.
_CLOCK_WORK = 1_000
_CHECKED_NODE_WORK = 100
_CHECKS_SPENT = "Schema checks of the whole definition exceeded their limits."
_TOTAL_SPENT = "Pattern searches of the whole compile exceeded their time budget."


class _Failure(Exception):
    def __init__(self, code: str, path: str = "", *, message: str | None = None) -> None:
        self.code = code
        self.path = path
        self.message = message


class ValueLimit(_Failure):
    """A limit that the check of a value reached: the size or the time of its pattern searches, or its work.

    Every other limit is one that the schemas or the value don't fit, whatever their check would do.
    """


def _issue(code: str, path: str = "", message: str | None = None) -> Diagnostic:
    messages = {
        "SECRET_VALUE": "Classified secret values cannot enter durable orchestration.",
        "INVALID_FORMAT": "Value does not satisfy the declared format.",
        "INVALID_SCHEMA": "Schema is not valid Draft 2020-12.",
        "INVALID_INSTANCE": "Value does not satisfy the declared contract.",
        "UNSUPPORTED_FORMAT": "Format is outside the supported schema profile.",
        "UNSUPPORTED_KEYWORD": "Keyword is outside the supported schema profile.",
        "UNSUPPORTED_DIALECT": "Schema dialect is not supported.",
        "UNSUPPORTED_PATTERN": "Pattern is outside the supported regex subset.",
        "INVALID_REF": "Reference must resolve to a schema in the local bundle.",
        "RECURSIVE_REF": "Recursive user schemas are not supported.",
        "RESOURCE_LIMIT": "Schema or payload validation resource budget exceeded.",
        "DIAGNOSTICS_TRUNCATED": "Additional validation diagnostics were omitted.",
    }
    return Diagnostic(
        code=f"WV-SCHEMA-{code}", severity="error", stage="schema", message=message or messages[code], path=path
    )


def _failed(error: Exception, *, located: bool = True) -> Diagnostic:
    if not isinstance(error, _Failure):
        return _issue("RESOURCE_LIMIT")
    return _issue(error.code, error.path if located else "", error.message)


def _measure(value: object, *, byte_limit: int, node_limit: int, depth_limit: int) -> tuple[int, int]:
    """The nodes and the compact UTF-8 bytes of JSON, before serializing it; reject cycles and unsafe scalars."""
    nodes = size = 0
    active: set[int] = set()

    def add(amount: int) -> None:
        nonlocal size
        size += amount
        if size > byte_limit:
            raise _Failure("RESOURCE_LIMIT")

    def string(text: str) -> None:
        add(2)
        for offset in range(0, len(text), 4096):
            chunk = text[offset : offset + 4096]
            try:
                encoded_size = len(json.dumps(chunk, ensure_ascii=False).encode("utf-8")) - 2
            except UnicodeEncodeError:
                # Preserve the first invalid/over-budget character's diagnostic.
                for char in chunk:
                    code = ord(char)
                    if 0xD800 <= code <= 0xDFFF:
                        raise _Failure("INVALID_INSTANCE") from None
                    add(len(json.dumps(char, ensure_ascii=False).encode("utf-8")) - 2)
            else:
                add(encoded_size)

    def walk(item: object, depth: int) -> None:
        nonlocal nodes
        nodes += 1
        container = type(item) in {dict, list}
        if nodes > node_limit or depth + int(container) > depth_limit:
            raise _Failure("RESOURCE_LIMIT")
        if container:
            if id(item) in active:
                raise _Failure("INVALID_INSTANCE")
            active.add(id(item))
            add(2)
            if isinstance(item, dict):
                for index, (key, child) in enumerate(item.items()):
                    if type(key) is not str:
                        raise _Failure("INVALID_INSTANCE")
                    string(key)
                    add(1 + int(index > 0))
                    walk(child, depth + 1)
            elif isinstance(item, list):
                for index, child in enumerate(item):
                    add(int(index > 0))
                    walk(child, depth + 1)
            active.remove(id(item))
        elif type(item) is str:
            string(item)
        elif item is None or type(item) is bool:
            add(len(json.dumps(item)))
        elif (
            type(item) is int
            and -MAX_SAFE_INTEGER <= item <= MAX_SAFE_INTEGER
            or type(item) is float
            and math.isfinite(item)
        ):
            add(len(str(item)))
        else:
            raise _Failure("INVALID_INSTANCE")

    walk(value, 0)
    return nodes, size


def _pattern(
    pattern: str,
    limits: SchemaLimits,
    place: Place,
    *,
    charge: Callable[[int], None] | None = None,
    trusted: bool = False,
) -> regex.Pattern[str]:
    """The compiled pattern. ``charge`` takes what it may expand to; compiling it is work of the total around it."""
    if len(pattern) > limits.max_pattern_length:
        raise _Failure("RESOURCE_LIMIT", pointer_text(place))
    shared = _shared.get()
    key = pattern, limits.max_pattern_length, limits.max_validation_work
    if shared is not None and key in shared.patterns:
        shared.patterns.move_to_end(key)
        known = shared.patterns[key]
        if known.depth > _PATTERN_DEPTH and _counted(trusted):
            raise _Failure("RESOURCE_LIMIT", pointer_text(place))
        if charge is not None:
            charge(known.cost)
        return known.compiled
    # Escapes are scanned separately so escaped punctuation cannot enable engine extensions.
    index = 0
    in_class = False
    expansion_cost = max(1, len(pattern))
    depth = deepest = 0
    while index < len(pattern):
        char = pattern[index]
        if char == "\\":
            index += 1
            if index == len(pattern):
                raise _Failure("INVALID_SCHEMA", pointer_text(place))
            escaped = pattern[index]
            if escaped.isalnum() and escaped not in "dDsSwWbBnrtfv":
                raise _Failure("UNSUPPORTED_PATTERN", pointer_text(place))
        elif char == "[" and not in_class:
            # A "]" right after the bracket of a class, or after its "^", is one of its characters.
            in_class = True
            index += pattern.startswith("^", index + 1)
            index += pattern.startswith("]", index + 1)
        elif char == "[":
            posix = _POSIX_CLASS.match(pattern, index)
            if posix is not None:
                index = posix.end() - 1
        elif char == "]":
            in_class = False
        elif in_class:
            pass
        elif char == "{":
            quantifier = re.match(r"\{([0-9]+)(?:,([0-9]*))?\}", pattern[index:])
            if quantifier is None:
                raise _Failure("UNSUPPORTED_PATTERN", pointer_text(place))
            if any(int(count) > limits.max_validation_work for count in quantifier.groups() if count):
                raise _Failure("RESOURCE_LIMIT", pointer_text(place))
            expansion_cost *= max(1, *(int(count) for count in quantifier.groups() if count))
            if expansion_cost > limits.max_validation_work:
                raise _Failure("RESOURCE_LIMIT", pointer_text(place))
            index += len(quantifier.group()) - 1
        elif (
            char == "}"
            or pattern.startswith("(*", index)
            or (
                pattern.startswith("(?", index)
                and not pattern.startswith("(?:", index)
                or char == "+"
                and index
                and pattern[index - 1] in "*+?}"
            )
        ):
            raise _Failure("UNSUPPORTED_PATTERN", pointer_text(place))
        elif char == "(":
            depth += 1
            deepest = max(deepest, depth)
        elif char == ")":
            depth -= 1
        index += 1
    # The engine may have compiled it before, deeper in the stack or not, so it is refused before the engine sees it.
    if deepest > _PATTERN_DEPTH and _counted(trusted):
        raise _Failure("RESOURCE_LIMIT", pointer_text(place))
    if charge is not None:
        charge(expansion_cost)
    work = _COMPILE_WORK + _PATTERN_WORK * len(pattern)
    spend(work=work, counted=not trusted)
    try:
        compiled = regex.compile(pattern, regex.ASCII | regex.VERSION0)
    except regex.error:
        raise _Failure("INVALID_SCHEMA", pointer_text(place)) from None
    except RecursionError:
        # What is stored or published has no such limit: a pattern too deep for the stack of this call is refused.
        raise _Failure("RESOURCE_LIMIT", pointer_text(place)) from None
    if shared is not None:
        shared.keep(key, _Pattern(compiled, expansion_cost, work, deepest))
    return compiled


def _search_size(pattern: str, value: str) -> int:
    """The length of a pattern times the length of the string it searches, as the size limit counts them."""
    length, in_class = len(pattern), False
    for token in _CLASS_TOKEN.finditer(pattern):
        escaped, opened = token["escaped"], token["opened"]
        if token["named"] is not None:
            length += _CLASS_SHORTHAND if in_class else 0
        elif opened is not None:
            # A class begins with its first bracket, also before a "]"; inside one, another "[" is a character.
            in_class = not in_class or not opened.endswith("]")
        elif escaped is None:
            in_class = False
        elif in_class and escaped in "dDsSwW":
            length += _CLASS_SHORTHAND - len(token[0])
    return length * len(value)


# A node by the object that holds it and its key there, or by the name of the document it is the root of.
type _Identity = tuple[int, str | int] | tuple[None, str]


def _children(schema: dict[str, Any], place: Place) -> Iterator[tuple[object, _Identity, Place]]:
    """The schemas directly under a schema, each with its identity and its place."""
    for keyword, value in schema.items():
        if keyword in SCHEMA_MAPS and isinstance(value, dict):
            within = place, keyword
            for name, child in value.items():
                yield child, (id(value), name), (within, name)
        elif keyword in SCHEMA_ARRAYS and isinstance(value, list):
            within = place, keyword
            for index, child in enumerate(value):
                yield child, (id(value), index), (within, str(index))
        elif keyword in SCHEMA_SINGLE:
            yield value, (id(schema), keyword), (place, keyword)


def _local_name(name: str) -> bool:
    return _LOCAL_NAME.fullmatch(name) is not None


def _resolve(ref: object, document: str, documents: Mapping[str, JsonObject]) -> tuple[str, str, object]:
    """The document, the place and the schema that a reference leads to."""
    name, fragment, target, _ = _located(ref, document, documents)
    return name, fragment, target


def _located(ref: object, document: str, documents: Mapping[str, JsonObject]) -> tuple[str, str, object, _Identity]:
    if not isinstance(ref, str) or ref.count("#") > 1:
        raise _Failure("INVALID_REF")
    name, _, fragment = ref.partition("#")
    if name and not _local_name(name):
        raise _Failure("INVALID_REF")
    target_document = name or document
    if target_document not in documents or (fragment and not fragment.startswith("/")):
        raise _Failure("INVALID_REF")
    target: object = documents[target_document]
    identity: _Identity = None, target_document
    for part in fragment.split("/")[1:] if fragment else []:
        if re.search(r"~(?![01])", part) or "%" in part:
            raise _Failure("INVALID_REF")
        key = part.replace("~1", "/").replace("~0", "~")
        if isinstance(target, dict) and key in target:
            identity, target = (id(target), key), target[key]
        elif isinstance(target, list) and re.fullmatch(r"0|[1-9][0-9]*", key) and int(key) < len(target):
            identity, target = (id(target), int(key)), target[int(key)]
        else:
            raise _Failure("INVALID_REF")
    if type(target) not in {dict, bool}:
        raise _Failure("INVALID_REF")
    return target_document, fragment, target, identity


def _no_remote(uri: str) -> Resource[Any]:
    # referencing's generated attrs constructor is not visible to current mypy.
    raise NoSuchResource(ref=uri)  # type: ignore[call-arg]


def _ordered(value: JsonValue) -> JsonValue:
    if isinstance(value, dict):
        return {key: _ordered(value[key]) for key in sorted(value)}
    if isinstance(value, list):
        return [_ordered(child) for child in value]
    return value


# The objects that hold the nodes live as long as these.
type _Nodes = dict[_Identity, dict[str, Any] | bool]
type _Counts = dict[_Identity, int]


def _check_document(root: JsonObject, *, trusted: bool) -> None:
    """Check a document against the metaschema; one call checks each distinct document once."""
    shared = _shared.get()
    key = b""
    if shared is not None:
        key = hashlib.sha256(json.dumps(root).encode()).digest()
        if key in shared.checked:
            known = shared.checked[key]
            if known is not None:
                raise _Failure("INVALID_SCHEMA", known)
            return
    error_path: str | None = None
    if _check_total.get() is not None:
        spend(nodes=_weight(root), counted=not trusted)
    try:
        Draft202012Validator.check_schema(root)
    except SchemaError as error:
        error_path = ""
        for segment in error.absolute_path:
            error_path = pointer_child(error_path, str(segment))
    if shared is not None:
        shared.checked[key] = error_path
    if error_path is not None:
        raise _Failure("INVALID_SCHEMA", error_path)


def _walk_document(
    name: str,
    root: JsonObject,
    documents: Mapping[str, JsonObject],
    nodes: _Nodes,
    limits: SchemaLimits,
    charge: Callable[[int], None],
    *,
    trusted: bool,
) -> None:
    stack: list[tuple[object, _Identity, Place]] = [(root, (None, name), "")]
    while stack:
        node, identity, place = stack.pop()
        if type(node) is bool:
            nodes[identity] = node
            continue
        if not isinstance(node, dict):
            raise _Failure("INVALID_SCHEMA", pointer_text(place))
        nodes[identity] = node
        for keyword, value in node.items():
            at = place, keyword
            if keyword not in SUPPORTED_KEYWORDS and not (trusted and keyword == "discriminator"):
                raise _Failure("UNSUPPORTED_KEYWORD", pointer_text(at))
            if keyword == "$schema" and value != DIALECT:
                raise _Failure("UNSUPPORTED_DIALECT", pointer_text(at))
            if keyword == "$id" and (
                place or not isinstance(value, str) or not _local_name(value) or (name and value != name)
            ):
                raise _Failure("INVALID_REF", pointer_text(at))
            if keyword == "format" and (not isinstance(value, str) or value not in SUPPORTED_FORMATS):
                raise _Failure("UNSUPPORTED_FORMAT", pointer_text(at))
            if keyword == "$ref":
                try:
                    _resolve(value, name, documents)
                except _Failure:
                    raise _Failure("INVALID_REF", pointer_text(at)) from None
            if keyword == "x-secret" and type(value) is not bool:
                raise _Failure("INVALID_SCHEMA", pointer_text(at))
            if keyword == "pattern" and isinstance(value, str):
                _pattern(value, limits, at, charge=charge, trusted=trusted)
            if keyword == "patternProperties" and isinstance(value, dict):
                for pattern in value:
                    _pattern(pattern, limits, at, charge=charge, trusted=trusted)
        stack.extend(reversed(list(_children(node, place))))
    _check_document(root, trusted=trusted)


class _TooDeep(Exception):
    """A part that was expanded before doesn't fit under the depth of a reference to it."""


class _Expansion:
    """The schema nodes that documents reach by their children and references, and how deep they go.

    It continues the one it is given, without changing it.
    """

    def __init__(
        self,
        documents: Mapping[str, JsonObject],
        nodes: _Nodes,
        limits: SchemaLimits,
        *,
        trusted: bool,
        after: _Expansion | None = None,
    ) -> None:
        self.documents, self.nodes, self.limits, self.trusted = documents, nodes, limits, trusted
        self.after = after
        self.active: set[_Identity] = set()
        self.weights: _Counts = {}
        self.heights: _Counts = {}
        self.total: int = 0 if after is None else after.total

    def height(self, identity: _Identity) -> int:
        if identity in self.heights or self.after is None:
            return self.heights.get(identity, 0)
        return self.after.heights.get(identity, 0)

    def known(self, identity: _Identity) -> bool:
        return identity in self.nodes or (self.after is not None and identity in self.after.nodes)

    def add(self, names: Iterable[str]) -> None:
        for name in names:
            self.total += self.visit(name, "", (None, name), self.documents[name], 0)
            if self.total > self.limits.max_expansion_nodes:
                raise _Failure("RESOURCE_LIMIT")

    def visit(self, name: str, place: Place, identity: _Identity, node: object, depth: int) -> int:
        if identity in self.active:
            if self.trusted:
                return 0
            raise _Failure("RECURSIVE_REF", pointer_text(place))
        if depth > self.limits.max_ref_depth:
            raise _Failure("RESOURCE_LIMIT", pointer_text(place))
        if identity in self.weights:
            if depth + self.heights[identity] > self.limits.max_ref_depth:
                raise _Failure("RESOURCE_LIMIT", pointer_text(place))
            return self.weights[identity]
        if self.after is not None and identity in self.after.weights:
            if depth + self.after.heights[identity] > self.limits.max_ref_depth:
                raise _TooDeep
            return self.after.weights[identity]
        self.active.add(identity)
        count = 1
        height = 0
        if isinstance(node, dict):
            for child, child_identity, child_place in _children(node, place):
                count += self.visit(name, child_place, child_identity, child, depth + 1)
                height = max(height, 1 + self.height(child_identity))
                if count > self.limits.max_expansion_nodes:
                    raise _Failure("RESOURCE_LIMIT", pointer_text(place))
            if "$ref" in node:
                try:
                    target_name, target_place, target, target_identity = _located(node["$ref"], name, self.documents)
                except _Failure:
                    raise _Failure("INVALID_REF", pointer_text((place, "$ref"))) from None
                if not self.known(target_identity):
                    raise _Failure("INVALID_REF", pointer_text((place, "$ref")))
                count += self.visit(target_name, target_place, target_identity, target, depth + 1)
                height = max(height, 1 + self.height(target_identity))
        self.active.remove(identity)
        if count > self.limits.max_expansion_nodes:
            raise _Failure("RESOURCE_LIMIT", pointer_text(place))
        self.weights[identity] = count
        self.heights[identity] = height
        return count


def _again(failure: _Failure) -> _Failure:
    return type(failure)(failure.code, failure.path, message=failure.message)


class _Answer(NamedTuple):
    """What a search found, and the time that it was charged."""

    found: bool
    cpu: float
    elapsed: float


@dataclass
class LiteralWalk:
    """What the walk of a bundle's literals spent, for every check that has the bundle beside its own schema."""

    work: int
    # What compiling each of its patterns cost: a check that compiled one already doesn't pay for it again.
    patterns: dict[str, int]
    # The same for its searches.
    answers: dict[tuple[str, str], _Answer]
    failure: _Failure | None

    def __post_init__(self) -> None:
        self.cpu = sum(answer.cpu for answer in self.answers.values())
        self.elapsed = sum(answer.elapsed for answer in self.answers.values())


class Documents(dict[str, JsonObject]):
    """The documents beside the schemas that a call checks: others may join them, and none is replaced or removed.

    So this object and its length say which documents it holds, however many they are.
    """

    def __setitem__(self, name: str, document: JsonObject) -> None:
        if name in self:
            raise ValueError("A document beside the schemas of a call is not replaced")
        super().__setitem__(name, document)

    def _kept(self, *_: object, **__: object) -> NoReturn:
        raise TypeError("The documents beside the schemas of a call are not removed or replaced")

    __delitem__ = __ior__ = clear = pop = popitem = setdefault = update = _kept


@dataclass
class Prepared:
    """A schema beside its bundle, as every check of the call evaluates it."""

    bundle: _Bundle
    # The object it was prepared from, or the last one that had the same content.
    source: JsonObject
    key: bytes
    weight: int
    schema: JsonObject = field(default_factory=dict)
    failure: _Failure | None = None
    # What its own literals and those of the bundle cost together, or how they failed.
    literals: int | _Failure | None = None
    # Where its references lead.
    targets: dict[tuple[str, str], tuple[str, JsonValue]] = field(default_factory=dict)
    _registry: Registry[Any] | None = None

    def registry(self) -> Registry[Any]:
        if self._registry is None:
            resource = Resource.from_contents(self.schema, default_specification=DRAFT202012)
            resources = [("", resource)]
            if isinstance(self.schema.get("$id"), str):
                resources.append((cast(str, self.schema["$id"]), resource))
            self._registry = self.bundle.registered().with_resources(resources)
        return self._registry


class _Bundle:
    """The documents beside a schema, each part prepared the first time that a schema gets that far.

    A call also keeps the schemas it prepared beside them, as far as ``KEPT`` allows.
    """

    KEPT = 16 * 1024 * 1024

    def __init__(self, documents: dict[str, JsonObject], limits: SchemaLimits, *, trusted: bool) -> None:
        # While this is kept, no other object has the identity of one of these.
        self.source, self.documents = documents, dict(documents)
        self.limits, self.trusted = limits, trusted
        self.named = "" not in documents and all(_local_name(name) for name in documents)
        self.size = 0, 0
        self.unfit: _Failure | None = None
        self.measured = False
        self._ordered: dict[str, JsonObject] | None = None
        self.nodes: _Nodes = {}
        self.pattern_work = 0
        self.walked = False
        self.failure: _Failure | None = None
        self.expansion: _Expansion | None = None
        self.expanded = False
        self.registry: Registry[Any] | None = None
        self.literals: LiteralWalk | None = None
        self.targets: dict[tuple[str, str], tuple[str, JsonValue]] = {}
        # Prepared schemas by their content, in the order of their last use, and by the identity of their source.
        self.prepared: OrderedDict[bytes, Prepared] = OrderedDict()
        self.identities: dict[int, Prepared] = {}
        self.weight = 0

    def known(self, schema: JsonObject) -> Prepared | None:
        """A schema that this call prepared from the same object."""
        found = self.identities.get(id(schema))
        if found is not None:
            self.prepared.move_to_end(found.key)
        return found

    def same(self, schema: JsonObject, key: bytes) -> Prepared | None:
        """A schema that this call prepared from another object with the same content."""
        found = self.prepared.get(key)
        if found is not None:
            # Only the last object is kept alive: there may be one for each step of a definition.
            del self.identities[id(found.source)]
            found.source = schema
            self.identities[id(schema)] = found
            self.prepared.move_to_end(key)
        return found

    def keep(self, prepared: Prepared) -> None:
        self.prepared[prepared.key] = self.identities[id(prepared.source)] = prepared
        self.weight += prepared.weight
        while self.weight > self.KEPT and len(self.prepared) > 1:
            _, oldest = self.prepared.popitem(last=False)
            del self.identities[id(oldest.source)]
            self.weight -= oldest.weight

    def prepare(self, schema: JsonObject) -> Prepared:
        if isinstance(schema.get("$id"), str) and schema["$id"] in self.documents:
            raise _Failure("INVALID_REF", "/$id")
        nodes, size = self.measure(schema)
        spend(work=_READ_NODE_WORK * nodes + size // _WORK_BYTES, counted=not self.trusted)
        shared, key = _shared.get() is not None, b""
        if shared:
            key = hashlib.sha256(json.dumps(schema).encode()).digest()
            same = self.same(schema, key)
            if same is not None:
                return same
        spend(work=_NEW_SCHEMA_WORK + (_NODE_WORK - _READ_NODE_WORK) * nodes, counted=not self.trusted)
        prepared = Prepared(self, schema, key, size + 64 * nodes)
        try:
            prepared.schema = self._prepared(schema)
        except TotalLimit:
            raise
        except _Failure as failure:
            prepared.failure = _again(failure)
        if shared:
            self.keep(prepared)
        return prepared

    def _prepared(self, schema: JsonObject) -> JsonObject:
        ordered = cast(JsonObject, _ordered(schema))
        documents = ChainMap({"": ordered}, self.ordered())
        own: _Nodes = {}
        work = 0

        def charge(amount: int) -> None:
            nonlocal work
            work += amount
            if work > self.limits.max_validation_work:
                raise _Failure("RESOURCE_LIMIT")

        _walk_document("", ordered, documents, own, self.limits, charge, trusted=self.trusted)
        self.walk(work)
        self.expand(documents, own)
        _without_dialect(own)
        return ordered

    def measure(self, schema: JsonObject) -> tuple[int, int]:
        """The nodes and bytes of a schema. It and the whole bundle consume one structural budget."""
        limits = self.limits

        def measured(value: JsonValue) -> tuple[int, int]:
            return _measure(
                value,
                byte_limit=limits.max_schema_bytes,
                node_limit=limits.max_schema_nodes,
                depth_limit=limits.max_schema_depth,
            )

        try:
            nodes, size = measured({"": schema})
            own = nodes - 1, size
            if not self.documents:
                return own
            if not self.measured:
                try:
                    self.size = measured(cast(JsonObject, self.documents))
                except _Failure as failure:
                    self.unfit = failure
                self.measured = True
            if self.unfit is not None:
                # Both together don't fit either. A limit that the bundle reaches alone is reached with the schema too;
                # otherwise, which rule they break first depends on the schema.
                if self.unfit.code != "RESOURCE_LIMIT":
                    measured({"": schema, **self.documents})
                raise _Failure("RESOURCE_LIMIT")
            # One object holds both, with a comma between them.
            nodes, size = nodes + self.size[0] - 1, size + self.size[1] - 1
            if nodes > limits.max_schema_nodes or size > limits.max_schema_bytes:
                raise _Failure("RESOURCE_LIMIT")
            return own
        except _Failure as failure:
            if failure.code == "INVALID_INSTANCE":
                raise _Failure("INVALID_SCHEMA") from None
            raise

    def ordered(self) -> dict[str, JsonObject]:
        if self._ordered is None:
            self._ordered = {name: cast(JsonObject, _ordered(root)) for name, root in sorted(self.documents.items())}
        return self._ordered

    def walk(self, work: int) -> None:
        """Walk and check the documents after a schema whose patterns cost ``work``."""
        if not self.walked:
            nodes: _Nodes = {}
            spent = 0

            def charge(amount: int) -> None:
                nonlocal spent
                spent += amount
                if spent > self.limits.max_validation_work:
                    raise _Failure("RESOURCE_LIMIT")

            try:
                for name, root in self.ordered().items():
                    _walk_document(name, root, self.ordered(), nodes, self.limits, charge, trusted=self.trusted)
            except TotalLimit:
                raise
            except _Failure as failure:
                self.failure = failure
            self.nodes, self.pattern_work, self.walked = nodes, spent, True
        if work + self.pattern_work > self.limits.max_validation_work:
            raise _Failure("RESOURCE_LIMIT")
        if self.failure is not None:
            raise _again(self.failure)

    def expand(self, documents: Mapping[str, JsonObject], own: _Nodes) -> None:
        """Expand a schema and the bundle, whose own expansion is kept."""
        if not self.expanded:
            self.expanded = True
            expansion = _Expansion(self.ordered(), self.nodes, self.limits, trusted=self.trusted)
            try:
                expansion.add(self.ordered())
                self.expansion = expansion
            except _Failure:
                pass
        if self.expansion is not None:
            try:
                _Expansion(documents, own, self.limits, trusted=self.trusted, after=self.expansion).add([""])
                return
            except _TooDeep:
                pass
        # It is refused, and only expanding both together names the place.
        spend(work=_NODE_WORK * len(self.nodes), counted=not self.trusted)
        nodes = {**own, **self.nodes}
        _Expansion(documents, nodes, self.limits, trusted=self.trusted).add(("", *self.ordered()))
        raise _Failure("RESOURCE_LIMIT")

    def registered(self) -> Registry[Any]:
        if self.registry is None:
            _without_dialect(self.nodes)
            self.registry = Registry(retrieve=_no_remote).with_resources(  # type: ignore[call-arg]
                [
                    (name, Resource.from_contents(root, default_specification=DRAFT202012))
                    for name, root in self.ordered().items()
                ]
            )
        return self.registry


def _without_dialect(nodes: _Nodes) -> None:
    # Explicit dialect annotations make jsonschema.evolve choose the stock validator.
    # Strip validated annotations only from our owned schema nodes before evaluation.
    for node in nodes.values():
        if isinstance(node, dict):
            node.pop("$schema", None)


class _Pattern(NamedTuple):
    """A compiled pattern, what it may expand to, the work of compiling it, and how deep its groups nest."""

    compiled: regex.Pattern[str]
    cost: int
    work: int
    depth: int


class _Shared:
    """What one admission or compile already prepared; nothing of it outlives the call."""

    # A compile has the bundle of its admission and its own, which the platform's schemas may join, and none of the
    # platform's contracts has one.
    BUNDLES = 8
    # The work of compiling the patterns that a call keeps. A compiled pattern holds about 16 to 20 bytes for each unit
    # of it, so they hold about 20 MB at most.
    PATTERNS = 1_000_000

    def __init__(self) -> None:
        self.patterns: OrderedDict[tuple[str, int, int], _Pattern] = OrderedDict()
        self.pattern_work = 0
        # The path at which each document, by its content, breaks the metaschema, or None.
        self.checked: dict[bytes, str | None] = {}
        self.bundles: OrderedDict[object, _Bundle] = OrderedDict()

    def keep(self, key: tuple[str, int, int], pattern: _Pattern) -> None:
        """Keep a compiled pattern, and let the oldest ones go while those kept cost more than ``PATTERNS``."""
        self.patterns[key] = pattern
        self.pattern_work += pattern.work
        while self.pattern_work > self.PATTERNS:
            _, oldest = self.patterns.popitem(last=False)
            self.pattern_work -= oldest.work

    def bundle(self, documents: dict[str, JsonObject], limits: SchemaLimits, *, trusted: bool) -> _Bundle:
        # A kept bundle holds its documents, so no other object can have the identity of one of them.
        which: object
        if isinstance(documents, Documents):
            which = id(documents), len(documents)
        else:
            which = tuple((name, id(document)) for name, document in documents.items())
        key = trusted, limits, which
        found = self.bundles.get(key)
        if found is None:
            found = self.bundles[key] = _Bundle(documents, limits, trusted=trusted)
            if len(self.bundles) > self.BUNDLES:
                self.bundles.popitem(last=False)
        self.bundles.move_to_end(key)
        return found


_shared: ContextVar[_Shared | None] = ContextVar("weave_shared_checks", default=None)


@contextmanager
def shared_checks() -> Iterator[None]:
    """Prepare each schema and bundle once, and check each document once, for every check made inside.

    None of them may change meanwhile; a bundle may get other documents. Inside another one, it is the outer one.
    """
    if _shared.get() is not None:
        yield
        return
    token = _shared.set(_Shared())
    try:
        yield
    finally:
        _shared.reset(token)


def prepared(
    schema: JsonObject, bundle: dict[str, JsonObject], limits: SchemaLimits, *, trusted: bool = False
) -> Prepared:
    """The schema as it is evaluated, beside its bundle."""
    spend(work=_SCHEMA_WORK, counted=not trusted)
    shared = _shared.get()
    beside = (
        _Bundle(bundle, limits, trusted=trusted) if shared is None else shared.bundle(bundle, limits, trusted=trusted)
    )
    if not beside.named:
        raise _Failure("INVALID_REF")
    found = beside.known(schema) or beside.prepare(schema)
    if found.failure is not None:
        raise _again(found.failure)
    return found


def _prepare(
    schema: JsonObject, bundle: dict[str, JsonObject], limits: SchemaLimits, *, trusted: bool = False
) -> tuple[JsonObject, Registry[Any]]:
    found = prepared(schema, bundle, limits, trusted=trusted)
    return found.schema, found.registry()


class TotalLimit(ValueLimit):
    """The limits that all the schemas and bindings of one definition share."""


def _cpu() -> float:
    return time.thread_time()


class _CheckTotal:
    """What the checks of one call count together: their work, the same on every machine, and their CPU time.

    Work that isn't ``counted`` only takes time: all of it when what is checked was saved before, and otherwise that of
    the platform's own contracts.
    """

    def __init__(self, limits: SchemaLimits, *, counted: bool) -> None:
        self.limits, self.counted = limits, counted
        self.nodes = self.work = 0
        # The time of the checks that ended, when the running one started, and the work since the clock was read.
        self.spent, self.unread = 0.0, 0
        self.started: float | None = None
        # Whether a check reached a limit, whatever it made of that.
        self.exceeded = False

    def charge(self, *, nodes: int = 0, work: int = 0, counted: bool = True) -> None:
        if counted and self.counted:
            self.nodes += nodes
            self.work += work
            if self.nodes > self.limits.max_compile_schema_nodes or self.work > self.limits.max_compile_schema_work:
                raise self._reached()
        self.unread += work + _CHECKED_NODE_WORK * nodes
        if self.unread >= _CLOCK_WORK:
            # Once the time is over, nothing more is done.
            if self.seconds() > self.limits.max_compile_cpu_seconds:
                raise self._reached()
            self.unread = 0

    def seconds(self) -> float:
        return self.spent if self.started is None else self.spent + _cpu() - self.started

    def _reached(self) -> TotalLimit:
        self.exceeded = True
        return TotalLimit("RESOURCE_LIMIT", message=_CHECKS_SPENT)


_check_total: ContextVar[_CheckTotal | None] = ContextVar("weave_check_total", default=None)


@contextmanager
def check_total(limits: SchemaLimits, *, counted: bool = True) -> Iterator[None]:
    """One total of nodes, work and CPU time for every check made inside; inside another one, it is the outer one.

    Without ``counted`` it only has the CPU time, for what was saved before.
    """
    if _check_total.get() is not None:
        yield
        return
    token = _check_total.set(_CheckTotal(limits, counted=counted))
    try:
        yield
    finally:
        _check_total.reset(token)


@contextmanager
def timed() -> Iterator[None]:
    """A check whose CPU time is part of the total around it, with that of the checks inside it."""
    total = _check_total.get()
    if total is None or total.started is not None:
        yield
        return
    total.started = _cpu()
    try:
        yield
    finally:
        total.spent, total.started = total.seconds(), None


def spend(*, nodes: int = 0, work: int = 0, counted: bool = True) -> None:
    """Charge the total around a check, if there is one."""
    total = _check_total.get()
    if total is not None:
        total.charge(nodes=nodes, work=work, counted=counted)


def _counted(trusted: bool) -> bool:
    """Whether the work of a check counts: in a compile or a draft that is saved, outside the platform's contracts."""
    total = _check_total.get()
    return total is not None and total.counted and not trusted


class OutOfTime(ValueLimit):
    """The pattern time that was left, which another try may have more of."""


class _PatternTime:
    """What pattern searches spent and waited together: those of one validation, or of every check under one total."""

    def __init__(self, seconds: float, limits: SchemaLimits) -> None:
        self.seconds = seconds
        self.longest_wait = limits.max_regex_seconds * _WAIT_PER_CPU_SECOND
        self.spent = self.cpu = self.elapsed = self.waited = 0.0
        # Whether a check was refused for it, whatever it made of that.
        self.exceeded = False

    def left(self) -> float:
        return self.seconds - self.spent if self.waited < self.longest_wait else 0.0

    def charge(self, cpu: float, elapsed: float) -> None:
        self.cpu += cpu
        self.elapsed += elapsed
        # A stepped clock shows nothing of most small searches and a whole step of a few, so only the sums tell what
        # all of them spent. Two steps are left out, because the sum can be off by about that much.
        self.spent = min(self.cpu - 2 * _CPU_STEP, self.elapsed)


_total_time: ContextVar[_PatternTime | None] = ContextVar("weave_pattern_total", default=None)


@contextmanager
def pattern_total(limits: SchemaLimits) -> Iterator[None]:
    """One total of pattern time for every check made inside, such as those of one compile.

    A total inside another one is the outer one, so a compile keeps one total whatever its checks call.
    """
    if _total_time.get() is not None:
        yield
        return
    token = _total_time.set(_PatternTime(limits.max_compile_regex_seconds, limits))
    try:
        yield
    finally:
        _total_time.reset(token)


def total_issue() -> Diagnostic | None:
    """The issue of a total that a check inside it reached, also when that check answered without one."""
    checks, searches = _check_total.get(), _total_time.get()
    if checks is not None and checks.exceeded:
        return _issue("RESOURCE_LIMIT", message=_CHECKS_SPENT)
    if searches is not None and searches.exceeded:
        return _issue("RESOURCE_LIMIT", message=_TOTAL_SPENT)
    return None


class _Budget:
    """The work and the pattern time of one validation; its pattern time is also charged to the total around it."""

    def __init__(
        self,
        limits: SchemaLimits,
        *,
        remember: bool = False,
        trusted: bool = False,
        searched: Mapping[tuple[str, str], _Answer] = MappingProxyType({}),
    ) -> None:
        self.limits = limits
        self.work = 0
        self.patterns: dict[str, regex.Pattern[str]] = {}
        self.costs: dict[str, int] = {}
        self.time = _PatternTime(limits.max_regex_seconds, limits)
        self.total = _total_time.get()
        self.checks, self.trusted = _check_total.get(), trusted
        # What earlier searches answered, so that the next check of the same value does not search again.
        self.answers: dict[tuple[str, str], _Answer] = {}
        self.remember = remember
        # Searches that another check made: they aren't made, and paid for, again.
        self.searched = searched

    def next_check(self) -> _Budget:
        """The budget of another check of the same value: work of its own, the same pattern time and known answers."""
        budget = _Budget(self.limits)
        budget.time, budget.answers = self.time, self.answers
        return budget

    def charge(self, work: int = 1) -> None:
        self.count(work)
        if self.checks is not None:
            self.checks.charge(work=work, counted=not self.trusted)

    def count(self, work: int) -> None:
        """Count work that is part of this check and that a total has already, or that isn't done again."""
        self.work += work
        if self.work > self.limits.max_validation_work:
            raise ValueLimit("RESOURCE_LIMIT")

    def walked(self, failure: _Failure | None) -> LiteralWalk:
        """What this budget spent, for the checks that ``follow`` it."""
        return LiteralWalk(self.work, dict(self.costs), dict(self.answers), failure)

    def follow(self, walk: LiteralWalk) -> None:
        """Count a walk that was made before: its work and time are part of this check too, as far as they are new."""
        self.count(walk.work - sum(walk.patterns.get(pattern, 0) for pattern in self.patterns))
        known = [walk.answers[search] for search in self.answers if search in walk.answers]
        if len(known) < len(walk.answers):
            self.time.charge(
                walk.cpu - sum(answer.cpu for answer in known), walk.elapsed - sum(answer.elapsed for answer in known)
            )
            # A search is refused by what is left before it, so the last one may take a step more.
            if self.time.left() <= -_CPU_STEP:
                raise self._out_of_time()
        if walk.failure is not None:
            raise _again(walk.failure)

    def search(self, pattern: str, value: str) -> bool:
        self.charge()
        known = self.answers.get((pattern, value))
        if known is not None:
            return known.found
        # A search over the size limit isn't started. A pattern counts at most six times its
        # length, which settles all but the largest searches without reading the pattern.
        size, largest = len(pattern) * len(value), self.limits.max_pattern_search
        if size * _CLASS_SHORTHAND // 2 > largest and _search_size(pattern, value) > largest:
            raise ValueLimit("RESOURCE_LIMIT")
        compiled = self.patterns.get(pattern)
        if compiled is None:
            before = self.work
            compiled = _pattern(pattern, self.limits, "", charge=self.charge, trusted=self.trusted)
            self.patterns[pattern], self.costs[pattern] = compiled, self.work - before
        answer = self.searched.get((pattern, value))
        if answer is None and self.trusted and size <= _HELD_SEARCH and pattern in _contract_patterns():
            answer = self._own(compiled, size, value)
        elif answer is None:
            answer = self._run(compiled, size, value)
        if self.remember:
            self.answers[pattern, value] = answer
        return answer.found

    def _run(self, compiled: regex.Pattern[str], size: int, value: str) -> _Answer:
        times = [self.time] if self.total is None else [self.time, self.total]
        allowed = min(self.limits.regex_timeout_seconds, *(each.left() for each in times))
        # The engine takes a negative timeout as none.
        if allowed <= 0:
            raise self._out_of_time()
        # Only the total counts it: what the search itself does is part of the work of this check already.
        if self.checks is not None:
            self.checks.charge(work=_SEARCH_WORK, counted=not self.trusted)
        # The engine's timeout only interrupts a search. It counts elapsed time on Windows, and elsewhere the CPU time
        # of every thread in the process, so on a busy machine it also stops searches that spent almost nothing. The
        # answer depends on the CPU time of this thread alone, and a try that was stopped early is never charged.
        # The engine would also let other threads run every few hundred steps of a search, and wait for all of them each
        # time, so a small search keeps the interpreter instead. A larger one lets them run, because the engine can go
        # through a long string without letting them.
        concurrent = None if size > _HELD_SEARCH else False
        for attempt in range(_SEARCH_TRIES):
            started, cpu_started = time.perf_counter(), time.thread_time()
            try:
                found: bool | None = (
                    compiled.search(value, timeout=allowed * 2**attempt, concurrent=concurrent) is not None
                )
            except TimeoutError:
                found = None
            cpu, elapsed = time.thread_time() - cpu_started, time.perf_counter() - started
            # One thread never spends more CPU time than passes, whatever a stepped clock says.
            refused = min(cpu, elapsed) - _CPU_STEP >= allowed
            for each in times:
                if refused or found is not None:
                    each.charge(cpu, elapsed)
                else:
                    each.waited += elapsed
            if found is not None and not refused:
                return _Answer(found, cpu, elapsed)
            if refused or any(each.waited >= each.longest_wait for each in times):
                break
        raise self._out_of_time()

    def _own(self, compiled: regex.Pattern[str], size: int, value: str) -> _Answer:
        """A search with a pattern of Weave's own contracts, which a test reviews: its size is its work.

        The engine's timeout counts the CPU time of every thread, so a search stopped before its own thread spent the
        time is tried again.
        """
        self.charge(_SEARCH_WORK + size // _OWN_SEARCH_SIZE)
        for _ in range(_SEARCH_TRIES):
            started, cpu_started = time.perf_counter(), time.thread_time()
            try:
                found = compiled.search(value, timeout=_OWN_SEARCH_SECONDS, concurrent=False) is not None
            except TimeoutError:
                if time.thread_time() - cpu_started >= _OWN_SEARCH_SECONDS:
                    break
                continue
            return _Answer(found, time.thread_time() - cpu_started, time.perf_counter() - started)
        _LOG.error("A search of Weave's own contracts ran out of time")
        raise ValueLimit("RESOURCE_LIMIT")

    def _out_of_time(self) -> OutOfTime:
        spent = False
        if self.total is not None and self.total.left() <= 0:
            spent = self.total.exceeded = True
        return OutOfTime("RESOURCE_LIMIT", message=_TOTAL_SPENT if spent else None)


# The budget of the payload that is evaluated.
_evaluated: ContextVar[_Budget] = ContextVar("weave_evaluated_payload")


@cache
def _validator(*, strict_integer: bool) -> Any:
    """What evaluates payloads, each with the budget of its own evaluation."""

    def pattern(validator: Any, value: str, instance: Any, schema: Any) -> Iterator[ValidationError]:
        if isinstance(instance, str) and not _evaluated.get().search(value, instance):
            yield ValidationError("Pattern constraint failed.")

    def pattern_properties(validator: Any, value: Any, instance: Any, schema: Any) -> Iterator[ValidationError]:
        if isinstance(instance, dict):
            budget = _evaluated.get()
            for pattern, subschema in value.items():
                for key, item in instance.items():
                    if budget.search(pattern, key):
                        yield from validator.descend(item, subschema, path=key, schema_path=pattern)

    def additional(validator: Any, value: Any, instance: Any, schema: Any) -> Iterator[ValidationError]:
        if isinstance(instance, dict):
            properties = schema.get("properties", {})
            patterns = schema.get("patternProperties", {})
            budget = _evaluated.get()
            for key, item in instance.items():
                budget.charge()
                if key in properties or any(budget.search(pattern, key) for pattern in patterns):
                    continue
                if value is False:
                    yield ValidationError("Additional property constraint failed.")
                elif isinstance(value, dict):
                    yield from validator.descend(item, value, path=key)

    def unique(validator: Any, value: Any, instance: Any, schema: Any) -> Iterator[ValidationError]:
        if value and isinstance(instance, list):
            seen: set[bytes] = set()
            for item in instance:
                _evaluated.get().charge(_weight(item))
                canonical = rfc8785.dumps(item)
                if canonical in seen:
                    yield ValidationError("Unique item constraint failed.")
                    return
                seen.add(canonical)

    def multiple(validator: Any, value: Any, instance: Any, schema: Any) -> Iterator[ValidationError]:
        if validator.is_type(instance, "number"):
            numerator, denominator = Decimal(str(instance)).as_integer_ratio()
            divisor_numerator, divisor_denominator = Decimal(str(value)).as_integer_ratio()
            if (numerator * divisor_denominator) % (denominator * divisor_numerator) != 0:
                yield ValidationError("Multiple constraint failed.")

    overrides = {
        "pattern": pattern,
        "patternProperties": pattern_properties,
        "additionalProperties": additional,
        "uniqueItems": unique,
        "multipleOf": multiple,
    }

    def bounded(keyword: str, function: Any) -> Any:
        def validate(validator: Any, value: Any, instance: Any, schema: Any) -> Iterator[ValidationError]:
            work = 1
            if isinstance(value, (dict, list)):
                work += len(value)
            if isinstance(instance, (dict, list)):
                work += len(instance)
            if keyword in {"enum", "const"}:
                work += _weight(instance) * (len(value) if keyword == "enum" else 1) + _weight(value)
            budget = _evaluated.get()
            budget.charge(work)
            for error in function(validator, value, instance, schema):
                budget.charge()
                yield error

        return validate

    keywords = {
        key: bounded(key, overrides.get(key, function)) for key, function in Draft202012Validator.VALIDATORS.items()
    }
    checker = Draft202012Validator.TYPE_CHECKER
    if strict_integer:
        checker = checker.redefine("integer", lambda checker, value: type(value) is int)
    extend: Callable[..., Any] = validators.extend
    return extend(Draft202012Validator, validators=keywords, type_checker=checker)


def _weight(value: object) -> int:
    if isinstance(value, dict):
        return 1 + sum(_weight(item) for item in value.values())
    if isinstance(value, list):
        return 1 + sum(_weight(item) for item in value)
    return 1


def _safe_path(segments: Iterable[object], schema_segments: Iterable[object] = ()) -> str:
    instance_path = list(segments)
    safe = [str(segment) if type(segment) is int else "*" for segment in instance_path]
    schema_path = list(schema_segments)
    cursor = index = 0
    while index < len(schema_path) and cursor < len(instance_path):
        keyword = schema_path[index]
        if keyword == "properties" and index + 1 < len(schema_path):
            name = schema_path[index + 1]
            if type(instance_path[cursor]) is str and instance_path[cursor] == name:
                safe[cursor] = str(name)
            cursor += 1
            index += 2
        elif keyword in {"additionalProperties", "patternProperties", "items", "prefixItems"}:
            cursor += 1
            index += 2 if keyword in {"patternProperties", "prefixItems"} else 1
        elif keyword in {"dependentSchemas", "$defs", "allOf", "anyOf", "oneOf"}:
            index += 2
        else:
            index += 1
    path = ""
    for segment in safe:
        path = pointer_child(path, segment)
    return path


def _collect(errors: Iterable[Diagnostic], limits: SchemaLimits) -> tuple[Diagnostic, ...]:
    issues: list[Diagnostic] = []
    for error in errors:
        if len(issues) == limits.max_diagnostics:
            issues[-1] = _issue("DIAGNOSTICS_TRUNCATED")
            break
        issues.append(error)
    return tuple(
        sorted(issues, key=lambda issue: (issue.code == "WV-SCHEMA-DIAGNOSTICS_TRUNCATED", issue.path, issue.code))
    )


@timed()
def validate_schema(
    schema: JsonObject, bundle: dict[str, JsonObject], *, limits: SchemaLimits = _DEFAULT_LIMITS
) -> tuple[Diagnostic, ...]:
    try:
        from firefly_weave.operations.redaction import Classification

        Classification(schema, bundle, limits).literals()
    except (_Failure, RecursionError) as error:
        return (_failed(error),)
    return ()


def _payload(
    schema: JsonObject,
    value: JsonValue,
    bundle: dict[str, JsonObject],
    limits: SchemaLimits,
    *,
    trusted: bool = False,
    after: _Budget | None = None,
    raising: tuple[type[_Failure], ...] = (),
) -> tuple[Diagnostic, ...]:
    try:
        schema, registry = _prepare(schema, bundle, limits, trusted=trusted)
        _measure(
            value,
            byte_limit=limits.max_payload_bytes,
            node_limit=limits.max_document_nodes,
            depth_limit=limits.max_depth,
        )
        value = _ordered(value)
        # A check of Weave's own contracts searches each value once.
        budget = _Budget(limits, trusted=trusted, remember=trusted) if after is None else after.next_check()
        validator = _validator(strict_integer=trusted)(schema, registry=registry, format_checker=_FORMATS)

        def errors() -> Iterator[Diagnostic]:
            try:
                for error in validator.iter_errors(value):
                    code = "INVALID_FORMAT" if error.validator == "format" else "INVALID_INSTANCE"
                    yield _issue(code, _safe_path(error.absolute_path, error.absolute_schema_path))
            except raising:
                raise
            except _Failure as failure:
                yield _failed(failure, located=False)

        token = _evaluated.set(budget)
        try:
            return _collect(errors(), limits)
        finally:
            _evaluated.reset(token)
    except raising:
        raise
    except (_Failure, RecursionError, ArithmeticError) as error:
        return (_failed(error),)


@timed()
def payload_issues(
    schema: JsonObject, value: JsonValue, bundle: dict[str, JsonObject], *, limits: SchemaLimits = _DEFAULT_LIMITS
) -> list[tuple[str, str]] | None:
    """Where ``value`` breaks ``schema`` and which keyword it breaks, as (JSON pointer, keyword), never the values.

    None when the schema or the value can't be checked within the limits.
    """
    try:
        prepared, registry = _prepare(schema, bundle, limits)
        _measure(
            value,
            byte_limit=limits.max_payload_bytes,
            node_limit=limits.max_document_nodes,
            depth_limit=limits.max_depth,
        )
        validator = _validator(strict_integer=False)(prepared, registry=registry, format_checker=_FORMATS)
        found: list[tuple[str, str]] = []
        token = _evaluated.set(_Budget(limits))
        try:
            for error in validator.iter_errors(_ordered(value)):
                found.append((_safe_path(error.absolute_path, error.absolute_schema_path), str(error.validator)))
                if len(found) >= 32:
                    break
        finally:
            _evaluated.reset(token)
        return sorted(set(found))
    except (_Failure, RecursionError, ArithmeticError):
        return None


@timed()
def validate_payload(
    schema: JsonObject,
    value: JsonValue,
    bundle: dict[str, JsonObject],
    *,
    limits: SchemaLimits = _DEFAULT_LIMITS,
    credential_references: bool = False,
    raising: tuple[type[_Failure], ...] = (),
) -> tuple[Diagnostic, ...]:
    """What ``schema`` says of ``value``: its issues, but a failure of a ``raising`` type is raised instead."""
    classified: _Budget | None = None
    if not credential_references:
        from firefly_weave.operations.redaction import classification

        try:
            classified = classification(schema, value, bundle, limits=limits).budget
        except raising:
            raise
        except (_Failure, RecursionError, ArithmeticError) as error:
            return (_failed(error, located=False),)
    return _payload(schema, value, bundle, limits, after=classified, raising=raising)


@cache
def _contract_schema_texts() -> dict[str, str]:
    # The built-in models never change while the process runs, so their schemas are generated once. They are kept
    # as JSON text, so every reader gets an object of its own.
    return {name: json.dumps(schema) for name, schema in export_schemas().items()}


def contract_schema(name: str) -> JsonObject:
    """A built-in contract's exported JSON Schema, as an object no other caller shares."""
    return cast(JsonObject, json.loads(_contract_schema_texts()[name]))


@cache
def _contract_patterns() -> frozenset[str]:
    """The patterns of Weave's own contracts, from their models: in a check of them, a search with one isn't timed."""
    found: set[str] = set()

    def walk(node: object) -> None:
        if isinstance(node, dict):
            if isinstance(node.get("pattern"), str):
                found.add(node["pattern"])
            if isinstance(node.get("patternProperties"), dict):
                found.update(node["patternProperties"])
            for child in node.values():
                walk(child)
        elif isinstance(node, list):
            for child in node:
                walk(child)

    for text in _contract_schema_texts().values():
        walk(json.loads(text))
    return frozenset(found)


@timed()
def validate_contract_payload(
    name: str, value: JsonValue, *, limits: SchemaLimits = DEFAULT_CONTRACT_LIMITS
) -> tuple[Diagnostic, ...]:
    """Validate a built-in generated outer contract, including strict model-only invariants."""
    models = contract_models()
    if name not in models:
        raise ValueError("Unknown built-in contract")
    schema = contract_schema(name)
    issues = _payload(schema, value, {}, limits, trusted=True)
    if issues:
        return issues
    model = models[name]
    value = _ordered(value)
    try:
        if isinstance(model, TypeAdapter):
            model.validate_python(value)
        else:
            model.model_validate(value)
    except ModelValidationError as error:
        return _collect(
            (_issue("INVALID_INSTANCE", _safe_path(item["loc"])) for item in error.errors(include_input=False)),
            limits,
        )
    except RecursionError:
        return (_issue("RESOURCE_LIMIT"),)
    return ()
