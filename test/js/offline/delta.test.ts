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

import { describe, expect, it } from "vitest";
import { dumpDelta, dumpLines } from "../../../src/js/offline/delta";

const REAL = `# dump all
# version
# BTFL / STM32F405 (F405) 2026.6.2
batch start
board_name SPEEDYBEEF405MINI
manufacturer_id SPBE
mcu_id 0123456789abcdef01234567
signature
feature OSD
feature -GPS
serial UART1 131073 115200 57600 0 115200
serial UART3 0 115200 57600 0 115200
resource MOTOR 1 B06
set motor_pwm_protocol = DSHOT300
set craft_name = KarRmen
profile 0
set p_pitch = 58
set p_roll = 55
profile 1
set p_pitch = 53
rateprofile 0
set roll_rc_rate = 180
rateprofile 1
set roll_rc_rate = 16
# restore original profile selection
profile 0
rateprofile 0
batch end
save
# `;

function change(text: string, before: string, after: string): string {
    expect(text).toContain(before);
    return text.replace(before, after);
}

describe("simulated board: commands to send (dump all)", () => {
    it("nothing to send when both boards are the same", () => {
        expect(dumpDelta(REAL, REAL)).toEqual([]);
    });

    it("ignores the chip identity (simulated board) and the batch commands", () => {
        const sim = change(REAL, "mcu_id 0123456789abcdef01234567", "mcu_id fedcba9876543210fedcba98");
        expect(dumpDelta(REAL, sim)).toEqual([]);
    });

    it("a general setting: the command alone", () => {
        const sim = change(REAL, "set craft_name = KarRmen", "set craft_name = KARRMEN2");
        expect(dumpDelta(REAL, sim)).toEqual(["set craft_name = KARRMEN2"]);
    });

    it("a profile setting: the right profile first, then the active profile restored", () => {
        const sim = change(REAL, "set p_pitch = 53", "set p_pitch = 60");
        // the PID profiles come before the rate profiles: only the PID profile is selected for this setting
        expect(dumpDelta(REAL, sim)).toEqual(["profile 1", "set p_pitch = 60", "profile 0"]);
    });

    it("the active profile is not taken for a change of the other profiles' settings", () => {
        // the real board has profile 1 active, the simulated board profile 0: only the selection changes
        const realP1 = change(
            REAL,
            "# restore original profile selection\nprofile 0",
            "# restore original profile selection\nprofile 1",
        );
        expect(dumpDelta(realP1, REAL)).toEqual(["profile 0"]);
    });

    it("the same setting name in another profile is not mixed up", () => {
        // p_pitch = 58 exists in profile 0 of the real board: setting it in profile 1 is a change
        const sim = change(REAL, "set p_pitch = 53", "set p_pitch = 58");
        expect(dumpDelta(REAL, sim)).toContain("set p_pitch = 58");
    });

    it("ports, pins and features: the simulated board's line replaces the real one", () => {
        let sim = change(REAL, "serial UART3 0 115200 57600 0 115200", "serial UART3 2 115200 57600 0 115200");
        sim = change(sim, "feature -GPS", "feature GPS");
        sim = change(sim, "resource MOTOR 1 B06", "resource MOTOR 1 B07");
        expect(dumpDelta(REAL, sim)).toEqual([
            "feature GPS",
            "serial UART3 2 115200 57600 0 115200",
            "resource MOTOR 1 B07",
        ]);
    });

    it("feature switched off offline: « feature -X » is sent", () => {
        // "dump all" lists every feature off, then those on: OSD off removes "feature OSD" without adding a line
        const sim = change(REAL, "feature OSD\n", "");
        expect(dumpDelta(REAL, sim)).toEqual(["feature -OSD"]);
    });

    it("active profile changed offline: the final selection is sent", () => {
        const sim = change(
            REAL,
            "# restore original profile selection\nprofile 0",
            "# restore original profile selection\nprofile 1",
        );
        expect(dumpDelta(REAL, sim)).toEqual(["profile 1"]);
        const sim2 = change(sim, "set craft_name = KarRmen", "set craft_name = KARRMEN2");
        expect(dumpDelta(REAL, sim2)).toEqual(["set craft_name = KARRMEN2", "profile 1"]);
    });

    it("never sends the simulated board's calibrations or flight counters", () => {
        const real = change(
            REAL,
            "set craft_name = KarRmen",
            "set craft_name = KarRmen\nset acc_calibration = 12,-3,40,1\nset stats_total_flights = 57",
        );
        const sim = change(
            REAL,
            "set craft_name = KarRmen",
            "set craft_name = KarRmen\nset acc_calibration = 0,0,0,0\nset stats_total_flights = 0",
        );
        expect(dumpDelta(real, sim)).toEqual([]);
    });

    it("lines of a dump: no comments, no prompt", () => {
        expect(dumpLines("# a\r\nset x = 1\r\n\r\n# ")).toEqual(["set x = 1"]);
    });
});
