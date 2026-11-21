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
import { hex } from "../../../src/js/offline/frames";
import {
    FUNCTION as F,
    parseSerialConfig,
    recordingSerialProblem,
    serialPortsProblem,
} from "../../../src/js/offline/serialRules";

const CRSF = 9;
const SBUS = 2;
const USB = { identifier: 20, mask: F.MSP };

describe("offline board: ports judged as the firmware does (isSerialConfigValid)", () => {
    it("accepts a normal configuration (USB with MSP, CRSF receiver on UART2)", () => {
        expect(serialPortsProblem([USB, { identifier: 52, mask: F.RX_SERIAL }], CRSF)).toBe(null);
    });

    it("refuses a USB port without MSP", () => {
        expect(
            serialPortsProblem(
                [
                    { identifier: 20, mask: 0 },
                    { identifier: 51, mask: F.MSP },
                ],
                CRSF,
            ),
        ).toMatch(/USB/);
    });

    it("refuses two functions that do not share (GPS and receiver on the same port)", () => {
        expect(serialPortsProblem([USB, { identifier: 53, mask: F.GPS | F.RX_SERIAL }], CRSF)).toMatch(/UART3/);
    });

    it("accepts MSP shared with blackbox or a telemetry", () => {
        expect(serialPortsProblem([USB, { identifier: 51, mask: F.MSP | F.BLACKBOX }], CRSF)).toBe(null);
        expect(serialPortsProblem([USB, { identifier: 51, mask: F.MSP | F.TELEMETRY_SMARTPORT }], CRSF)).toBe(null);
    });

    it("receiver and FrSky telemetry: only with a receiver that allows it (SBUS yes, CRSF no)", () => {
        const port = { identifier: 52, mask: F.RX_SERIAL | F.TELEMETRY_FRSKY_HUB };
        expect(serialPortsProblem([USB, port], SBUS)).toBe(null);
        expect(serialPortsProblem([USB, port], CRSF)).not.toBe(null);
    });

    it("refuses a VTX (MSP) alone, and MSP on more than 3 ports", () => {
        expect(serialPortsProblem([USB, { identifier: 54, mask: F.VTX_MSP }], CRSF)).toMatch(/VTX/);
        const msp = (identifier: number) => ({ identifier, mask: F.MSP });
        expect(serialPortsProblem([USB, msp(51), msp(52), msp(53)], CRSF)).toMatch(/4 ports/);
    });

    it("reads the MSP2_COMMON_SERIAL_CONFIG reply kept by the harvest and judges the offline board", () => {
        // 2 ports: USB (20) MSP, UART3 (53) GPS + receiver; 4 baud rates per port
        const port = (id: number, mask: number) => [
            id,
            mask & 255,
            (mask >> 8) & 255,
            (mask >> 16) & 255,
            (mask >>> 24) & 255,
            0,
            0,
            0,
            0,
        ];
        const bytes = Uint8Array.from([2, ...port(20, F.MSP), ...port(53, F.GPS | F.RX_SERIAL)]);
        expect(parseSerialConfig(bytes)).toEqual([
            { identifier: 20, mask: F.MSP },
            { identifier: 53, mask: F.GPS | F.RX_SERIAL },
        ]);
        const rec = {
            msp: {
                [`${MSPCodes.MSP2_COMMON_SERIAL_CONFIG}:`]: hex(bytes),
                [`${MSPCodes.MSP_RX_CONFIG}:`]: hex(Uint8Array.from([CRSF, 0, 0])),
            },
        };
        expect(recordingSerialProblem(rec, MSPCodes)).toMatch(/UART3/);
        // harvest without the ports read: nothing to judge
        expect(recordingSerialProblem({ msp: {} }, MSPCodes)).toBe(null);
    });

    it("real simulator harvest (UART1 = 51 with MSP): accepted; soft serial 30-39 without MSP or receiver", () => {
        // MSP2_COMMON_SERIAL_CONFIG reply kept by a real harvest (Betaflight simulator, 8 UARTs)
        const sitl =
            "083301000000050400053400000000050400053500000000050400053600000000050400053700000000050400053800000000050400053900000000050400053a0000000005040005";
        const ports = parseSerialConfig(Uint8Array.from((sitl.match(/../g) ?? []).map((h) => Number.parseInt(h, 16))));
        expect(ports?.[0]).toEqual({ identifier: 51, mask: F.MSP });
        expect(serialPortsProblem(ports ?? [], CRSF)).toBe(null);
        // MSP on a soft serial port: removed by the firmware, it does not count
        expect(serialPortsProblem([{ identifier: 30, mask: F.MSP }], CRSF)).toMatch(/no port with MSP/);
        expect(serialPortsProblem([USB, { identifier: 53, mask: F.GPS | F.RX_SERIAL }], CRSF)).toMatch(/UART3/);
    });
});
