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
import { forbiddenCommands, isSettingCommand } from "../../../src/js/offline/cliSafety";
import { forbiddenWrite } from "../../../src/js/offline/safety";
import { FORMAT, OfflineBoard, VERSION, emptyRecording, writeCodes, type Write } from "../../../src/js/offline/board";
import { parseBoardFile } from "../../../src/js/offline/store";

describe("only settings", () => {
    it("accepts the settings", () => {
        for (const c of [
            "set p_roll = 45",
            "serial UART2 64 115200 57600 0 115200",
            "feature -GPS",
            "aux 0 0 0 1700 2100 0 0",
            "profile 2",
            "rateprofile 0",
            "batch start",
            "map AETR1234",
            "waypoint 1 0 0 0 0 0 0",
        ]) {
            expect(isSettingCommand(c), c).toBe(true);
        }
    });

    it("refuses the immediate commands", () => {
        for (const c of [
            "motor 0 1500",
            "serialpassthrough 1 115200",
            "gpspassthrough",
            "msc",
            "bl",
            "dfu",
            "flash_erase",
            "play_sound 1",
            "save",
            "exit",
            "defaults",
            "reboot",
            "profile",
            "batch go",
            "board_name X",
        ]) {
            expect(isSettingCommand(c), c).toBe(false);
        }
        expect(forbiddenCommands(["set a = 1", "motor 0 2000"])).toEqual(["motor 0 2000"]);
    });

    it("the offline board does not keep a motor command", () => {
        const rec = emptyRecording();
        const b = new OfflineBoard(rec, writeCodes(MSPCodes));
        b.cli("motor 0 2000");
        b.cli("serialpassthrough 0 115200");
        b.cli("set p_roll = 50");
        expect(rec.writes).toEqual([{ cli: "set p_roll = 50" }]);
    });
});

describe("MSP codes of the board file", () => {
    it("refuses an immediate or unknown code", () => {
        expect(forbiddenWrite([{ code: MSPCodes.MSP_SET_MOTOR, payload: "e803" }], MSPCodes)).toBeTruthy();
        expect(forbiddenWrite([{ code: MSPCodes.MSP_EEPROM_WRITE, payload: "" }], MSPCodes)).toBeTruthy();
        expect(forbiddenWrite([{ code: MSPCodes.MSP_SET_PASSTHROUGH, payload: "" }], MSPCodes)).toBeTruthy();
        expect(forbiddenWrite([{ code: MSPCodes.MSP_SET_PID, payload: "zz" }], MSPCodes)).toBeTruthy();
        expect(
            forbiddenWrite([{ code: MSPCodes.MSP_SET_PID, payload: "2d" }, { cli: "set a = 1" }], MSPCodes),
        ).toBeNull();
    });

    it("refuses on opening a board file with a motor command", () => {
        const f = (writes: Write[]) =>
            JSON.stringify({ format: FORMAT, version: VERSION, board: {}, msp: {}, unsupported: {}, cli: {}, writes });
        expect(() => parseBoardFile(f([{ cli: "motor 0 2000" }]), MSPCodes)).toThrow(/not a setting/);
        expect(() => parseBoardFile(f([{ code: MSPCodes.MSP_SET_MOTOR, payload: "e803" }]), MSPCodes)).toThrow(
            /not a setting/,
        );
        expect(parseBoardFile(f([{ cli: "set p_roll = 50" }]), MSPCodes).writes).toHaveLength(1);
    });
});

describe("CLI tab on the offline board (raw text)", () => {
    const text = (r: { replies: Uint8Array[] }) => r.replies.map((b) => String.fromCodePoint(...b)).join("");
    const bytes = (s: string) => Uint8Array.from(Array.from(s, (c) => c.charCodeAt(0)));

    it("enters CLI mode, applies the allow list, keeps the settings", () => {
        const rec = { ...emptyRecording(), cli: { "get p_roll": ["p_roll = 45"] } };
        const b = new OfflineBoard(rec, writeCodes(MSPCodes));
        expect(text(b.handle(bytes("#")))).toMatch(/\r\n# $/);
        expect(text(b.handle(bytes("get p_roll\n")))).toContain("p_roll = 45");
        expect(text(b.handle(bytes("motor 0 2000\n")))).toMatch(/refused offline/);
        b.handle(bytes("set p_roll = 50\n"));
        expect(rec.writes).toEqual([{ cli: "set p_roll = 50" }]);
        expect(text(b.handle(bytes("save\n")))).toMatch(/nothing to save offline/);
        const end = b.handle(bytes("exit\n"));
        expect(text(end)).toMatch(/Leaving CLI/);
        expect(end.events).toEqual([]);
    });
});

describe("CLI reads never kept as settings", () => {
    it("mixer list, feature list, beeper list, dma show… are not sent", () => {
        const rec = emptyRecording();
        const b = new OfflineBoard(rec, writeCodes(MSPCodes));
        for (const c of [
            "mixer list",
            "feature list",
            "beeper list",
            "dma show",
            "timer show",
            "mixer",
            "help",
            "dump",
            "get",
        ]) {
            b.cli(c);
        }
        expect(rec.writes).toEqual([]);
    });
});

describe("no command hidden behind a setting", () => {
    it("refuses line breaks and control characters", () => {
        for (const c of [
            "set small_angle = 25\nmotor 0 1100",
            "set a = 1\rdefaults",
            "set a = 1\u0000",
            "set a = 1\tdfu",
            "feature GPS\u001bmsc",
        ]) {
            expect(isSettingCommand(c), JSON.stringify(c)).toBe(false);
        }
        expect(forbiddenWrite([{ cli: "set small_angle = 25\nmotor 0 1100" }], MSPCodes)).toBeTruthy();
        expect(forbiddenCommands(["set a = 1", "set b = 2\nflash_erase"])).toEqual(["set b = 2\nflash_erase"]);
    });
});
