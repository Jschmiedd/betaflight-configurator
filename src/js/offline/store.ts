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
 * Offline boards kept in this browser, up to MAX_BOARDS (one per drone, found by the board's unique ID). Only one
 * is "active": the one the offline board opens, and that loadBoard() / saveBoard() read and write. The board file is
 * also saved on the computer.
 */

import { FORMAT, VERSION, type CodeTable, type Recording } from "./board";
import { forbiddenWrite, type UncheckedWrite } from "./safety";

export const MAX_BOARDS = 3;
const KEY = "betaflight-offline-boards";

/** The part of Web Storage the store uses; tests pass a plain object. */
export interface BoardStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem?(key: string): void;
}

interface StoreState {
    active: number;
    slots: (Recording | null)[];
}

export interface KeptBoard {
    index: number;
    rec: Recording;
    active: boolean;
}

function defaultStorage(): BoardStorage {
    return globalThis.localStorage;
}

function valid(o: unknown): Recording | null {
    if (o && (o as Partial<Recording>).format === FORMAT) {
        return o as Recording;
    }
    return null;
}

function emptyState(): StoreState {
    return { active: -1, slots: Array.from({ length: MAX_BOARDS }, () => null) };
}

function readAll(storage: BoardStorage | null | undefined): StoreState {
    try {
        const o = JSON.parse(storage?.getItem(KEY) ?? "null") as Partial<StoreState> | null;
        if (o && Array.isArray(o.slots)) {
            const stored = o.slots;
            const slots = Array.from({ length: MAX_BOARDS }, (_, i) => valid(stored[i]));
            let active = slots.findIndex(Boolean);
            if (Number.isInteger(o.active) && slots[o.active as number]) {
                active = o.active as number;
            }
            return { active, slots };
        }
    } catch {
        // unreadable: start again empty
    }
    return emptyState();
}

function writeAll(state: StoreState, storage: BoardStorage): void {
    try {
        storage.setItem(KEY, JSON.stringify(state));
    } catch (e) {
        throw new Error(`Offline boards not saved (browser storage full?): ${(e as Error)?.message ?? e}`);
    }
}

/** The kept boards, free places left out. */
export function listBoards(storage: BoardStorage = defaultStorage()): KeptBoard[] {
    const { active, slots } = readAll(storage);
    const out: KeptBoard[] = [];
    slots.forEach((rec, index) => {
        if (rec) {
            out.push({ index, rec, active: index === active });
        }
    });
    return out;
}

/** Active board, or null. */
export function loadBoard(storage: BoardStorage = defaultStorage()): Recording | null {
    const { active, slots } = readAll(storage);
    if (active >= 0) {
        return slots[active];
    }
    return null;
}

/** Keeps the active board (prepared writes, simulated board…). Without an active board, takes a place like a harvest. */
export function saveBoard(recording: Recording, storage: BoardStorage = defaultStorage()): void {
    const state = readAll(storage);
    if (state.active < 0) {
        addBoard(recording, storage);
        return;
    }
    state.slots[state.active] = recording;
    writeAll(state, storage);
}

/** Place of the board with this unique ID, or -1. */
export function findBoardIndex(uid: string | null | undefined, storage: BoardStorage = defaultStorage()): number {
    if (!uid) {
        return -1;
    }
    return readAll(storage).slots.findIndex((rec) => rec?.board?.uid === uid);
}

/**
 * Place a new harvest of this board would take: its own (same unique ID), otherwise a free place; -1 when the
 * MAX_BOARDS places are taken by other boards.
 */
export function placeFor(uid: string | null | undefined, storage: BoardStorage = defaultStorage()): number {
    const { slots } = readAll(storage);
    let own = -1;
    if (uid) {
        own = slots.findIndex((rec) => rec?.board?.uid === uid);
    }
    if (own >= 0) {
        return own;
    }
    return slots.findIndex((rec) => !rec);
}

/** Harvest or opened file: replaces the board of the same drone, otherwise takes a free place; becomes active. */
export function addBoard(recording: Recording, storage: BoardStorage = defaultStorage()): number {
    const state = readAll(storage);
    const index = placeFor(recording?.board?.uid, storage);
    if (index < 0) {
        throw new Error(
            `${MAX_BOARDS} offline boards are already kept: remove one (Setup tab) before adding another one.`,
        );
    }
    state.slots[index] = recording;
    state.active = index;
    writeAll(state, storage);
    return index;
}

/** Chooses the active board (the one the offline board opens). */
export function setActiveBoard(index: number, storage: BoardStorage = defaultStorage()): boolean {
    const state = readAll(storage);
    if (!state.slots[index]) {
        return false;
    }
    state.active = index;
    writeAll(state, storage);
    return true;
}

/** Removes a kept board; the first remaining one becomes active. */
export function removeBoard(index: number, storage: BoardStorage = defaultStorage()): void {
    const state = readAll(storage);
    state.slots[index] = null;
    if (state.active === index) {
        state.active = state.slots.findIndex(Boolean);
    }
    writeAll(state, storage);
}

/** Removes the active board. */
export function clearBoard(storage: BoardStorage = defaultStorage()): void {
    const { active } = readAll(storage);
    if (active >= 0) {
        removeBoard(active, storage);
    }
}

// craft_name read in the harvest when the file predates the "craft" field: MSP2_GET_TEXT type 2
// ("02, length, text"), otherwise the older MSP_NAME (code 10, the text alone)
const MSP2_GET_TEXT = 0x3006;

function textOf(hexText: string): string {
    let s = "";
    for (let i = 0; i + 1 < hexText.length; i += 2) {
        const c = Number.parseInt(hexText.slice(i, i + 2), 16);
        if (c >= 32) {
            s += String.fromCodePoint(c);
        }
    }
    return s.trim();
}

function craftNameFromRecording(rec: Partial<Recording> | null | undefined): string {
    const text = rec?.msp?.[`${MSP2_GET_TEXT}:02`];
    if (text && text.length >= 4) {
        return textOf(text.slice(4));
    }
    const name = rec?.msp?.["10:"];
    if (name) {
        return textOf(name);
    }
    return "";
}

/** Shown name of a kept board: the drone's name (craft_name) when known, then the board. */
export function boardLabel(rec: Partial<Recording> | null | undefined): string {
    const board = rec?.board ?? {};
    const drone = board.craft || craftNameFromRecording(rec);
    if (drone) {
        return `${drone} (${board.name || "?"})`;
    }
    return board.name || "?";
}

/** A harvest is under 1 MB: anything larger is not a board file. */
export const MAX_BOARD_FILE_CHARS = 8 * 1024 * 1024;

function isObject(v: unknown): boolean {
    return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isCliAnswers(v: unknown): boolean {
    return isObject(v) && Object.values(v as object).every((lines) => Array.isArray(lines));
}

/** Opens a board file (JSON text); refuses another format or another version. */
export function parseBoardFile(text: unknown, table: CodeTable | null = null): Recording {
    if (typeof text !== "string" || text.length > MAX_BOARD_FILE_CHARS) {
        throw new Error("Board file too large or empty: refused.");
    }
    let o: Partial<Recording> & { simulated?: { commands?: unknown } };
    try {
        o = JSON.parse(text);
    } catch {
        throw new Error("Board file unreadable (damaged JSON).");
    }
    if (o?.format !== FORMAT) {
        throw new Error("This file is not a Betaflight offline board file.");
    }
    if (o.version !== VERSION) {
        throw new Error(`Board file version not supported: ${o.version}.`);
    }
    const commands = o.simulated?.commands;
    if (
        !isObject(o.msp) ||
        (o.unsupported !== undefined && !isObject(o.unsupported)) ||
        (o.cli !== undefined && !isCliAnswers(o.cli)) ||
        (o.writes !== undefined && !Array.isArray(o.writes)) ||
        (commands !== undefined && !Array.isArray(commands))
    ) {
        throw new Error("Board file incomplete (no harvest): refused.");
    }
    // The offline board reads these three on every request: a file without them is an empty harvest, not a crash.
    o.unsupported ??= {};
    o.cli ??= {};
    o.writes ??= [];
    // a board file may only hold settings (nothing that acts at once)
    if (table) {
        const simulatedWrites: UncheckedWrite[] = [];
        for (const cli of commands ?? []) {
            simulatedWrites.push({ cli });
        }
        const writes: UncheckedWrite[] = [...((o.writes as UncheckedWrite[] | undefined) ?? []), ...simulatedWrites];
        const bad = forbiddenWrite(writes, table);
        if (bad) {
            throw new Error(
                `This file holds a command that is not a setting (${bad.cli ?? `MSP ${bad.code}`}): refused.`,
            );
        }
    }
    return o as Recording;
}
