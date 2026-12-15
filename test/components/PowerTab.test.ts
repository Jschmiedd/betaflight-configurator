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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, shallowMount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import PowerTab from "../../src/components/tabs/PowerTab.vue";
import MSP from "../../src/js/msp";
import { useFlightControllerStore } from "../../src/stores/fc";
import { inputNumberLimits } from "../inputNumberLimits";

vi.mock("../../src/js/msp", () => ({ default: { promise: vi.fn() } }));
vi.mock("../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key, localizePage: vi.fn() } }));
vi.mock("../../src/composables/useInterval", () => ({ useInterval: () => ({ addInterval: vi.fn() }) }));

function mountTab() {
    return shallowMount(PowerTab, {
        global: {
            renderStubDefaultSlot: true,
            mocks: { $t: (key: string) => key },
        },
    });
}

describe("Power amperage offset limits", () => {
    let wrapper: ReturnType<typeof mountTab>;

    beforeEach(() => {
        vi.resetAllMocks();
        setActivePinia(createPinia());
        vi.mocked(MSP.promise).mockResolvedValue(undefined);
    });

    afterEach(() => {
        wrapper.unmount();
    });

    async function offsetLimitsAt(apiVersion: string) {
        const fcStore = useFlightControllerStore();
        fcStore.resetState();
        fcStore.config.apiVersion = apiVersion;
        fcStore.batteryConfig.currentMeterSource = 1;
        // the store default leaves these undefined, and the tab formats them with toFixed()
        Object.assign(fcStore.batteryState, { cellCount: 0, voltage: 0, mAhDrawn: 0, amperage: 0 });
        fcStore.currentMeters = [
            { id: 10, mAhDrawn: 0, amperage: 0 },
            { id: 80, mAhDrawn: 0, amperage: 0 },
        ];
        fcStore.currentMeterConfigs = [
            { id: 10, sensorType: 1, scale: 400, offset: 111 },
            { id: 80, sensorType: 2, scale: 0, offset: 222 },
        ];
        wrapper = mountTab();
        await flushPromises();
        return { adc: inputNumberLimits(wrapper, 111), virtual: inputNumberLimits(wrapper, 222) };
    }

    it("keeps ±32000 for both meters up to API 1.48", async () => {
        expect(await offsetLimitsAt("1.48.0")).toEqual({
            adc: { min: -32000, max: 32000 },
            virtual: { min: -32000, max: 32000 },
        });
    });

    it("limits the virtual meter (id 80) to 0..16000 from API 1.49, the ADC meter keeps ±32000", async () => {
        expect(await offsetLimitsAt("1.49.0")).toEqual({
            adc: { min: -32000, max: 32000 },
            virtual: { min: 0, max: 16000 },
        });
    });
});
