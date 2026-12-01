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

"""A model-written tool name as every surface shows it: stacked combining marks are capped."""

from firefly_weave.contracts.agent_log import SHOWN_NAME_LENGTH, shown_name


def test_shown_names_keep_two_stacked_marks_and_escape_the_rest():
    # Stacked on one letter, combining marks draw over the text around them: two stay, as in a Vietnamese vowel, and
    # every mark after the second is written as its escape, as Studio caps them.
    assert shown_name("x" + "̍" * 5) == "x̍̍" + "\\u030d" * 3
    assert shown_name("ệ") == "ệ"


def test_a_run_of_marks_ends_at_any_other_character():
    # An enclosing mark counts as a mark; a letter, or a character written as its escape, starts the count again.
    assert shown_name("á⃝́b́") == "á⃝\\u0301b́"
    assert shown_name("á́​́́") == "á́\\u200b́́"


def test_escaped_marks_count_toward_the_shown_length():
    # Two marks stay, then 42 escapes of six characters fill 254 of the 256 characters; the 43rd would pass them.
    shown = shown_name("́" * 300)
    assert shown == "́" * 2 + "\\u0301" * 42
    assert len(shown) <= SHOWN_NAME_LENGTH
