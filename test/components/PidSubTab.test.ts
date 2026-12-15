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
import PidSubTab from "../../src/components/tabs/pid-tuning/PidSubTab.vue";
import { useFlightControllerStore } from "../../src/stores/fc";
import { inputNumberLimits } from "../inputNumberLimits";

vi.mock("i18next-vue", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function mountTab(showAllPids = false) {
    return shallowMount(PidSubTab, {
        props: { expertMode: true, showAllPids },
        global: {
            renderStubDefaultSlot: true,
            mocks: { $t: (key: string) => key },
        },
    });
}

describe("PID feedforward, anti-gravity and angle limits", () => {
    let wrapper: ReturnType<typeof mountTab>;

    beforeEach(() => {
        setActivePinia(createPinia());
    });

    afterEach(() => {
        wrapper.unmount();
    });

    async function limitsAt(apiVersion: string) {
        const fcStore = useFlightControllerStore();
        fcStore.resetState();
        fcStore.config.apiVersion = apiVersion;
        fcStore.advancedTuning.feedforwardRoll = 111;
        fcStore.advancedTuning.antiGravityGain = 120;
        fcStore.advancedTuning.levelAngleLimit = 55;
        wrapper = mountTab();
        await flushPromises();
        return {
            feedforward: inputNumberLimits(wrapper, 111).max,
            antiGravity: inputNumberLimits(wrapper, 12).max,
            angleLimit: inputNumberLimits(wrapper, 55).max,
        };
    }

    it("keeps feedforward 2000, anti-gravity 30.0 and angle limit 200 up to API 1.48", async () => {
        expect(await limitsAt("1.48.0")).toEqual({ feedforward: 2000, antiGravity: 30, angleLimit: 200 });
    });

    it("uses the firmware maximums from API 1.49: feedforward 1000, anti-gravity 25.0, angle limit 80", async () => {
        expect(await limitsAt("1.49.0")).toEqual({ feedforward: 1000, antiGravity: 25, angleLimit: 80 });
    });
});

describe("PID level and mag gain limits", () => {
    let wrapper: ReturnType<typeof mountTab>;

    beforeEach(() => {
        setActivePinia(createPinia());
    });

    afterEach(() => {
        wrapper.unmount();
    });

    async function limitsAt(apiVersion: string) {
        const fcStore = useFlightControllerStore();
        fcStore.resetState();
        fcStore.config.apiVersion = apiVersion;
        fcStore.pidNames = ["ROLL", "PITCH", "YAW", "LEVEL", "MAG"];
        fcStore.pids = [
            [40, 50, 30],
            [41, 51, 31],
            [42, 52, 32],
            [61, 62, 63],
            [64, 0, 0],
        ];
        wrapper = mountTab(true); // the mag gain is only in the "show all PIDs" box
        await flushPromises();
        return {
            angle: inputNumberLimits(wrapper, 61),
            horizon: inputNumberLimits(wrapper, 62),
            transition: inputNumberLimits(wrapper, 63),
            mag: inputNumberLimits(wrapper, 64),
        };
    }

    it("keeps 0-255 up to API 1.48", async () => {
        expect(await limitsAt("1.48.0")).toEqual({
            angle: { min: 0, max: 255 },
            horizon: { min: 0, max: 255 },
            transition: { min: 0, max: 255 },
            mag: { min: 0, max: 255 },
        });
    });

    it("uses the MSP_SET_PID limits from API 1.49: angle 200, horizon 100, transition 10-200, mag 250", async () => {
        expect(await limitsAt("1.49.0")).toEqual({
            angle: { min: 0, max: 200 },
            horizon: { min: 0, max: 100 },
            transition: { min: 10, max: 200 },
            mag: { min: 0, max: 250 },
        });
    });
});
