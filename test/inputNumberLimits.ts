/*
 * This file is part of Betaflight.
 *
 * Betaflight is free software. You can redistribute this software
 * and/or modify this software under the terms of the GNU General
 * Public License as published by the Free Software Foundation,
 * either version 3 of the License, or (at your option) any later
 * version.
 *
 * Betaflight is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 *
 * See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public
 * License along with this software.
 *
 * If not, see <http://www.gnu.org/licenses/>.
 */

import { expect } from "vitest";
import type { VueWrapper } from "@vue/test-utils";

/** Min and max passed to the one UInputNumber whose v-model holds `modelValue`. */
export function inputNumberLimits(wrapper: VueWrapper, modelValue: number) {
    const inputs = wrapper
        .findAllComponents({ name: "InputNumber" })
        .filter((input) => input.props("modelValue") === modelValue);
    expect(inputs).toHaveLength(1);
    return { min: inputs[0].props("min"), max: inputs[0].props("max") };
}
