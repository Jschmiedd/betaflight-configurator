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
import { createPinia, setActivePinia } from "pinia";
import MSP, { type MspFrame } from "../../../src/js/msp";
import MSPCodes from "../../../src/js/msp/MSPCodes";
import {
    FrameReader,
    encodeCli,
    encodeResponse,
    hex,
    type CliResponse,
    type FrameMessage,
    type MspMessage,
} from "../../../src/js/offline/frames";
import {
    FORMAT,
    OfflineBoard,
    Recorder,
    emptyRecording,
    key,
    writeCodes,
    type Recording,
} from "../../../src/js/offline/board";
import { parseBoardFile } from "../../../src/js/offline/store";
import { applyCliSet, applyWrite, type ReplyRecord } from "../../../src/js/offline/writes";

const u8 = (b: ArrayLike<number> | ArrayBuffer) => new Uint8Array(b as ArrayLike<number>);
const msp = (m: FrameMessage) => m as MspMessage;
const cliReply = (m: FrameMessage) => m as CliResponse;

describe("offline board: frames", () => {
    it("reads the requests the app sends (MSP v1, v2, CLI)", () => {
        const r = new FrameReader("request");
        const v1 = u8(MSP.encode_message_v1(MSPCodes.MSP_PID, [1, 2]));
        const v2 = u8(MSP.encode_message_v2(MSPCodes.MSP2_COMMON_SERIAL_CONFIG, []));
        const cli = u8(MSP.encode_message_cli("get motor_poles"));
        // in pieces, as on a real port
        const all = [...v1, ...v2, ...cli];
        const out = [...r.feed(all.slice(0, 3)), ...r.feed(all.slice(3))];
        expect(out).toEqual([
            { type: "msp", version: 1, code: MSPCodes.MSP_PID, payload: u8([1, 2]) },
            { type: "msp", version: 2, code: MSPCodes.MSP2_COMMON_SERIAL_CONFIG, payload: u8([]) },
            { type: "cli", command: "get motor_poles" },
        ]);
    });

    it("writes replies the app's own decoder accepts (v1, jumbo, v2, error, CLI)", () => {
        setActivePinia(createPinia());
        const big = u8(Array.from({ length: 300 }, (_, i) => i & 0xff));
        const cases: [1 | 2, number, Uint8Array, boolean][] = [
            [1, MSPCodes.MSP_PID, u8([9, 8, 7]), false],
            [1, MSPCodes.MSP_BOXNAMES, big, false],
            [2, MSPCodes.MSP2_COMMON_SERIAL_CONFIG, big, false],
            [1, MSPCodes.MSP_GPS_CONFIG, u8([]), true],
        ];
        for (const [version, code, payload, error] of cases) {
            const r = new FrameReader("response");
            expect(r.feed(encodeResponse(version, code, payload, error))).toEqual([
                { type: "msp", version, code, payload, error },
            ]);
        }
        expect(new FrameReader("response").feed(encodeCli(["motor_poles = 14", "Allowed range: 4 - 255"]))).toEqual([
            { type: "cli", lines: ["motor_poles = 14", "Allowed range: 4 - 255"] },
        ]);
        // the app's decoder: same code, same payload, no checksum error
        const seen: { code: number; n: number; crc: boolean; u: number }[] = [];
        MSP.clearListeners();
        MSP.listen((m: MspFrame) =>
            seen.push({ code: m.code, n: m.dataView.byteLength, crc: m.crcError, u: m.unsupported }),
        );
        MSP.read({ data: encodeResponse(1, MSPCodes.MSP_BOXNAMES, big) });
        MSP.read({ data: encodeResponse(2, MSPCodes.MSP2_COMMON_SERIAL_CONFIG, u8([1, 2, 3])) });
        MSP.read({ data: encodeResponse(1, MSPCodes.MSP_GPS_CONFIG, u8([]), true) });
        MSP.clearListeners();
        expect(seen).toEqual([
            { code: MSPCodes.MSP_BOXNAMES, n: 300, crc: false, u: 0 },
            { code: MSPCodes.MSP2_COMMON_SERIAL_CONFIG, n: 3, crc: false, u: 0 },
            { code: MSPCodes.MSP_GPS_CONFIG, n: 0, crc: false, u: 1 },
        ]);
    });
});

describe("offline board: harvest and replay", () => {
    function harvested(): Recording {
        const rec = new Recorder();
        rec.sent(u8(MSP.encode_message_v1(MSPCodes.MSP_PID, [])));
        rec.received(encodeResponse(1, MSPCodes.MSP_PID, u8([45, 80, 30])));
        rec.sent(u8(MSP.encode_message_v2(MSPCodes.MSP2_GET_TEXT, [1])));
        rec.received(encodeResponse(2, MSPCodes.MSP2_GET_TEXT, u8([3, 65, 66, 67])));
        rec.sent(u8(MSP.encode_message_v1(MSPCodes.MSP_GPS_CONFIG, [])));
        rec.received(encodeResponse(1, MSPCodes.MSP_GPS_CONFIG, u8([]), true));
        rec.sent(u8(MSP.encode_message_cli("get motor_poles")));
        rec.received(encodeCli(["motor_poles = 14"]));
        return rec.data;
    }

    it("keeps each answer with its request", () => {
        const d = harvested();
        expect(d.msp[key(MSPCodes.MSP_PID, "")]).toBe("2d501e");
        expect(d.msp[key(MSPCodes.MSP2_GET_TEXT, "01")]).toBe("03414243");
        expect(d.unsupported[key(MSPCodes.MSP_GPS_CONFIG, "")]).toBe(true);
        expect(d.cli["get motor_poles"]).toEqual(["motor_poles = 14"]);
    });

    it("answers like the board, keeps writes, never runs live commands", () => {
        const board = new OfflineBoard(harvested(), writeCodes(MSPCodes));
        const resp = new FrameReader("response");
        const ask = (bytes: ArrayBuffer) => {
            const { replies, events } = board.handle(u8(bytes));
            return { out: replies.flatMap((x) => resp.feed(x)), events };
        };
        expect(msp(ask(MSP.encode_message_v1(MSPCodes.MSP_PID, [])).out[0]).payload).toEqual(u8([45, 80, 30]));
        expect(hex(msp(ask(MSP.encode_message_v2(MSPCodes.MSP2_GET_TEXT, [1])).out[0]).payload)).toBe("03414243");
        expect(msp(ask(MSP.encode_message_v1(MSPCodes.MSP_GPS_CONFIG, [])).out[0]).error).toBe(true);
        // never harvested
        expect(msp(ask(MSP.encode_message_v1(MSPCodes.MSP_RAW_GPS, [])).out[0]).error).toBe(true);
        expect(cliReply(ask(MSP.encode_message_cli("get motor_poles")).out[0]).lines).toEqual(["motor_poles = 14"]);
        // write: kept, empty reply
        const w = ask(MSP.encode_message_v1(MSPCodes.MSP_SET_PID, [50, 80, 30]));
        expect(w.out[0]).toMatchObject({ code: MSPCodes.MSP_SET_PID, error: false });
        ask(MSP.encode_message_cli("set motor_poles = 12"));
        // immediate commands: never kept
        ask(MSP.encode_message_v1(MSPCodes.MSP_SET_MOTOR, [0, 0]));
        expect(ask(MSP.encode_message_v1(MSPCodes.MSP_EEPROM_WRITE, [])).events).toEqual(["save"]);
        expect(ask(MSP.encode_message_v1(MSPCodes.MSP_REBOOT, [0])).events).toEqual(["reboot"]);
        expect(cliReply(ask(MSP.encode_message_cli("defaults")).out[0]).lines[0]).toMatch(/not possible offline/);
        expect(cliReply(ask(MSP.encode_message_cli("profile 2")).out[0]).lines[0]).toMatch(/not possible offline/);
        // function the harvested board lacks (read refused): the write is refused too, never kept
        expect(msp(ask(MSP.encode_message_v1(MSPCodes.MSP_SET_GPS_CONFIG, [1, 0, 1, 1])).out[0]).error).toBe(true);
        // profile switch: refused offline
        expect(msp(ask(MSP.encode_message_v1(MSPCodes.MSP_SELECT_SETTING, [1])).out[0]).error).toBe(true);
        expect(board.rec.writes).toEqual([
            { code: MSPCodes.MSP_SET_PID, payload: "32501e" },
            { cli: "set motor_poles = 12" },
        ]);
    });

    it("raw text CLI tab: enters, answers from the harvest, keeps settings, leaves without rebooting", () => {
        const board = new OfflineBoard(harvested(), writeCodes(MSPCodes));
        const text = (s: string) =>
            board.handle(new TextEncoder().encode(s)).replies.map((r) => new TextDecoder().decode(r));
        expect(text("#")[0]).toMatch(/Entering CLI Mode \(offline board/);
        expect(text("get motor_poles\n")[0]).toBe("\r\nmotor_poles = 14\r\n# ");
        expect(text("set motor_poles = 12\n")[0]).toBe("\r\n# set motor_poles = 12\r\n# ");
        expect(text("exit\n")[0]).toMatch(/Leaving CLI mode/);
        expect(board.rec.writes).toEqual([{ cli: "set motor_poles = 12" }]);
    });

    it("board file: own format only", () => {
        expect(parseBoardFile(JSON.stringify(emptyRecording())).format).toBe(FORMAT);
        expect(() => parseBoardFile("{")).toThrow(/unreadable/);
        const badCommands = { ...emptyRecording(), simulated: { commands: "set p_roll = 50" } };
        expect(() => parseBoardFile(JSON.stringify(badCommands), MSPCodes)).toThrow(/refused/);
        expect(() => parseBoardFile('{"format":"trueglide-drone"}')).toThrow(/not a Betaflight offline board file/);
    });

    it("board file without refused reads or CLI answers: opens as an empty harvest, and the board answers", () => {
        const file = { format: FORMAT, version: 1, board: {}, msp: { [key(MSPCodes.MSP_PID, "")]: "2d501e" } };
        const rec = parseBoardFile(JSON.stringify(file), MSPCodes);
        expect(rec.unsupported).toEqual({});
        expect(rec.cli).toEqual({});
        expect(rec.writes).toEqual([]);
        const board = new OfflineBoard(rec, writeCodes(MSPCodes));
        expect(() => board.handle(u8(MSP.encode_message_v1(MSPCodes.MSP_SET_PID, [50, 80, 30])))).not.toThrow();
        expect(() => board.handle(u8(MSP.encode_message_cli("get motor_poles")))).not.toThrow();
    });

    it("board file with damaged CLI answers or refused reads: refused when opened", () => {
        const damagedCli = { ...emptyRecording(), cli: { "get motor_poles": "motor_poles = 14" } };
        const damagedUnsupported = { ...emptyRecording(), unsupported: ["x"] };
        expect(() => parseBoardFile(JSON.stringify(damagedCli))).toThrow(/refused/);
        expect(() => parseBoardFile(JSON.stringify(damagedUnsupported))).toThrow(/refused/);
    });
});

describe("offline board: writes read back like the firmware", () => {
    const rec = (): ReplyRecord => ({
        msp: {
            [key(MSPCodes.MSP_PID, "")]: "2d501e2f5422",
            [key(MSPCodes.MSP_BLACKBOX_CONFIG, "")]: "0100010408000200000000",
            [key(MSPCodes.MSP_SENSOR_ALIGNMENT, "")]: "0000000101000000000000",
            [key(MSPCodes.MSP_MOTOR_CONFIG, "")]: "0000d007e803040e0000",
            [key(MSPCodes.MSP_FEATURE_CONFIG, "")]: "00000000",
            [key(MSPCodes.MSP_RC_DEADBAND, "")]: "00000000",
            [key(MSPCodes.MSP_MODE_RANGES, "")]: "00000000" + "00000000",
            [key(MSPCodes.MSP_MODE_RANGES_EXTRA, "")]: "02" + "000000" + "000000",
            [key(MSPCodes.MSP_RXFAIL_CONFIG, "")]: "00dc05" + "00dc05",
            [key(MSPCodes.MSP2_GET_TEXT, "02")]: "0200",
            [key(MSPCodes.MSP_NAME, "")]: "",
        },
        cli: { "get power_guard": ["power_guard_esc_temp = 0", "Allowed range: 0 - 150", ""] },
    });
    const names = writeCodes(MSPCodes).names;
    const w = (r: ReplyRecord, code: number, bytes: number[]) => applyWrite(r, names, code, Uint8Array.from(bytes));

    it("same layout: the read gives back what was written, longer reads keep their extra fields", () => {
        const r = rec();
        expect(w(r, MSPCodes.MSP_SET_RC_DEADBAND, [5, 0, 0, 0])).toBe(true);
        expect(r.msp[key(MSPCodes.MSP_RC_DEADBAND, "")]).toBe("05000000");
        expect(w(r, MSPCodes.MSP_SET_PID, [50, 80, 30, 47, 84, 34, 0, 0, 0, 0, 0, 0])).toBe(true);
        expect(r.msp[key(MSPCodes.MSP_PID, "")]).toBe("32501e2f5422");
        expect(w(r, MSPCodes.MSP_SET_BLACKBOX_CONFIG, [2, 1, 4, 8, 0, 2, 0, 0, 0, 0])).toBe(true);
        expect(r.msp[key(MSPCodes.MSP_BLACKBOX_CONFIG, "")]).toBe("0102010408000200000000");
    });

    it("fields the firmware ignores or computes stay as they were", () => {
        const r = rec();
        // gyro alignment (bytes 0-1) ignored; gyro mask and compass kept
        w(r, MSPCodes.MSP_SET_SENSOR_ALIGNMENT, [3, 3, 2, 1, 0, 0, 0, 0, 0, 0]);
        expect(r.msp[key(MSPCodes.MSP_SENSOR_ALIGNMENT, "")]).toBe("0000020101000000000000");
        // minthrottle ignored, motor count read-only; poles and telemetry kept
        w(r, MSPCodes.MSP_SET_MOTOR_CONFIG, [0x26, 0x04, 0xd0, 0x07, 0xe8, 0x03, 12, 1]);
        expect(r.msp[key(MSPCodes.MSP_MOTOR_CONFIG, "")]).toBe("0000d007e803040c0100");
        // ESC_SENSOR (bit 27): also shows in the motor read
        w(r, MSPCodes.MSP_SET_FEATURE_CONFIG, [0, 0, 0, 0x08]);
        expect(r.msp[key(MSPCodes.MSP_MOTOR_CONFIG, "")].slice(-2)).toBe("01");
    });

    it("indexed writes (modes, failsafe channels) and names", () => {
        const r = rec();
        w(r, MSPCodes.MSP_SET_MODE_RANGE, [1, 0, 1, 10, 20, 1, 0]);
        expect(r.msp[key(MSPCodes.MSP_MODE_RANGES, "")]).toBe("00000000" + "00010a14");
        expect(r.msp[key(MSPCodes.MSP_MODE_RANGES_EXTRA, "")]).toBe("02000000000100");
        // channel fallback: rounded to the firmware's step of 25 (1510 -> 1500)
        w(r, MSPCodes.MSP_SET_RXFAIL_CONFIG, [1, 2, 0xe6, 0x05]);
        expect(r.msp[key(MSPCodes.MSP_RXFAIL_CONFIG, "")]).toBe("00dc05" + "02dc05");
        w(r, MSPCodes.MSP2_SET_TEXT, [2, 3, 65, 66, 67]);
        expect(r.msp[key(MSPCodes.MSP2_GET_TEXT, "02")]).toBe("0203414243");
        expect(r.msp[key(MSPCodes.MSP_NAME, "")]).toBe("414243");
        // never harvested: reported
        expect(w(r, MSPCodes.MSP_SET_VTX_CONFIG, [1, 2])).toBe(false);
    });

    it("voltage and current meters: the meter with the written id is changed", () => {
        const r = rec();
        // 2 voltage meters (id 10 and 50), 1 current meter (id 10, scale 400, offset 0)
        r.msp[key(MSPCodes.MSP_VOLTAGE_METER_CONFIG, "")] = `02${"050a016e0a01"}${"053201000000"}`;
        r.msp[key(MSPCodes.MSP_CURRENT_METER_CONFIG, "")] = `01${"060a01900100"}00`;
        expect(w(r, MSPCodes.MSP_SET_VOLTAGE_METER_CONFIG, [10, 120, 11, 2])).toBe(true);
        expect(r.msp[key(MSPCodes.MSP_VOLTAGE_METER_CONFIG, "")]).toBe("02" + "050a01780b02" + "053201000000");
        expect(w(r, MSPCodes.MSP_SET_CURRENT_METER_CONFIG, [10, 0x2c, 0x01, 0x05, 0x00])).toBe(true);
        expect(r.msp[key(MSPCodes.MSP_CURRENT_METER_CONFIG, "")]).toBe("01" + "060a012c0105" + "00");
        // meter not in the read: reported, nothing changed
        expect(w(r, MSPCodes.MSP_SET_CURRENT_METER_CONFIG, [60, 1, 0, 0, 0])).toBe(false);
        expect(r.msp[key(MSPCodes.MSP_CURRENT_METER_CONFIG, "")]).toBe("01" + "060a012c0105" + "00");
    });

    it("a write longer than its read is reported as not read back", () => {
        const r = rec();
        expect(w(r, MSPCodes.MSP_SET_RC_DEADBAND, [5, 0, 0, 0, 9, 9])).toBe(false);
        expect(r.msp[key(MSPCodes.MSP_RC_DEADBAND, "")]).toBe("00000000");
    });

    it("CLI set: same lines as the firmware, « Default value » only when changed", () => {
        const r = rec();
        applyCliSet(r, "set power_guard_esc_temp = 95");
        expect(r.cli["get power_guard"]).toEqual([
            "power_guard_esc_temp = 95",
            "Allowed range: 0 - 150",
            "Default value: 0",
            "",
        ]);
        applyCliSet(r, "set power_guard_esc_temp = 0");
        expect(r.cli["get power_guard"]).toEqual(["power_guard_esc_temp = 0", "Allowed range: 0 - 150", ""]);
    });
});
