/*
Copyright 2026 Firefly Software Foundation.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
Author: Firefly Software Foundation
SPDX-License-Identifier: Apache-2.0
*/
// A pane's notice that what it shows lasts this session only: closing or
// reloading Studio loses it. Under the pane's views, above what it shows.
import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { Icon } from "../../../icon";

@Component({
  selector: "weave-session-only-notice",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `<div class="pane-notice session-only-notice" data-tone="warning">
    <p class="pane-notice-text" role="status">
      <weave-icon name="warning" [size]="16" aria-hidden="true" />
      <span
        ><strong>{{ lines()[0] }}</strong
        ><br />{{ lines()[1] }}</span
      >
    </p>
  </div>`,
})
export class SessionOnlyNotice {
  /** The first line (what lasts, and until when), then why. */
  lines = input.required<readonly [string, string]>();
}
