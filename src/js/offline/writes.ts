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
 * Offline board. After a write, the reply of the matching read is updated as the firmware would
 * (src/main/msp/msp.c, mspProcessInCommand / mspProcessOutCommand): reopening the tab shows the changed value, and
 * nothing more (a field the firmware ignores stays as it was).
 */

import { fromHex, hex } from "./frames";

/** The part of a recording that writes update. */
export interface ReplyRecord {
    msp: Record<string, string>;
    cli: Record<string, string[]>;
}

type Names = Readonly<Record<string, number>>;
type Patch = (bytes: Uint8Array) => Uint8Array | void;
type Handler = (store: ResponseStore, payload: Uint8Array) => boolean;

const PWM_PULSE_MIN = 750;
const PWM_PULSE_MAX = 2250;
const MAX_NAME_LENGTH = 16;
const MAX_PROFILE_NAME_LENGTH = 8;
const FEATURE_ESC_SENSOR_BIT = 27;
// MSP2_GET_TEXT / MSP2_SET_TEXT: type to the room the firmware keeps for it
const TEXT_SPACE: Record<number, number> = {
    1: MAX_NAME_LENGTH,
    2: MAX_NAME_LENGTH,
    3: MAX_PROFILE_NAME_LENGTH,
    4: MAX_PROFILE_NAME_LENGTH,
    5: 8,
};
const TEXT_CRAFT_NAME = 2;

function u16(b: ArrayLike<number>, i: number): number {
    return b[i] | (b[i + 1] << 8);
}

function put16(b: Uint8Array, i: number, v: number): void {
    b[i] = v & 0xff;
    b[i + 1] = (v >> 8) & 0xff;
}

export class ResponseStore {
    private readonly rec: ReplyRecord;

    constructor(rec: ReplyRecord) {
        this.rec = rec;
    }

    get(code: number, req = ""): Uint8Array | null {
        const v = this.rec.msp[`${code}:${req}`];
        if (v === undefined) {
            return null;
        }
        return fromHex(v);
    }

    set(code: number, bytes: ArrayLike<number>, req = ""): void {
        this.rec.msp[`${code}:${req}`] = hex(bytes);
    }

    /** Copies the reply, changes it, keeps it; false when the read was never harvested. */
    patch(code: number, fn: Patch, req = ""): boolean {
        const b = this.get(code, req);
        if (!b) {
            return false;
        }
        const copy = Uint8Array.from(b);
        const out = fn(copy);
        this.set(code, out ?? copy, req);
        return true;
    }
}

/** Writes src into dst from offset, without going past dst. */
function overlay(dst: Uint8Array, src: ArrayLike<number>, offset = 0): Uint8Array {
    for (let i = 0; i < src.length && offset + i < dst.length; i++) {
        dst[offset + i] = src[i];
    }
    return dst;
}

function textResponse(type: number, payload: Uint8Array): Uint8Array {
    const length = Math.min(TEXT_SPACE[type] ?? MAX_NAME_LENGTH, payload[1] ?? 0, Math.max(0, payload.length - 2));
    return Uint8Array.from([type, length, ...payload.slice(2, 2 + length)]);
}

/**
 * Read made of "count, then for each meter: length, id, type, settings" (MSP_VOLTAGE / CURRENT_METER_CONFIG): the
 * settings of meter `id` are replaced from byte `at` of its sub-frame. false when the meter is not there.
 */
function patchMeter(
    s: ResponseStore,
    readCode: number,
    length: number,
    id: number,
    values: ArrayLike<number>,
    at: number,
): boolean {
    let found = false;
    const done = s.patch(readCode, (g) => {
        let i = 1;
        for (let n = 0; n < g[0] && i < g.length; n++) {
            const len = g[i];
            if (len === length && g[i + 1] === id && i + 1 + len <= g.length) {
                overlay(g, values, i + 1 + at);
                found = true;
            }
            i += 1 + len;
        }
    });
    return done && found;
}

// Writes whose read does not have the same format.
function specialHandlers(C: Names): Record<number, Handler> {
    return {
        [C.MSP_SET_PID]: (s, p) => s.patch(C.MSP_PID, (g) => overlay(g, p)),
        [C.MSP_SET_BLACKBOX_CONFIG]: (s, p) => s.patch(C.MSP_BLACKBOX_CONFIG, (g) => overlay(g, p, 1)),
        // the gyro alignment sent here is ignored by the firmware (bytes 0 and 1)
        [C.MSP_SET_SENSOR_ALIGNMENT]: (s, p) =>
            s.patch(C.MSP_SENSOR_ALIGNMENT, (g) => {
                g[2] = p[2];
                g[4] = p[3];
                if (p.length >= 10) {
                    overlay(g, p.slice(4, 10), 5);
                }
            }),
        // minthrottle ignored; the motor count is read-only
        [C.MSP_SET_MOTOR_CONFIG]: (s, p) =>
            s.patch(C.MSP_MOTOR_CONFIG, (g) => {
                overlay(g, p.slice(2, 6), 2);
                if (p.length >= 8) {
                    g[7] = p[6];
                    g[8] = p[7];
                }
            }),
        [C.MSP_SET_FEATURE_CONFIG]: (s, p) => {
            const done = s.patch(C.MSP_FEATURE_CONFIG, (g) => overlay(g, p));
            const mask = (p[0] | (p[1] << 8) | (p[2] << 16) | (p[3] << 24)) >>> 0;
            s.patch(C.MSP_MOTOR_CONFIG, (g) => {
                if (g.length >= 10) {
                    g[9] = (mask >>> FEATURE_ESC_SENSOR_BIT) & 1;
                }
            });
            return done;
        },
        [C.MSP_SET_MODE_RANGE]: (s, p) => {
            const i = p[0];
            const done = s.patch(C.MSP_MODE_RANGES, (g) => overlay(g, p.slice(1, 5), i * 4));
            if (p.length >= 7) {
                s.patch(C.MSP_MODE_RANGES_EXTRA, (g) => overlay(g, [p[1], p[5], p[6]], 1 + i * 3));
            } else {
                s.patch(C.MSP_MODE_RANGES_EXTRA, (g) => overlay(g, [p[1]], 1 + i * 3));
            }
            return done;
        },
        [C.MSP_SET_ADJUSTMENT_RANGE]: (s, p) =>
            s.patch(C.MSP_ADJUSTMENT_RANGES, (g) => {
                const at = p[0] * 10;
                overlay(g, [0, ...p.slice(2, 7)], at);
                if (p.length >= 11) {
                    overlay(g, p.slice(7, 11), at + 6);
                }
            }),
        // fallback value rounded to the firmware's step of 25 (RXFAIL_STEP_TO_CHANNEL_VALUE)
        [C.MSP_SET_RXFAIL_CONFIG]: (s, p) =>
            s.patch(C.MSP_RXFAIL_CONFIG, (g) => {
                const at = p[0] * 3;
                const value = Math.min(PWM_PULSE_MAX, Math.max(PWM_PULSE_MIN, u16(p, 2)));
                const step = Math.floor((value - PWM_PULSE_MIN) / 25);
                if (at + 3 <= g.length) {
                    g[at] = p[1];
                    put16(g, at + 1, PWM_PULSE_MIN + 25 * step);
                }
            }),
        // one write = one meter (found by its id) in the read's list of sub-frames
        [C.MSP_SET_VOLTAGE_METER_CONFIG]: (s, p) =>
            patchMeter(s, C.MSP_VOLTAGE_METER_CONFIG, 5, p[0], p.slice(1, 4), 2),
        [C.MSP_SET_CURRENT_METER_CONFIG]: (s, p) =>
            patchMeter(s, C.MSP_CURRENT_METER_CONFIG, 6, p[0], p.slice(1, 5), 2),
        [C.MSP_SET_NAME]: (s, p) => {
            const name = p.slice(0, MAX_NAME_LENGTH);
            const done = s.patch(C.MSP_NAME, () => Uint8Array.from(name));
            s.patch(
                C.MSP2_GET_TEXT,
                () => Uint8Array.from([TEXT_CRAFT_NAME, name.length, ...name]),
                hex([TEXT_CRAFT_NAME]),
            );
            return done;
        },
        [C.MSP2_SET_TEXT]: (s, p) => {
            const type = p[0];
            const text = textResponse(type, p);
            const done = s.patch(C.MSP2_GET_TEXT, () => text, hex([type]));
            if (type === TEXT_CRAFT_NAME) {
                s.patch(C.MSP_NAME, () => text.slice(2));
            }
            return done;
        },
    };
}

/** Applies a write to the offline board. Returns true when the matching read was updated. */
export function applyWrite(rec: ReplyRecord, codes: Names, code: number, payload: Uint8Array): boolean {
    const store = new ResponseStore(rec);
    const handlers = specialHandlers(codes);
    const handler = handlers[code];
    if (handler) {
        return handler(store, payload);
    }
    // same format: the read returns what was written (and keeps its extra read-only fields)
    const name = Object.keys(codes).find((k) => codes[k] === code);
    if (name === undefined) {
        return false;
    }
    const read = codes[name.replace("_COMMON_SET_", "_COMMON_").replace("_SET_", "_")];
    if (read === undefined) {
        return false;
    }
    // a write longer than the read does not fit in it: the read would only be half up to date
    const current = store.get(read);
    if (current && payload.length > current.length) {
        return false;
    }
    return store.patch(read, (g) => overlay(g, payload));
}

/**
 * CLI "set name = value": the harvested "get …" replies that show this setting are updated, as the firmware prints
 * them (src/main/cli/cli.c): "name = value", "Allowed range…", then "Default value: …" only when the value is no
 * longer the factory one.
 */
export function applyCliSet(rec: ReplyRecord, command: string): boolean {
    const m = /^set\s+(\w+)\s*=\s*(.*)$/i.exec(command);
    if (!m) {
        return false;
    }
    const name = m[1].toLowerCase();
    const value = m[2].trim();
    let done = false;
    for (const lines of Object.values(rec.cli)) {
        for (let i = 0; i < lines.length; i++) {
            const l = /^(\w+)\s*=\s*(.*)$/.exec(lines[i]);
            if (!l || l[1].toLowerCase() !== name) {
                continue;
            }
            const old = l[2].trim();
            lines[i] = `${l[1]} = ${value}`;
            done = true;
            // end of this setting's block: first empty line or next setting
            let end = i + 1;
            while (end < lines.length && lines[end] !== "" && !/^\w+\s*=/.test(lines[end])) {
                end++;
            }
            const d = lines.slice(i + 1, end).findIndex((x) => /^Default value:/.test(x));
            let fallback = old;
            if (d >= 0) {
                fallback = lines[i + 1 + d].replace(/^Default value:\s*/, "");
                lines.splice(i + 1 + d, 1);
                end--;
            }
            if (value.toLowerCase() !== fallback.toLowerCase()) {
                lines.splice(end, 0, `Default value: ${fallback}`);
            }
        }
    }
    return done;
}
