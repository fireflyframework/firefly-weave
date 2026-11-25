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

"""Bounded JSON/YAML parsing with value spans and typed diagnostics."""

from __future__ import annotations

import hashlib
import json
import math
import re
from array import array
from collections.abc import ItemsView, Iterator, Mapping
from dataclasses import dataclass, field
from typing import Literal, NoReturn, cast

import rfc8785
import yaml
from yaml.events import (
    AliasEvent,
    DocumentStartEvent,
    MappingEndEvent,
    MappingStartEvent,
    ScalarEvent,
    SequenceEndEvent,
    SequenceStartEvent,
)

from firefly_weave.compiler.source_map import Place, SourceMap, bounded_pointer, pointer_segment, pointer_text
from firefly_weave.contracts.diagnostics import Diagnostic, RelatedLocation, SourceRange
from firefly_weave.contracts.limits import Limits
from firefly_weave.contracts.values import MAX_SAFE_INTEGER, JsonObject, JsonValue

_DEFAULT_LIMITS = Limits()
_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")
_TAG_PREFIX = "tag:yaml.org,2002:"
_ALLOWED_TAGS = {_TAG_PREFIX + name for name in ("str", "null", "bool", "int", "float", "map", "seq")}


# From where to where something is in the text, in characters.
type _Span = tuple[int, int]


class Locations(Mapping[str, SourceRange]):
    """Where each node of a text is, by its pointer.

    A node keeps its place and two offsets. Its pointer and its range are made for who asks for them, because the
    pointers of all nodes repeat the names above each one.
    """

    def __init__(self, source_map: SourceMap | None, places: list[Place]) -> None:
        self._source_map, self._places = source_map, places
        self._starts, self._ends = array("Q"), array("Q")
        self._children: dict[int, dict[str, int]] | None = None

    def add(self, span: _Span) -> int:
        """The number of the last place, which ends where ``end`` says once it was read."""
        self._starts.append(span[0])
        self._ends.append(span[1])
        return len(self._starts) - 1

    def end(self, number: int, end: int) -> None:
        self._ends[number] = end

    @property
    def root(self) -> _Span | None:
        return (self._starts[0], self._ends[0]) if self._starts else None

    def _range(self, number: int) -> SourceRange:
        assert self._source_map is not None
        return self._source_map.span(self._starts[number], self._ends[number])

    def _index(self) -> dict[int, dict[str, int]]:
        """The numbers of the nodes directly in each one, by their escaped segments."""
        if self._children is None:
            self._children = {}
            numbers: dict[int, int] = {}
            # A node is read before those in it, and these hold its place.
            for number, place in enumerate(self._places):
                numbers[id(place)] = number
                if not isinstance(place, str):
                    parent, segment = place
                    self._children.setdefault(numbers[id(parent)], {})[pointer_segment(segment)] = number
        return self._children

    def __getitem__(self, pointer: str) -> SourceRange:
        if not isinstance(pointer, str):
            # As in a dict, a key of another type is not there, so ``in`` and ``get`` answer for it.
            raise KeyError(pointer)
        before, *segments = pointer.split("/")
        number = 0 if self._places and not before else None
        for segment in segments:
            number = self._index().get(number, {}).get(segment) if number is not None else None
        if number is None:
            raise KeyError(pointer)
        return self._range(number)

    def __iter__(self) -> Iterator[str]:
        return map(pointer_text, self._places)

    def __len__(self) -> int:
        return len(self._places)

    def items(self) -> ItemsView[str, SourceRange]:
        return _Items(self)


class _Items(ItemsView[str, SourceRange]):
    """Every pointer and range, one at a time and without looking each one up."""

    def __init__(self, locations: Locations) -> None:
        super().__init__(locations)
        self._locations = locations

    def __iter__(self) -> Iterator[tuple[str, SourceRange]]:
        return ((pointer, self._locations._range(number)) for number, pointer in enumerate(self._locations))


@dataclass(frozen=True)
class ParsedSource:
    value: JsonObject
    locations: Locations
    source_hash: str
    places: list[Place] = field(repr=False)

    @property
    def pointers(self) -> frozenset[str]:
        return frozenset(map(pointer_text, self.places))


class ParseFailure(ValueError):
    def __init__(self, diagnostics: tuple[Diagnostic, ...], *, omitted_count: int = 0) -> None:
        self.diagnostics = diagnostics
        self.omitted_count = omitted_count
        super().__init__("; ".join(issue.message for issue in diagnostics))

    @property
    def truncated(self) -> bool:
        return self.omitted_count > 0


class _Context:
    def __init__(self, limits: Limits, source_map: SourceMap | None = None, *, locate: bool = True) -> None:
        self.limits = limits
        self.source_map = source_map
        self.locate = locate
        self.places: list[Place] = []
        # A source that is no text has places and no locations.
        self.locations = Locations(source_map, self.places if source_map is not None else [])
        self.diagnostics: list[Diagnostic] = []
        self.nodes = 0
        self.omitted_count = 0

    def issue(
        self,
        code: str,
        message: str,
        place: Place = "",
        span: _Span | None = None,
        first: _Span | None = None,
    ) -> None:
        if len(self.diagnostics) >= self.limits.max_diagnostics:
            self.omitted_count += 1
            return
        path = bounded_pointer(place)
        self.diagnostics.append(
            Diagnostic(
                code=f"WV-PARSE-{code}",
                severity="error",
                stage="parse",
                message=message,
                path=path,
                source=self.range(span),
                related=[]
                if first is None
                else [RelatedLocation(path=path, source=self.range(first), message="First key occurrence.")],
            )
        )

    def range(self, span: _Span | None) -> SourceRange | None:
        return None if span is None or self.source_map is None else self.source_map.span(*span)

    def fail(self, code: str, message: str, place: Place = "", span: _Span | None = None) -> NoReturn:
        self.issue(code, message, place, span)
        raise ParseFailure(tuple(self.diagnostics), omitted_count=self.omitted_count)

    def visit(self, place: Place, depth: int, span: _Span | None = None) -> int:
        """Enter a node; the number of a text's one in its locations, to leave it with."""
        self.nodes += 1
        if self.nodes > self.limits.max_document_nodes:
            self.fail("NODE_LIMIT", "Source node budget exceeded.", place, span)
        if depth > self.limits.max_depth:
            self.fail("DEPTH_LIMIT", "Source nesting budget exceeded.", place, span)
        if not self.locate:
            return -1
        self.places.append(place)
        return -1 if span is None else self.locations.add(span)

    def leave(self, number: int, end: int) -> None:
        if number >= 0:
            self.locations.end(number, end)

    def scalar(self, value: object, place: Place, span: _Span | None = None) -> JsonValue:
        valid = value is None or type(value) is bool
        if type(value) is str:
            valid = not any(0xD800 <= ord(char) <= 0xDFFF for char in value)
        elif type(value) is int:
            valid = -MAX_SAFE_INTEGER <= value <= MAX_SAFE_INTEGER
        elif type(value) is float:
            valid = math.isfinite(value)
        if not valid:
            self.fail("VALUE", "Value is outside the interoperable JSON domain.", place, span)
        return cast(JsonValue, value)

    def duplicate(self, place: Place, span: _Span, first: _Span | None) -> None:
        self.issue("DUPLICATE_KEY", "Duplicate object key.", place, span, first)


class _JsonParser:
    def __init__(self, text: str, context: _Context) -> None:
        self.text = text
        self.context = context
        self.index = 0

    def whitespace(self) -> None:
        while self.index < len(self.text) and self.text[self.index] in " \t\r\n":
            self.index += 1

    def syntax(self, place: Place) -> NoReturn:
        self.context.fail("SYNTAX", "Invalid JSON syntax.", place, (self.index, self.index))

    def string(self, place: Place) -> str:
        start = self.index
        self.index += 1
        while self.index < len(self.text):
            char = self.text[self.index]
            self.index += 1
            if char == '"':
                try:
                    value = json.loads(self.text[start : self.index])
                except ValueError:
                    self.syntax(place)
                return cast(str, self.context.scalar(value, place, (start, self.index)))
            if char == "\\":
                self.index += 1
            elif ord(char) < 32:
                self.syntax(place)
        self.syntax(place)

    def value(self, place: Place, depth: int) -> JsonValue:
        self.whitespace()
        start = self.index
        if start >= len(self.text):
            self.syntax(place)
        char = self.text[start]
        container = char in "{["
        number = self.context.visit(place, depth + int(container), (start, start))
        result: JsonValue
        if char == "{":
            result = {}
            keys: dict[str, _Span] = {}
            self.index += 1
            self.whitespace()
            if self.index < len(self.text) and self.text[self.index] == "}":
                self.index += 1
            else:
                while True:
                    self.whitespace()
                    key_start = self.index
                    if self.index >= len(self.text) or self.text[self.index] != '"':
                        self.syntax(place)
                    key = self.string(place)
                    child: Place = place, key
                    key_span = key_start, self.index
                    if key in result:
                        self.context.duplicate(child, key_span, keys.get(key))
                    elif self.context.locate:
                        keys[key] = key_span
                    self.whitespace()
                    if self.index >= len(self.text) or self.text[self.index] != ":":
                        self.syntax(child)
                    self.index += 1
                    result[key] = self.value(child, depth + 1)
                    self.whitespace()
                    if self.index >= len(self.text):
                        self.syntax(place)
                    delimiter = self.text[self.index]
                    self.index += 1
                    if delimiter == "}":
                        break
                    if delimiter != ",":
                        self.syntax(place)
        elif char == "[":
            result = []
            self.index += 1
            self.whitespace()
            if self.index < len(self.text) and self.text[self.index] == "]":
                self.index += 1
            else:
                while True:
                    result.append(self.value((place, str(len(result))), depth + 1))
                    self.whitespace()
                    if self.index >= len(self.text):
                        self.syntax(place)
                    delimiter = self.text[self.index]
                    self.index += 1
                    if delimiter == "]":
                        break
                    if delimiter != ",":
                        self.syntax(place)
        elif char == '"':
            result = self.string(place)
        else:
            token = next((token for token in ("null", "true", "false") if self.text.startswith(token, start)), None)
            if token is not None:
                self.index += len(token)
                result = {"null": None, "true": True, "false": False}[token]
            else:
                match = _NUMBER.match(self.text, start)
                if match is None:
                    self.syntax(place)
                self.index = match.end()
                digits = match.group()
                try:
                    result = float(digits) if any(char in digits for char in ".eE") else int(digits)
                except ValueError:
                    self.context.fail("VALUE", "Invalid JSON number.", place, (start, self.index))
                result = self.context.scalar(result, place, (start, self.index))
        self.context.leave(number, self.index)
        return result

    def parse(self) -> JsonValue:
        value = self.value("", 0)
        self.whitespace()
        if self.index != len(self.text):
            self.syntax("")
        return value


@dataclass
class _YamlFrame:
    value: dict[str, JsonValue] | list[JsonValue]
    place: Place
    number: int
    key: str | None = None
    keys: dict[str, _Span] = field(default_factory=dict)


def _yaml_scalar(event: ScalarEvent, context: _Context, place: Place, span: _Span) -> JsonValue:
    value = event.value
    tag = event.tag
    if tag in {_TAG_PREFIX + "map", _TAG_PREFIX + "seq"}:
        context.fail("TAG", "Invalid scalar tag.", place, span)
    if tag == _TAG_PREFIX + "str" or (tag is None and event.style is not None):
        return context.scalar(value, place, span)
    if value.lower() in {".nan", ".inf", "+.inf", "-.inf"}:
        context.fail("VALUE", "Nonfinite numbers are not permitted.", place, span)
    result: JsonValue = value
    if value == "null" or (value == "" and tag in {None, _TAG_PREFIX + "null"}):
        result = None
    elif value in {"true", "false"}:
        result = value == "true"
    elif _NUMBER.fullmatch(value):
        try:
            result = float(value) if any(char in value for char in ".eE") else int(value)
        except ValueError:
            context.fail("VALUE", "Invalid JSON number.", place, span)
    expected = {
        _TAG_PREFIX + "null": type(None),
        _TAG_PREFIX + "bool": bool,
        _TAG_PREFIX + "int": int,
        _TAG_PREFIX + "float": float,
    }
    if tag in expected and type(result) is not expected[tag]:
        context.fail("VALUE", "Explicit scalar tag is incompatible with its JSON value.", place, span)
    return context.scalar(result, place, span)


def _parse_yaml(text: str, context: _Context) -> JsonValue:
    stack: list[_YamlFrame] = []
    root: JsonValue = None
    documents = 0
    try:
        for event in yaml.parse(text):
            assert event.start_mark is not None and event.end_mark is not None
            span = event.start_mark.index, event.end_mark.index
            parent = stack[-1] if stack else None
            place: Place = ""
            if parent is not None:
                place = parent.place, str(len(parent.value)) if isinstance(parent.value, list) else parent.key or ""
            if isinstance(event, DocumentStartEvent):
                documents += 1
                if documents > 1:
                    context.fail("EXTRA_DOCUMENT", "Only one YAML document is allowed.", "", span)
                continue
            if isinstance(event, AliasEvent):
                context.fail("ALIAS", "YAML aliases are not allowed.", place, span)
            if isinstance(event, (MappingEndEvent, SequenceEndEvent)):
                context.leave(stack.pop().number, event.end_mark.index)
                continue
            if not isinstance(event, (ScalarEvent, MappingStartEvent, SequenceStartEvent)):
                continue
            if event.tag is not None and event.tag not in _ALLOWED_TAGS:
                context.fail("TAG", "Custom YAML tags are not allowed.", place, span)
            is_key = parent is not None and isinstance(parent.value, dict) and parent.key is None
            if is_key:
                assert parent is not None
                if not isinstance(event, ScalarEvent):
                    context.fail("NON_STRING_KEY", "Object keys must be strings.", parent.place, span)
                key = _yaml_scalar(event, context, parent.place, span)
                if type(key) is not str:
                    context.fail("NON_STRING_KEY", "Object keys must be strings.", parent.place, span)
                place = parent.place, key
                if key == "<<":
                    context.fail("MERGE_KEY", "YAML merge keys are not allowed.", place, span)
                if key in parent.value:
                    context.duplicate(place, span, parent.keys.get(key))
                elif context.locate:
                    parent.keys[key] = span
                parent.key = key
                continue
            container = isinstance(event, (MappingStartEvent, SequenceStartEvent))
            number = context.visit(place, len(stack) + int(container), span)
            value: JsonValue
            if isinstance(event, MappingStartEvent):
                if event.tag not in {None, _TAG_PREFIX + "map"}:
                    context.fail("TAG", "Invalid mapping tag.", place, span)
                value = {}
            elif isinstance(event, SequenceStartEvent):
                if event.tag not in {None, _TAG_PREFIX + "seq"}:
                    context.fail("TAG", "Invalid sequence tag.", place, span)
                value = []
            else:
                if event.tag in {_TAG_PREFIX + "map", _TAG_PREFIX + "seq"}:
                    context.fail("TAG", "Invalid scalar tag.", place, span)
                value = _yaml_scalar(event, context, place, span)
            if parent is None:
                root = value
            elif isinstance(parent.value, list):
                parent.value.append(value)
            else:
                assert parent.key is not None
                parent.value[parent.key] = value
                parent.key = None
            if isinstance(value, (dict, list)):
                stack.append(_YamlFrame(value, place, number))
    except yaml.MarkedYAMLError as error:
        mark = error.problem_mark or error.context_mark
        context.fail("SYNTAX", "Invalid YAML syntax.", "", (mark.index, mark.index) if mark is not None else None)
    except yaml.YAMLError:
        context.fail("SYNTAX", "Invalid YAML syntax.")
    return root


def _parse_object(source: object, context: _Context) -> JsonObject:
    if type(source) is not dict:
        context.fail("ROOT", "Source root must be an object.")
    active: set[int] = set()
    size = 0

    def add_size(amount: int) -> None:
        nonlocal size
        size += amount
        if size > context.limits.max_source_bytes:
            context.fail("SOURCE_LIMIT", "Source byte budget exceeded.")

    def string_size(value: str, place: Place) -> None:
        add_size(2)
        for char in value:
            code = ord(char)
            if 0xD800 <= code <= 0xDFFF:
                context.fail("VALUE", "Value is outside the interoperable JSON domain.", place)
            if char in {'"', "\\", "\b", "\f", "\n", "\r", "\t"}:
                add_size(2)
            elif code < 32:
                add_size(6)
            else:
                add_size(1 if code < 0x80 else 2 if code < 0x800 else 3 if code < 0x10000 else 4)

    def walk(value: object, place: Place, depth: int) -> None:
        container = type(value) in {dict, list}
        context.visit(place, depth + int(container))
        if not container:
            if type(value) is str:
                string_size(value, place)
            else:
                context.scalar(value, place)
                add_size(len(json.dumps(value)))
            return
        if id(value) in active:
            context.fail("CYCLE", "Object source contains a cycle.", place)
        active.add(id(value))
        add_size(2)
        if isinstance(value, dict):
            for index, (key, item) in enumerate(value.items()):
                if type(key) is not str:
                    context.fail("NON_STRING_KEY", "Object keys must be strings.", place)
                add_size(1 + int(index > 0))
                string_size(key, place)
                walk(item, (place, key), depth + 1)
        elif isinstance(value, list):
            for index, item in enumerate(value):
                add_size(int(index > 0))
                walk(item, (place, str(index)), depth + 1)
        active.remove(id(value))

    walk(source, "", 0)
    return cast(JsonObject, source)


def parse_source(
    source: str | bytes | JsonObject,
    *,
    format: Literal["yaml", "json", "object"],
    filename: str | None = None,
    limits: Limits = _DEFAULT_LIMITS,
) -> ParsedSource:
    value, context, digest = _parse(source, format, filename, limits, locate=True)
    return ParsedSource(value, context.locations, digest, context.places)


def parse_value(
    source: str | bytes | JsonObject,
    *,
    format: Literal["yaml", "json", "object"],
    filename: str | None = None,
    limits: Limits = _DEFAULT_LIMITS,
) -> JsonObject:
    """The value of a document, checked as ``parse_source`` checks it, for who reads nothing else of it.

    It keeps no place of any node and no digest. A failure names its place, without the first of two equal keys.
    """
    return _parse(source, format, filename, limits, locate=False)[0]


def _parse(
    source: str | bytes | JsonObject,
    format: Literal["yaml", "json", "object"],
    filename: str | None,
    limits: Limits,
    *,
    locate: bool,
) -> tuple[JsonObject, _Context, str]:
    context = _Context(limits, locate=locate)
    if format == "object":
        try:
            value = _parse_object(source, context)
            digest = hashlib.sha256(rfc8785.dumps(value)).hexdigest() if locate else ""
        except RecursionError:
            context.fail("DEPTH_LIMIT", "Source nesting exceeds parser capacity.")
    else:
        if format not in {"yaml", "json"} or not isinstance(source, (str, bytes)):
            context.fail("INPUT", "Source and format are incompatible.")
        if isinstance(source, bytes):
            if len(source) > limits.max_source_bytes:
                context.fail("SOURCE_LIMIT", "Source byte budget exceeded.")
            try:
                text = source.decode("utf-8")
            except UnicodeDecodeError:
                context.fail("ENCODING", "Source must be UTF-8.")
            raw = source
        else:
            # Count before allocating the encoded byte buffer.
            size = 0
            for char in source:
                code = ord(char)
                if 0xD800 <= code <= 0xDFFF:
                    context.fail("VALUE", "Source contains a lone Unicode surrogate.")
                size += 1 if code < 0x80 else 2 if code < 0x800 else 3 if code < 0x10000 else 4
                if size > limits.max_source_bytes:
                    context.fail("SOURCE_LIMIT", "Source byte budget exceeded.")
            text = source
            raw = source.encode("utf-8")
        context = _Context(limits, SourceMap(text, filename, yaml_line_breaks=format == "yaml"), locate=locate)
        if text.startswith("\ufeff"):
            context.fail("BOM", "UTF-8 BOM is not allowed.", "", (0, 1))
        try:
            parsed = _parse_yaml(text, context) if format == "yaml" else _JsonParser(text, context).parse()
        except RecursionError:
            context.fail("DEPTH_LIMIT", "Source nesting exceeds parser capacity.")
        if not isinstance(parsed, dict):
            context.fail("ROOT", "Source root must be an object.", "", context.locations.root)
        value = parsed
        digest = hashlib.sha256(raw).hexdigest() if locate else ""
    if context.diagnostics:
        raise ParseFailure(tuple(context.diagnostics), omitted_count=context.omitted_count)
    return value, context, digest
