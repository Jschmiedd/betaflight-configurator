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

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import MSPCodes from "../../../src/js/msp/MSPCodes";
import {
    OfflineBoard,
    emptyRecording,
    writeCodes,
    type CodeTable,
    type Recording,
} from "../../../src/js/offline/board";
import { profileSections, restoreCommands } from "../../../src/js/offline/profiles";
import { verifySent } from "../../../src/js/offline/writeGuard";

function cliLines(rec: Recording): string[] {
    return rec.writes.map((w) => ("cli" in w ? w.cli : ""));
}

function recording(withProfiles = true): Recording {
    const rec = emptyRecording();
    if (withProfiles) {
        rec.board = { pidProfile: 1, rateProfile: 2 };
    }
    rec.cli["dump all"] = [
        "set craft_name = BLACK",
        "profile 0",
        "set p_roll = 40",
        "profile 1",
        "set p_roll = 45",
        "profile 2",
        "set p_roll = 46",
        "profile 3",
        "set p_roll = 48",
        "rateprofile 0",
        "set roll_rc_rate = 170",
        "rateprofile 1",
        "set roll_rc_rate = 175",
        "rateprofile 2",
        "set roll_rc_rate = 180",
        "profile 1",
        "rateprofile 2",
    ];
    // what the tabs read: the active profile (1)
    rec.cli["get p_roll"] = ["p_roll = 45", "Allowed range: 0 - 250"];
    rec.cli["get craft_name"] = ["craft_name = BLACK"];
    return rec;
}

const board = (rec: Recording) => new OfflineBoard(rec, writeCodes(MSPCodes as unknown as CodeTable));

describe("offline board: settings of every profile", () => {
    it("keeps 'profile 3' for sending, and the next settings go to that profile", () => {
        const rec = recording();
        const b = board(rec);
        expect(b.cli("profile 3")[0]).toBe("# profile 3");
        expect(b.cli("get p_roll")[0]).toBe("p_roll = 48");
        b.cli("set p_roll = 55");
        expect(b.cli("get p_roll")[0]).toBe("p_roll = 55");
        expect(cliLines(rec)).toEqual(["profile 3", "set p_roll = 55"]);
    });

    it("the tabs (active profile) do not show a value written to another profile", () => {
        const rec = recording();
        const b = board(rec);
        b.cli("profile 3");
        b.cli("set p_roll = 55");
        expect(rec.cli["get p_roll"][0]).toBe("p_roll = 45");
        b.cli("profile 1");
        expect(b.cli("get p_roll")[0]).toBe("p_roll = 45");
        b.cli("set p_roll = 47");
        expect(rec.cli["get p_roll"][0]).toBe("p_roll = 47");
    });

    it("a general setting stays general after a profile selection", () => {
        const rec = recording();
        const b = board(rec);
        b.cli("profile 3");
        b.cli("set craft_name = HORNET");
        expect(rec.cli["get craft_name"][0]).toBe("craft_name = HORNET");
    });

    it("refuses a missing profile, and any selection when the harvest has no active profiles", () => {
        const rec = recording();
        expect(board(rec).cli("profile 4")[0]).toMatch(/no such profile \(0 to 3\)/);
        expect(rec.writes).toEqual([]);
        const old = recording(false);
        expect(board(old).cli("profile 3")[0]).toMatch(/not possible offline/);
        expect(old.writes).toEqual([]);
    });

    it("sending selects the harvested active profiles again at the end", () => {
        const rec = recording();
        const b = board(rec);
        b.cli("profile 3");
        b.cli("set p_roll = 55");
        b.cli("rateprofile 0");
        b.cli("set roll_rc_rate = 150");
        expect(restoreCommands(rec, rec.writes)).toEqual([{ cli: "profile 1" }, { cli: "rateprofile 2" }]);
        expect(restoreCommands(recording(), [])).toEqual([]);
    });

    it("as many profiles as the board has (6 when the firmware has 6)", () => {
        const rec = recording();
        rec.cli["dump all"].push("profile 4", "set p_roll = 50", "profile 5", "set p_roll = 52", "profile 1");
        const b = board(rec);
        expect(b.cli("profile 5")[0]).toBe("# profile 5");
        expect(b.cli("get p_roll")[0]).toBe("p_roll = 52");
        expect(b.cli("profile 6")[0]).toMatch(/no such profile \(0 to 5\)/);
    });
});

describe("offline board: dump all in the real firmware order (Betaflight 2026.6.2)", () => {
    const dump = readFileSync(path.resolve(__dirname, "fixtures/betaflight_2026.6.2_dump_all.txt"), "utf8").split("\n");

    const realRecording = (): Recording => {
        const rec = emptyRecording();
        rec.board = { pidProfile: 0, rateProfile: 0 };
        rec.cli["dump all"] = [...dump];
        rec.cli["get vbat_min_cell_voltage"] = ["vbat_min_cell_voltage = 330"];
        rec.cli["get p_roll"] = ["p_roll = 45"];
        return rec;
    };

    it("battery profile settings are neither PID nor rates", () => {
        const { scope, values } = profileSections(realRecording());
        expect(scope.vbat_min_cell_voltage).toBeUndefined();
        expect(scope.p_roll).toBe("profile");
        expect(scope.roll_rc_rate).toBe("rateprofile");
        expect(Object.keys(values).filter((k) => k.startsWith("profile "))).toHaveLength(4);
        expect(values["rateprofile 3"].vbat_min_cell_voltage).toBeUndefined();
    });

    it("after 'rateprofile 2' (not the active one), a battery setting changes what the tab reads", () => {
        const rec = realRecording();
        const b = board(rec);
        b.cli("rateprofile 2");
        b.cli("set vbat_min_cell_voltage = 340");
        expect(rec.cli["get vbat_min_cell_voltage"][0]).toBe("vbat_min_cell_voltage = 340");
    });

    it("profile 3 tuned offline is read back after sending in the 'profile 3' section", async () => {
        const rec = realRecording();
        const b = board(rec);
        b.cli("profile 3");
        b.cli("set p_roll = 77");
        const commands = [...rec.writes, ...restoreCommands(rec, rec.writes)].map((w) => ("cli" in w ? w.cli : ""));
        expect(commands).toEqual(["profile 3", "set p_roll = 77", "profile 0"]);
        const at = dump.indexOf("profile 3");
        const end = dump.indexOf("profile 0", at);
        const after = dump.map((l, i) => (i > at && i < end && l.startsWith("set p_roll = ") ? "set p_roll = 77" : l));
        expect(await verifySent(commands, after, async () => [])).toMatchObject({
            checked: 1,
            mismatches: [],
            unchecked: 0,
        });
    });
});
