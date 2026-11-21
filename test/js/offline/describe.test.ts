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
import MSPCodes from "../../../src/js/msp/MSPCodes";
import { describePrepared } from "../../../src/js/offline/describe";

describe("question before sending the prepared changes", () => {
    it("simulated board: the CLI commands, profile unchanged", () => {
        const commands = [
            "profile 3",
            "set p_roll = 66",
            "set simplified_pids_mode = OFF",
            "rateprofile 3",
            "set roll_srate = 55",
        ];
        const rec = { board: { pidProfile: 3, rateProfile: 3 }, simulated: { commands } };
        const d = describePrepared(rec, MSPCodes);
        expect(d.lines).toEqual(commands);
        expect(d.profiles).toBeNull();
    });

    it("simulated board: profile chosen offline is reported (numbered as in the app)", () => {
        const rec = {
            board: { pidProfile: 3, rateProfile: 3 },
            simulated: { commands: ["rateprofile 0", "set roll_srate = 55"] },
        };
        expect(describePrepared(rec, MSPCodes).profiles).toEqual({ pid: null, rates: 1 });
    });

    it("setting of another profile then back to the active profile: no warning", () => {
        const rec = {
            board: { pidProfile: 3, rateProfile: 3 },
            simulated: { commands: ["profile 0", "set p_roll = 50", "profile 3"] },
        };
        expect(describePrepared(rec, MSPCodes).profiles).toBeNull();
    });

    it("board replaying the harvest: the writes by their name", () => {
        const rec = {
            board: { pidProfile: 0 },
            writes: [
                { code: MSPCodes.MSP_SET_PID, payload: "" },
                { code: MSPCodes.MSP_EEPROM_WRITE, payload: "" },
                { cli: "set x = 1" },
            ],
        };
        expect(describePrepared(rec, MSPCodes).lines).toEqual(["MSP_SET_PID", "MSP_EEPROM_WRITE", "set x = 1"]);
    });

    it("long list cut, with the remaining count", () => {
        const rec = { simulated: { commands: Array.from({ length: 45 }, (_, i) => `set a${i} = 1`) } };
        const d = describePrepared(rec, MSPCodes);
        expect(d.lines).toHaveLength(40);
        expect(d.more).toBe(5);
    });
});
