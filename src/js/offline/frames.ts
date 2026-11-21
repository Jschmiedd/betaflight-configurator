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

/**
 * Offline board: reads what the app sends (MSP v1, MSP v2, CLI over MSP) and writes the replies in the same format
 * as the firmware (src/main/msp/msp_serial.c).
 */

const DOLLAR = 0x24;
const M = 0x4d;
const X = 0x58;
const TO_FC = 0x3c;
const FROM_FC = 0x3e;
const ERROR = 0x21;
const STX = 0x02;
const ETX = 0x03;
const JUMBO = 255;

export interface MspMessage {
    type: "msp";
    version: 1 | 2;
    code: number;
    payload: Uint8Array;
    error?: boolean;
}

export interface CliRequest {
    type: "cli";
    command: string;
}

export interface CliResponse {
    type: "cli";
    lines: string[];
}

export type FrameMessage = MspMessage | CliRequest | CliResponse;

export type FrameDirection = "request" | "response";

type ReaderState =
    | "idle"
    | "proto"
    | "dir"
    | "cli"
    | "v1len"
    | "v1code"
    | "v1jlo"
    | "v1jhi"
    | "v2flag"
    | "v2clo"
    | "v2chi"
    | "v2llo"
    | "v2lhi"
    | "payload"
    | "v1sum"
    | "v2sum";

export function crc8(crc: number, octet: number): number {
    crc ^= octet;
    for (let i = 0; i < 8; i++) {
        if (crc & 0x80) {
            crc = ((crc << 1) & 0xff) ^ 0xd5;
        } else {
            crc = (crc << 1) & 0xff;
        }
    }
    return crc;
}

export function hex(octets: ArrayLike<number> | null | undefined): string {
    return Array.from(octets ?? [], (o) => o.toString(16).padStart(2, "0")).join("");
}

export function fromHex(text: string | null | undefined): Uint8Array {
    const source = text ?? "";
    const out = new Uint8Array(source.length / 2);
    for (let i = 0; i < out.length; i++) {
        out[i] = Number.parseInt(source.slice(2 * i, 2 * i + 2), 16);
    }
    return out;
}

/**
 * Streaming reader: feed(bytes) returns the complete messages. "request" reads what the app sends to the board,
 * "response" what the board sends back.
 */
export class FrameReader {
    readonly direction: FrameDirection;
    private current: ReaderState = "idle";
    private buffer: number[] = [];
    private text: number[] = [];
    private version: 0 | 1 | 2 = 0;
    private error = false;
    private length = 0;
    private code = 0;
    private after: ReaderState = "idle";

    constructor(direction: FrameDirection = "request") {
        this.direction = direction;
        this.reset();
    }

    get state(): ReaderState {
        return this.current;
    }

    reset(): void {
        this.current = "idle";
        this.buffer = [];
    }

    feed(octets: ArrayLike<number>): FrameMessage[] {
        const out: FrameMessage[] = [];
        for (let i = 0; i < octets.length; i++) {
            const message = this.octet(octets[i]);
            if (message) {
                out.push(message);
            }
        }
        return out;
    }

    private octet(o: number): FrameMessage | null {
        const b = this.buffer;
        switch (this.current) {
            case "idle":
                if (o === DOLLAR) {
                    this.current = "proto";
                } else if (o === STX) {
                    this.current = "cli";
                    this.text = [];
                }
                return null;
            case "proto":
                this.version = 0;
                if (o === M) {
                    this.version = 1;
                } else if (o === X) {
                    this.version = 2;
                }
                if (this.version) {
                    this.current = "dir";
                } else {
                    this.current = "idle";
                }
                return null;
            case "dir":
                return this.readDirection(o);
            case "cli":
                return this.cliOctet(o);
            case "v1len":
                this.length = o;
                this.current = "v1code";
                return null;
            case "v1code":
                this.code = o;
                if (this.length === JUMBO) {
                    this.current = "v1jlo";
                    return null;
                }
                return this.payloadStart("v1sum");
            case "v1jlo":
                this.length = o;
                this.current = "v1jhi";
                return null;
            case "v1jhi":
                this.length |= o << 8;
                return this.payloadStart("v1sum");
            case "v2flag":
                this.current = "v2clo";
                return null;
            case "v2clo":
                this.code = o;
                this.current = "v2chi";
                return null;
            case "v2chi":
                this.code |= o << 8;
                this.current = "v2llo";
                return null;
            case "v2llo":
                this.length = o;
                this.current = "v2lhi";
                return null;
            case "v2lhi":
                this.length |= o << 8;
                return this.payloadStart("v2sum");
            case "payload":
                b.push(o);
                if (b.length >= this.length) {
                    this.current = this.after;
                }
                return null;
            case "v1sum":
            case "v2sum":
                return this.complete();
            default:
                this.current = "idle";
                return null;
        }
    }

    private readDirection(o: number): null {
        let ok: boolean;
        if (this.direction === "request") {
            ok = o === TO_FC;
        } else {
            ok = o === FROM_FC || o === ERROR;
        }
        this.error = o === ERROR;
        if (!ok) {
            this.current = "idle";
        } else if (this.version === 1) {
            this.current = "v1len";
        } else {
            this.current = "v2flag";
        }
        this.buffer.length = 0;
        return null;
    }

    private cliOctet(o: number): FrameMessage | null {
        if (o !== ETX) {
            this.text.push(o);
            return null;
        }
        this.current = "idle";
        const text = String.fromCodePoint(...this.text);
        if (this.direction === "request") {
            return { type: "cli", command: text.replace(/[\r\n]+$/, "") };
        }
        return { type: "cli", lines: text.replaceAll("\r", "").split("\n") };
    }

    private complete(): MspMessage {
        this.current = "idle";
        const message: MspMessage = {
            type: "msp",
            version: this.version as 1 | 2,
            code: this.code,
            payload: Uint8Array.from(this.buffer),
        };
        if (this.direction === "response") {
            message.error = this.error;
        }
        return message;
    }

    private payloadStart(after: ReaderState): null {
        this.after = after;
        if (this.length > 0) {
            this.current = "payload";
        } else {
            this.current = after;
        }
        this.buffer.length = 0;
        return null;
    }
}

/** A firmware reply: "$M>" (v1, jumbo frame above 254 bytes) or "$X>" (v2); "!" when unsupported. */
export function encodeResponse(
    version: number,
    code: number,
    payload: Uint8Array = new Uint8Array(0),
    error = false,
): Uint8Array {
    const data = payload ?? new Uint8Array(0);
    let dir = FROM_FC;
    if (error) {
        dir = ERROR;
    }
    if (version === 2) {
        const head = [
            DOLLAR,
            X,
            dir,
            0,
            code & 0xff,
            (code >> 8) & 0xff,
            data.length & 0xff,
            (data.length >> 8) & 0xff,
        ];
        let crc = 0;
        for (const o of head.slice(3)) {
            crc = crc8(crc, o);
        }
        for (const o of data) {
            crc = crc8(crc, o);
        }
        return Uint8Array.from([...head, ...data, crc]);
    }
    let head: number[];
    if (data.length >= JUMBO) {
        head = [DOLLAR, M, dir, JUMBO, code, data.length & 0xff, (data.length >> 8) & 0xff];
    } else {
        head = [DOLLAR, M, dir, data.length, code];
    }
    let sum = 0;
    for (const o of head.slice(3)) {
        sum ^= o;
    }
    for (const o of data) {
        sum ^= o;
    }
    return Uint8Array.from([...head, ...data, sum]);
}

/** A CLI over MSP reply: STX, lines joined by "\r\n", ETX. */
export function encodeCli(lines: readonly string[] | null | undefined): Uint8Array {
    const text = (lines ?? []).join("\r\n");
    return Uint8Array.from([STX, ...Array.from(text, (c) => c.charCodeAt(0) & 0xff), ETX]);
}
