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

/*
 * Sends the changes prepared offline to the real board: only to the harvested board, with the same firmware. The
 * writes leave in the order they were made; at the first refused one nothing is saved (the board reboots without
 * saving); otherwise "save".
 */

import MSP from "../msp";
import MSPCodes from "../msp/MSPCodes";
import { useFlightControllerStore } from "../../stores/fc";
import { isConnectionClosedError, send } from "../../composables/useMspCliSession";
import {
    RISKY_MSP_NAMES,
    backupBeforeWrite,
    compareDiffs,
    pidMspRisky,
    riskyChanges,
    saveAndVerify,
    settingLines,
    type Backup,
    type RiskyChange,
    type SaveResult,
} from "./writeGuard";
import { fromHex } from "./frames";
import { boardIdentity, sameBoard } from "./identity";
import { recordingSerialProblem } from "./serialRules";
import { findBoardIndex, loadBoard, saveBoard, setActiveBoard } from "./store";
import { boardChanged } from "./offlineState";
import { cliRefused } from "./cliSafety";
import { forbiddenWrite } from "./safety";
import { harvestedProfiles, pidProfileOfWrites, restoreCommands } from "./profiles";
import type { Write } from "./board";

export type SendFailure =
    | "empty"
    | "forbidden"
    | "board"
    | "firmware"
    | "profile"
    | "ports"
    | "backup"
    | "changed"
    | "unknown"
    | "risky"
    | "cut"
    | "refused"
    | "save"
    /** Set by the caller when the pilot cancels at a question; sendPrepared never returns it. */
    | "cancelled";

export interface SendResult {
    ok: boolean;
    reason?: SendFailure;
    count?: number;
    verified?: boolean;
    lost?: boolean;
    /** The board rebooted without reconnecting: it is read back at its next connection. */
    pending?: boolean;
    checked?: number;
    mismatches?: string[];
    unchecked?: number;
    index?: number;
    write?: Write;
    reply?: string;
    file?: string;
    /** Lines that differ between the harvest and the board, at most ten. */
    lines?: string[];
    risky?: RiskyChange[];
    backup?: Backup;
}

export interface SendOptions {
    onProgress?: (progress: { step: number; total: number }) => void;
    force?: boolean;
    risksOk?: boolean;
    backup?: Backup | null;
}

const MSP_CODE_TABLE = MSPCodes as unknown as Readonly<Record<string, string | number>>;

function codeName(code: number): string {
    return MSPCodes[code] ?? `MSP ${code}`;
}

function errorText(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return String(error);
}

function isMspWrite(write: Write): write is { code: number; payload: string } {
    return !("cli" in write);
}

async function sendOne(write: Write): Promise<string | null> {
    if (!isMspWrite(write)) {
        return cliRefused(await send(write.cli));
    }
    const reply = await MSP.promise(write.code, fromHex(write.payload));
    if (reply?.unsupported) {
        return "refused by the board";
    }
    return null;
}

/** What a successful sending reports: the read back after saving goes with it, pending or not. */
export function sentResult(count: number, saved: SaveResult, file: string): SendResult {
    return {
        ok: true,
        count,
        verified: saved.verified,
        lost: saved.lost,
        pending: saved.pending,
        checked: saved.checked,
        mismatches: saved.mismatches,
        unchecked: saved.unchecked,
        file,
    };
}

export async function sendPrepared({
    onProgress,
    force = false,
    risksOk = false,
    backup: earlier = null,
}: SendOptions = {}): Promise<SendResult> {
    const config = useFlightControllerStore().config;
    // The offline board of this drone (same unique ID as the connected board), among those kept.
    const own = findBoardIndex(boardIdentity(config).uid);
    if (own >= 0) {
        setActiveBoard(own);
    }
    const rec = loadBoard();
    // Simulated board: CLI commands drawn from the "dump all"; otherwise, the writes kept by the offline board.
    let writes: Write[] = [...(rec?.writes ?? []), ...restoreCommands(rec, rec?.writes)];
    if (rec?.simulated?.commands?.length) {
        writes = rec.simulated.commands.map((cli) => ({ cli }));
    }
    if (!rec || !writes.length) {
        return { ok: false, reason: "empty" };
    }
    // Never a command that acts on the board at once (a board file edited by hand, for example).
    const forbidden = forbiddenWrite(writes, MSP_CODE_TABLE);
    if (forbidden) {
        return { ok: false, reason: "forbidden", write: forbidden };
    }
    const check = sameBoard(rec.board, boardIdentity(config));
    if (!check.ok) {
        return { ok: false, reason: check.reason };
    }
    // Ports the firmware would refuse (it would reset them all to defaults, receiver included): nothing is sent.
    // The simulated board runs the real firmware: it has already judged them itself.
    if (!rec.simulated?.commands?.length) {
        const ports = recordingSerialProblem(rec, MSPCodes);
        if (ports) {
            return { ok: false, reason: "ports", reply: ports };
        }
    }
    // Backup of the real board on the computer before any write. The backup made just before the question "send
    // anyway?" is reused: one file only.
    let backup: Backup;
    if (earlier?.ok) {
        backup = earlier;
    } else {
        const made = await backupBeforeWrite(rec.board?.craft || rec.board?.name);
        if (!made.ok) {
            return { ok: false, reason: "backup", reply: made.reason };
        }
        backup = made;
    }
    // Has the board changed since the harvest (or since the last verified sending)? Sending would overwrite these
    // changes: the pilot decides, knowing it.
    let reference = rec.reference ?? null;
    if (reference === null && !rec.sentAt) {
        reference = rec.cli?.["diff all"] ?? null;
    }
    let changes: ReturnType<typeof compareDiffs> | null = null;
    if (reference) {
        changes = compareDiffs(reference, backup.lines);
    }
    const changed = !changes || changes.missing.length + changes.added.length > 0;
    if (changed && !force) {
        let reason: SendFailure = "unknown";
        let count = 0;
        let lines: string[] = [];
        if (changes) {
            reason = "changed";
            count = changes.missing.length + changes.added.length;
            lines = [...changes.added, ...changes.missing].slice(0, 10);
        }
        return { ok: false, reason, count, lines, file: backup.file, backup };
    }
    // Risky changes (motors, mixer, failsafe, arming, orientation): a separate confirmation, with the value before.
    const cliCommands = writes.filter((w): w is { cli: string } => !isMspWrite(w)).map((w) => w.cli);
    const mspWrites = writes.filter(isMspWrite);
    const riskyCodes = new Set(
        RISKY_MSP_NAMES.map((n) => MSP_CODE_TABLE[n]).filter((c): c is number => typeof c === "number"),
    );
    // a PID sent is compared with the value of its own profile
    const startProfile = harvestedProfiles(rec)?.profile ?? null;
    const profileOf = pidProfileOfWrites(writes, startProfile);
    const risky: RiskyChange[] = [
        ...riskyChanges(cliCommands, backup.lines, startProfile),
        ...mspWrites
            .filter((w) => riskyCodes.has(Number(w.code)))
            .map((w) => ({ command: codeName(Number(w.code)), before: "tab" })),
        // PID changed a lot from the PID tab.
        ...writes.flatMap((w, i) => {
            if (!isMspWrite(w) || Number(w.code) !== MSPCodes.MSP_SET_PID) {
                return [];
            }
            return pidMspRisky([...fromHex(w.payload)], backup.lines, profileOf[i]);
        }),
    ];
    if (risky.length && !risksOk) {
        return { ok: false, reason: "risky", risky, file: backup.file, backup };
    }
    for (let i = 0; i < writes.length; i++) {
        onProgress?.({ step: i + 1, total: writes.length });
        const w = writes[i];
        let refused: string | null;
        try {
            refused = await sendOne(w);
        } catch (e) {
            if (isConnectionClosedError(e)) {
                // Link cut: nothing was saved (the settings sent were only in RAM).
                return { ok: false, reason: "cut", index: i, file: backup.file };
            }
            refused = errorText(e);
        }
        if (refused) {
            // Nothing is saved: the board reboots without saving.
            const { reinitializeConnection } = await import("../serial_backend");
            reinitializeConnection();
            return { ok: false, reason: "refused", index: i, write: w, reply: refused, file: backup.file };
        }
    }
    const saved = await saveAndVerify(backup.lines, { commands: cliCommands, file: backup.file });
    if (!saved.ok) {
        return { ok: false, reason: "save", reply: errorText(saved.error), file: backup.file };
    }
    rec.writes = [];
    rec.notReread = [];
    if (rec.simulated?.commands?.length) {
        // The real board is now like the simulated board: a fresh start.
        rec.simulated.base = rec.simulated.baseAfter ?? rec.simulated.base;
        rec.simulated.commands = [];
    }
    rec.sentAt = new Date().toISOString();
    // Reference for the next sending: the board read back after saving (otherwise unknown).
    rec.reference = null;
    if (saved.verified && !saved.lost) {
        rec.reference = settingLines(saved.after);
    }
    rec.lastSending = {
        date: rec.sentAt,
        count: writes.length,
        verified: Boolean(saved.verified),
        lost: Boolean(saved.lost),
        file: backup.file,
    };
    saveBoard(rec);
    boardChanged();
    return sentResult(writes.length, saved, backup.file);
}
