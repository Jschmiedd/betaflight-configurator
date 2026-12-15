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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { effectScope, nextTick, ref, type EffectScope } from "vue";
import Features from "../../../../src/js/Features";
import { useFlightControllerStore } from "../../../../src/stores/fc";
import { useMotorConfiguration } from "../../../../src/composables/motors/useMotorConfiguration";

describe("useMotorConfiguration", () => {
    let fcStore: ReturnType<typeof useFlightControllerStore>;
    let scope: EffectScope;
    const trackChange = vi.fn();
    const stopMotorTesting = vi.fn();
    const motorsTestingEnabled = ref(false);

    beforeEach(() => {
        setActivePinia(createPinia());
        fcStore = useFlightControllerStore();
        fcStore.features.features = new Features({ apiVersion: "1.47.0" });
        trackChange.mockReset();
        stopMotorTesting.mockReset();
        motorsTestingEnabled.value = false;

        scope?.stop();
        scope = effectScope();
        scope.run(() => {
            useMotorConfiguration({ trackChange }, motorsTestingEnabled, stopMotorTesting).setupConfigWatchers();
        });
    });

    it("tracks a changed setting under its legacy item name", async () => {
        fcStore.motorConfig.motor_poles = 12;
        await nextTick();

        expect(trackChange).toHaveBeenCalledExactlyOnceWith("motorPoles", 12);
    });

    it("reports the ESC protocol one-based", async () => {
        fcStore.pidAdvancedConfig.fast_pwm_protocol = 5;
        await nextTick();

        expect(trackChange).toHaveBeenCalledExactlyOnceWith("escprotocol", 6);
    });

    it("tracks a feature toggle", async () => {
        fcStore.features.features!.enable("MOTOR_STOP");
        await nextTick();

        expect(trackChange).toHaveBeenCalledExactlyOnceWith("feature4", true);
    });

    it("stops motor testing when a setting changes while testing is enabled", async () => {
        motorsTestingEnabled.value = true;
        fcStore.mixerConfig.mixer = 7;
        await nextTick();

        expect(stopMotorTesting).toHaveBeenCalledOnce();
    });

    it("leaves motor testing alone when it is not enabled", async () => {
        fcStore.mixerConfig.mixer = 7;
        await nextTick();

        expect(trackChange).toHaveBeenCalledOnce();
        expect(stopMotorTesting).not.toHaveBeenCalled();
    });
});

function limitsAt(apiVersion: string) {
    useFlightControllerStore().config.apiVersion = apiVersion;
    const { motorPulseLimits, deadband3dLimits } = useMotorConfiguration({ trackChange: vi.fn() }, ref(false), vi.fn());
    return { pulse: motorPulseLimits.value, deadband3d: deadband3dLimits.value };
}

describe("useMotorConfiguration input limits", () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    it("keeps the earlier limits up to API 1.48", () => {
        expect(limitsAt("1.48.0")).toEqual({
            pulse: { min: 0, max: 2000 },
            deadband3d: { low: { min: 1250, max: 1600 }, high: { min: 1400, max: 1750 } },
        });
    });

    it("uses the firmware ranges from API 1.49: pulses from 750, 3D deadband split at 1500", () => {
        expect(limitsAt("1.49.0")).toEqual({
            pulse: { min: 750, max: 2000 },
            deadband3d: { low: { min: 1250, max: 1500 }, high: { min: 1500, max: 1750 } },
        });
    });
});
