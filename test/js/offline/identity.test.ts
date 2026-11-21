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
import { boardIdentity, sameBoard, type IdentitySource } from "../../../src/js/offline/identity";

describe("offline board: board and profiles of the harvest", () => {
    const config = (profile: number, rateProfile: number): IdentitySource => ({
        boardName: "SPEEDYBEEF405MINI",
        uid: [1, 2, 3],
        flightControllerIdentifier: "BTFL",
        flightControllerVersion: "2025.12.2",
        apiVersion: "1.47.0",
        profile,
        rateProfile,
    });

    it("keeps the active profiles at harvest time", () => {
        const id = boardIdentity(config(1, 2));
        expect(id.pidProfile).toBe(1);
        expect(id.rateProfile).toBe(2);
    });

    it("only sends when the active profiles are the same", () => {
        const prepared = boardIdentity(config(1, 2));
        expect(sameBoard(prepared, boardIdentity(config(1, 2)))).toEqual({ ok: true });
        expect(sameBoard(prepared, boardIdentity(config(0, 2)))).toEqual({ ok: false, reason: "profile" });
        expect(sameBoard(prepared, boardIdentity(config(1, 0)))).toEqual({ ok: false, reason: "profile" });
    });

    it("refuses a board file without profiles (old harvest)", () => {
        const old = { ...boardIdentity(config(0, 0)), pidProfile: undefined, rateProfile: undefined };
        expect(sameBoard(old, boardIdentity(config(0, 0)))).toEqual({ ok: false, reason: "profile" });
    });

    it("board and firmware come before the profiles", () => {
        const prepared = boardIdentity(config(0, 0));
        expect(sameBoard(prepared, { ...boardIdentity(config(1, 1)), uid: "x" })).toEqual({
            ok: false,
            reason: "board",
        });
        expect(sameBoard(prepared, { ...boardIdentity(config(1, 1)), api: "1.46.0" })).toEqual({
            ok: false,
            reason: "firmware",
        });
    });
});
