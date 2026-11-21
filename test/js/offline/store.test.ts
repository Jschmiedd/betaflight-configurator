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
import type { Recording } from "../../../src/js/offline/board";
import {
    MAX_BOARDS,
    addBoard,
    boardLabel,
    findBoardIndex,
    listBoards,
    loadBoard,
    placeFor,
    removeBoard,
    saveBoard,
    setActiveBoard,
    type BoardStorage,
} from "../../../src/js/offline/store";

function memory(): BoardStorage {
    const m = new Map<string, string>();
    return {
        getItem: (k) => m.get(k) ?? null,
        setItem: (k, v) => {
            m.set(k, String(v));
        },
        removeItem: (k) => {
            m.delete(k);
        },
    };
}

const rec = (uid: string, craft: string | undefined, extra: Partial<Recording> = {}): Recording => ({
    format: "betaflight-offline-board",
    version: 1,
    date: "2026-11-02T10:00:00.000Z",
    board: { name: "SPEEDYBEEF405MINI", uid, craft },
    msp: {},
    unsupported: {},
    cli: {},
    writes: [],
    ...extra,
});

describe("offline boards: up to 3 in the browser", () => {
    it("keeps 3 boards, the last one added becomes active", () => {
        const s = memory();
        expect(MAX_BOARDS).toBe(3);
        addBoard(rec("a", "KarRmen"), s);
        addBoard(rec("b", "Mini Pouce"), s);
        addBoard(rec("c", "Black Hornet"), s);
        expect(listBoards(s).map((b) => b.rec.board.craft)).toEqual(["KarRmen", "Mini Pouce", "Black Hornet"]);
        expect(loadBoard(s)?.board.craft).toBe("Black Hornet");
    });

    it("a new harvest of the same drone replaces its board (prepared changes included)", () => {
        const s = memory();
        addBoard(rec("a", "KarRmen", { writes: [{ code: 1, payload: "00" }] }), s);
        addBoard(rec("b", "Mini Pouce"), s);
        expect(placeFor("a", s)).toBe(0);
        addBoard(rec("a", "KarRmen"), s);
        expect(listBoards(s)).toHaveLength(2);
        expect(listBoards(s)[0].rec.writes).toEqual([]);
        expect(loadBoard(s)?.board.uid).toBe("a");
    });

    it("refuses a 4th board, and accepts it after a removal", () => {
        const s = memory();
        ["a", "b", "c"].forEach((u) => addBoard(rec(u, u), s));
        expect(placeFor("d", s)).toBe(-1);
        expect(() => addBoard(rec("d", "d"), s)).toThrow(/3 offline boards/);
        removeBoard(1, s);
        expect(addBoard(rec("d", "d"), s)).toBe(1);
        expect(listBoards(s).map((b) => b.rec.board.uid)).toEqual(["a", "d", "c"]);
    });

    it("the active board takes the writes; the others do not change", () => {
        const s = memory();
        addBoard(rec("a", "KarRmen"), s);
        addBoard(rec("b", "Mini Pouce"), s);
        setActiveBoard(0, s);
        const active = loadBoard(s) as Recording;
        active.writes.push({ code: 2, payload: "01" });
        saveBoard(active, s);
        expect(listBoards(s)[0].rec.writes).toHaveLength(1);
        expect(listBoards(s)[1].rec.writes).toHaveLength(0);
        expect(findBoardIndex("b", s)).toBe(1);
        expect(findBoardIndex("zz", s)).toBe(-1);
    });

    it("shown name: drone name then board; otherwise the name read in the harvest", () => {
        expect(boardLabel(rec("a", "KarRmen"))).toBe("KarRmen (SPEEDYBEEF405MINI)");
        // MSP2_GET_TEXT type 2: "02, length, text"
        const old = rec("a", undefined, { msp: { "12294:02": "02074b6172526d656e" } });
        expect(boardLabel(old)).toBe("KarRmen (SPEEDYBEEF405MINI)");
        expect(boardLabel(rec("a", ""))).toBe("SPEEDYBEEF405MINI");
    });
});
