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
 * Check of the writes kept by the offline board, before replaying them on the real board and when a board file is
 * opened. Only setting writes pass: never an immediate command (motors, radio channels, reboot, save, calibration,
 * passthrough, erase…).
 */

import { isSettingCommand } from "./cliSafety";
import { writeCodes, type CodeTable } from "./board";

/**
 * Immediate or permanent codes refused by NUMBER, whatever their name in MSPCodes: 68 reboot, 72 flash erase,
 * 99 arming disabled, 200 radio channels, 201 GPS, 205 and 206 calibrations, 209 waypoint, 210 profile switch,
 * 211 heading, 214 motors, 245 ESC passthrough, 246 clock, 248 board identity, 249 signature, 250 save.
 */
export const FORBIDDEN_CODE_NUMBERS = new Set([
    68, 72, 99, 200, 201, 205, 206, 209, 210, 211, 214, 245, 246, 248, 249, 250,
]);

/** Accepted setting codes: writes, without the immediate commands nor those refused offline. */
export function allowedWriteCodes(table: CodeTable): Set<number> {
    const c = writeCodes(table);
    return new Set(
        [...c.writes].filter((code) => !c.live.has(code) && !c.refused.has(code) && !FORBIDDEN_CODE_NUMBERS.has(code)),
    );
}

/** A write as read from a board file: nothing about it is trusted yet. */
export interface UncheckedWrite {
    cli?: unknown;
    code?: unknown;
    payload?: unknown;
}

const HEX_PAYLOAD = /^([0-9a-f]{2})*$/i;

/** First forbidden write of a list ({ cli } or { code, payload }), or null. */
export function forbiddenWrite<T extends UncheckedWrite>(
    writes: readonly T[] | null | undefined,
    table: CodeTable,
): T | null {
    const allowed = allowedWriteCodes(table);
    for (const w of writes ?? []) {
        if (w?.cli !== undefined) {
            if (!isSettingCommand(w.cli)) {
                return w;
            }
        } else if (!allowed.has(Number(w?.code)) || typeof w?.payload !== "string" || !HEX_PAYLOAD.test(w.payload)) {
            return w;
        }
    }
    return null;
}
