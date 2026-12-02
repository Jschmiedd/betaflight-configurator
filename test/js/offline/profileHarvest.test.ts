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
import {
    OfflineBoard,
    codeNames,
    emptyRecording,
    key,
    writeCodes,
    type CodeTable,
    type Recording,
} from "../../../src/js/offline/board";
import { FrameReader, fromHex, hex } from "../../../src/js/offline/frames";
import { harvestProfiles, profileKeys, type ProfileIo } from "../../../src/js/offline/profileHarvest";
import { pidProfileOfWrites, restoreCommands } from "../../../src/js/offline/profiles";
import { forbiddenWrite } from "../../../src/js/offline/safety";
import { pidMspRisky, riskyChanges } from "../../../src/js/offline/writeGuard";

const TABLE = MSPCodes as unknown as CodeTable;
const NAMES = codeNames(TABLE);
const C = MSPCodes;
const PID_ACTIVE = "2d5000";
const PID_P2 = "325000";
const RC_ACTIVE = "07";
const RC_R3 = "09";
const STATUS_EX = "00".repeat(16);
const FILTER = key(C.MSP_FILTER_CONFIG, "");

function recording(): Recording {
    const rec = emptyRecording();
    rec.board = { pidProfile: 0, rateProfile: 0 };
    rec.msp[key(C.MSP_PID, "")] = PID_ACTIVE;
    rec.msp[key(C.MSP_RC_TUNING, "")] = RC_ACTIVE;
    rec.msp[key(C.MSP_STATUS_EX, "")] = STATUS_EX;
    rec.msp[key(C.MSP_STATUS, "")] = STATUS_EX.slice(0, 22);
    rec.profiles = {
        count: { pid: 4, rate: 4 },
        pid: { 1: {}, 2: { [key(C.MSP_PID, "")]: PID_P2 }, 3: {} },
        rate: { 1: {}, 2: {}, 3: { [key(C.MSP_RC_TUNING, "")]: RC_R3 } },
    };
    return rec;
}

function board(rec: Recording): OfflineBoard {
    return new OfflineBoard(rec, writeCodes(TABLE));
}

/** Sends an MSP v1 request to the offline board: the reply payload (hex) and its error flag. */
function ask(b: OfflineBoard, code: number, payload: number[] = []): { payload: string; error: boolean } {
    const { reply } = b.msp({ type: "msp", version: 1, code, payload: Uint8Array.from(payload) });
    const [m] = new FrameReader("response").feed(reply);
    if (m.type !== "msp") {
        throw new Error("not an MSP reply");
    }
    return { payload: hex(m.payload), error: Boolean(m.error) };
}

function writtenOrder(rec: Recording): (string | number)[] {
    return rec.writes.map((w) => {
        if ("cli" in w) {
            return w.cli;
        }
        return w.code;
    });
}

describe("offline board: profiles in the PID tab", () => {
    it("selecting PID profile 2 shows its harvested values and keeps 'profile 2' for sending", () => {
        const rec = recording();
        const b = board(rec);
        expect(ask(b, C.MSP_PID).payload).toBe(PID_ACTIVE);
        expect(ask(b, C.MSP_SELECT_SETTING, [2]).error).toBe(false);
        expect(ask(b, C.MSP_PID).payload).toBe(PID_P2);
        // the board status says "profile 2", otherwise the tab goes back to the active profile by itself
        expect(ask(b, C.MSP_STATUS_EX).payload.slice(20, 22)).toBe("02");
        expect(ask(b, C.MSP_STATUS).payload.slice(20, 22)).toBe("02");
        expect(rec.writes).toEqual([{ cli: "profile 2" }]);
    });

    it("MSP_STATUS keeps its byte 14 (gyro cycle time): only MSP_STATUS_EX carries the rate profile there", () => {
        const rec = recording();
        const status = `${"00".repeat(14)}ab00`;
        rec.msp[key(C.MSP_STATUS, "")] = status;
        const b = board(rec);
        ask(b, C.MSP_SELECT_SETTING, [3 | 0x80]);
        expect(ask(b, C.MSP_STATUS).payload).toBe(status);
        expect(ask(b, C.MSP_STATUS_EX).payload.slice(28, 30)).toBe("03");
    });

    it("rate profile 3 (high bit), apart from the PID profile", () => {
        const rec = recording();
        const b = board(rec);
        ask(b, C.MSP_SELECT_SETTING, [3 | 0x80]);
        expect(ask(b, C.MSP_RC_TUNING).payload).toBe(RC_R3);
        expect(ask(b, C.MSP_PID).payload).toBe(PID_ACTIVE);
        expect(ask(b, C.MSP_STATUS_EX).payload.slice(28, 30)).toBe("03");
        expect(rec.writes).toEqual([{ cli: "rateprofile 3" }]);
    });

    it("a write on profile 2 changes profile 2, not the active one; sending never uses MSP_SELECT_SETTING", () => {
        const rec = recording();
        const b = board(rec);
        ask(b, C.MSP_SELECT_SETTING, [2]);
        expect(ask(b, C.MSP_SET_PID, [55, 0x50, 0]).error).toBe(false);
        expect(ask(b, C.MSP_PID).payload).toBe("375000");
        ask(b, C.MSP_SELECT_SETTING, [0]);
        expect(ask(b, C.MSP_PID).payload).toBe(PID_ACTIVE);
        expect(writtenOrder(rec)).toEqual(["profile 2", C.MSP_SET_PID, "profile 0"]);
        const all = [...rec.writes, ...restoreCommands(rec, rec.writes)];
        expect(forbiddenWrite(all, TABLE)).toBeFalsy();
        expect(all.at(-1)).toEqual({ cli: "profile 0" });
    });

    it("refused: a missing profile, a battery profile, or a harvest without the other profiles", () => {
        const rec = recording();
        expect(ask(board(rec), C.MSP_SELECT_SETTING, [4]).error).toBe(true);
        expect(ask(board(rec), C.MSP_SELECT_SETTING, [1 | 0x40]).error).toBe(true);
        delete rec.profiles;
        expect(ask(board(rec), C.MSP_SELECT_SETTING, [2]).error).toBe(true);
        expect(rec.writes).toEqual([]);
    });

    it("copying and resetting a profile stay refused", () => {
        const b = board(recording());
        expect(ask(b, C.MSP_COPY_PROFILE, [0, 0, 1]).error).toBe(true);
        expect(ask(b, C.MSP_SET_RESET_CURR_PID).error).toBe(true);
    });

    it("a gyro filter changed on profile 2 is seen on every profile; the D-term filter stays in its profile", () => {
        const rec = recording();
        // byte 0: gyro lowpass (common); bytes 1-2: D-term lowpass (profile)
        rec.msp[FILTER] = `649600${"00".repeat(46)}`;
        rec.profiles!.pid[2][FILTER] = `64c800${"00".repeat(46)}`;
        const b = board(rec);
        ask(b, C.MSP_SELECT_SETTING, [2]);
        expect(ask(b, C.MSP_SET_FILTER_CONFIG, [...fromHex(`78c800${"00".repeat(46)}`)]).error).toBe(false);
        expect(ask(b, C.MSP_FILTER_CONFIG).payload.slice(0, 6)).toBe("78c800");
        ask(b, C.MSP_SELECT_SETTING, [0]);
        expect(ask(b, C.MSP_FILTER_CONFIG).payload.slice(0, 6)).toBe("789600");
        // then a filter write on the active profile does not bring the old gyro value back on profile 2
        ask(b, C.MSP_SET_FILTER_CONFIG, [...fromHex(`829600${"00".repeat(46)}`)]);
        ask(b, C.MSP_SELECT_SETTING, [2]);
        expect(ask(b, C.MSP_FILTER_CONFIG).payload.slice(0, 6)).toBe("82c800");
    });
});

/** A board that selects what it is asked (or, armed, keeps its PID profile), and records each selection. */
function boardIo(read: ProfileIo["read"], armed = false) {
    const selected: number[] = [];
    const shown = { pid: 0, rate: 0 };
    const io: ProfileIo = {
        select: async (v) => {
            selected.push(v);
            if (v & 0x80) {
                shown.rate = v & ~0x80;
            } else if (!armed) {
                shown.pid = v;
            }
        },
        shown: async () => ({ ...shown }),
        read,
    };
    return { io, selected };
}

describe("offline board: harvest of the profiles that are not active", () => {
    it("reads each profile, then selects the active profiles again, even after an error", async () => {
        const rec = recording();
        const { io, selected } = boardIo(async (code) => `${code}-${selected.at(-1)}`);
        const out = await harvestProfiles({
            msp: rec.msp,
            names: NAMES,
            active: { pid: 1, rate: 0 },
            counts: { pid: 3, rate: 2 },
            io,
        });
        expect(Object.keys(out.pid)).toEqual(["0", "2"]);
        expect(out.pid[2][key(C.MSP_PID, "")]).toBe(`${C.MSP_PID}-2`);
        expect(out.rate[1][key(C.MSP_RC_TUNING, "")]).toBe(`${C.MSP_RC_TUNING}-${1 | 0x80}`);
        expect(selected.slice(-2)).toEqual([1, 0 | 0x80]);

        const failing = boardIo(async () => {
            throw new Error("link lost");
        });
        await expect(
            harvestProfiles({
                msp: rec.msp,
                names: NAMES,
                active: { pid: 1, rate: 2 },
                counts: { pid: 3, rate: 3 },
                io: failing.io,
            }),
        ).rejects.toThrow("link lost");
        expect(failing.selected.slice(-2)).toEqual([1, 2 | 0x80]);
    });

    it("stops when the board ignores a PID profile selection (armed), and selects the active profiles again", async () => {
        const rec = recording();
        const armed = boardIo(async () => "00", true);
        await expect(
            harvestProfiles({
                msp: rec.msp,
                names: NAMES,
                active: { pid: 0, rate: 0 },
                counts: { pid: 4, rate: 4 },
                io: armed.io,
            }),
        ).rejects.toThrow("did not select profile 1");
        expect(armed.selected).toEqual([1, 0, 0 | 0x80]);
    });

    it("leaves out a profile whose read was refused, and the tab cannot select it", async () => {
        const rec = recording();
        const { io, selected } = boardIo(async () => {
            if (selected.at(-1) === 2) {
                return null;
            }
            return "00";
        });
        const out = await harvestProfiles({
            msp: rec.msp,
            names: NAMES,
            active: { pid: 0, rate: 0 },
            counts: { pid: 4, rate: 4 },
            io,
        });
        expect(Object.keys(out.pid)).toEqual(["1", "3"]);
        rec.profiles = out;
        const b = board(rec);
        expect(ask(b, C.MSP_SELECT_SETTING, [2]).error).toBe(true);
        expect(ask(b, C.MSP_SELECT_SETTING, [3]).error).toBe(false);
        expect(ask(b, C.MSP_SELECT_SETTING, [0]).error).toBe(false);
    });

    it("only the reads that depend on the profile are read again", () => {
        const rec = recording();
        rec.msp[key(C.MSP2_GET_TEXT, "03")] = "00";
        rec.msp[key(C.MSP2_GET_TEXT, "02")] = "00";
        expect(profileKeys(rec.msp, NAMES, "pid").sort()).toEqual(
            [key(C.MSP_PID, ""), key(C.MSP2_GET_TEXT, "03")].sort(),
        );
        expect(profileKeys(rec.msp, NAMES, "rate")).toEqual([key(C.MSP_RC_TUNING, "")]);
    });
});

describe("offline board: large PID changes compared within their own profile", () => {
    // backup of the real board: active profile 0 with P = 45 (default), profile 2 with P = 100
    const backup = [
        "profile 0",
        "profile 1",
        "profile 2",
        "set p_roll = 100",
        "profile 3",
        "rateprofile 0",
        "profile 0",
    ];

    it("CLI: after 'profile 2', P = 110 is compared with the P of profile 2", () => {
        expect(riskyChanges(["profile 2", "set p_roll = 110"], backup, 0)).toEqual([]);
        expect(riskyChanges(["profile 2", "set p_roll = 200"], backup, 0)).toHaveLength(1);
        expect(riskyChanges(["set p_roll = 110"], backup, 0)).toHaveLength(1);
        // active profile read from the backup when it is not given
        expect(riskyChanges(["profile 2", "set p_roll = 110"], backup)).toEqual([]);
    });

    it("PID tab (MSP_SET_PID): compared with the profile of the write", () => {
        const pid = (p: number) => [p, 80, 30, 47, 84, 34, 45, 80, 0];
        expect(pidMspRisky(pid(110), backup, 2)).toEqual([]);
        expect(pidMspRisky(pid(200), backup, 2)).toHaveLength(1);
        expect(pidMspRisky(pid(110), backup, 0)).toHaveLength(1);
    });

    it("each write is sent to the PID profile selected before it", () => {
        const pid = { code: C.MSP_SET_PID, payload: "6e5000" };
        const writes = [{ cli: "set p_roll = 50" }, { cli: "rateprofile 3" }, { cli: "profile 2" }, pid];
        expect(pidProfileOfWrites(writes, 0)).toEqual([0, 0, 2, 2]);
        expect(pidProfileOfWrites([pid], null)).toEqual([null]);
    });
});
