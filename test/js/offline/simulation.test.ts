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
import { fromBase64, simulationFor, toBase64, uidNumbers } from "../../../src/js/offline/simulation";

describe("simulated boards", () => {
    const boards = {
        "SPEEDYBEEF405MINI/BTFL_2026.6.2": {
            name: "SPEEDYBEEF405MINI",
            firmware: "BTFL 2026.6.2",
            api: "1.48.0",
            folder: "simulated/SPEEDYBEEF405MINI/BTFL_2026.6.2/",
        },
    };

    it("is used only for the same board, firmware and API version", () => {
        const board = { name: "SPEEDYBEEF405MINI", firmware: "BTFL 2026.6.2", api: "1.48.0" };
        expect(simulationFor(board, boards)?.folder).toBe("simulated/SPEEDYBEEF405MINI/BTFL_2026.6.2/");
        expect(simulationFor({ ...board, api: "1.47.0" }, boards)).toBeNull();
        expect(simulationFor({ ...board, name: "MATEKF405" }, boards)).toBeNull();
    });

    it("turns the unique ID into the three numbers the firmware reads", () => {
        expect(uidNumbers("00000001000000020000000a")).toEqual([1, 2, 10]);
        expect(uidNumbers("")).toBeNull();
        expect(uidNumbers("xyz")).toBeNull();
    });

    it("keeps the settings memory as base64", () => {
        const memory = Uint8Array.from([0, 1, 254, 255]);
        expect(Array.from(fromBase64(toBase64(memory)))).toEqual([0, 1, 254, 255]);
    });
});
