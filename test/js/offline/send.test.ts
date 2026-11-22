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
import { sentResult } from "../../../src/js/offline/send";
import { verificationMessage } from "../../../src/js/offline/writeGuard";

const msg = (k: string, a: (string | number)[] = []) => `${k}(${a.join("|")})`;

describe("sending result", () => {
    it("says the board will be read back at its next connection when it did not reconnect", () => {
        const r = sentResult(7, { ok: true, verified: false, lost: false, pending: true }, "b.txt");

        expect(verificationMessage(r, "b.txt", msg)).toBe("offlineVerifyPending(b.txt)");
    });

    it("reports a setting read back with another value than the one sent", () => {
        const saved = {
            ok: true,
            verified: true,
            lost: false,
            checked: 1,
            mismatches: ["p_roll: sent 52, read back 45"],
        };
        const r = sentResult(1, { ...saved, unchecked: 0 }, "b.txt");

        expect(verificationMessage(r, "b.txt", msg)).toBe(
            "offlineVerifyMismatch(1|p_roll: sent 52, read back 45|b.txt)",
        );
    });

    it("says all settings are in place only after reading each one back", () => {
        const r = sentResult(
            2,
            { ok: true, verified: true, lost: false, checked: 2, mismatches: [], unchecked: 0 },
            "b.txt",
        );

        expect(verificationMessage(r, "b.txt", msg)).toBe("offlineVerifyAllOk(2)");
    });
});
