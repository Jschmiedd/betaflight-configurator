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
 * Protects the real board's configuration when the offline board sends it settings:
 *  - before any write, the board's "diff all" is saved to a file on the computer (restore: paste it in the CLI tab,
 *    then "save");
 *  - it is compared with the harvest: has the board changed since?
 *  - after "save": wait for the reconnection, then read "diff all" again; a lost configuration (cut while saving,
 *    board back to factory settings) is reported with the backup file.
 */

import {
    MIN_FC_VERSION_FOR_MSP_CLI,
    isMspCliSupported,
    saveAndReconnect,
    send,
} from "../../composables/useMspCliSession";
import { getConnectionState, State } from "../connection_state";
import { useFlightControllerStore } from "../../stores/fc";
import { isUsableDiff } from "./cliSafety";
import { withContext } from "./delta";
import { boardIdentity } from "./identity";

/** Translates a message key with its $1, $2… arguments. */
export type MessageFn = (key: string, args?: (string | number)[]) => string;

export interface DiffChanges {
    missing: string[];
    added: string[];
}

export interface Backup {
    ok: true;
    lines: string[];
    file: string;
}

export type BackupResult = Backup | { ok: false; reason: string };

export interface KeptBackup {
    file: string;
    date: string;
    lines: string[];
}

export interface RiskyChange {
    command: string;
    /** The line of the backup, null for a default value, "tab" for a tab setting (MSP). */
    before: string | null;
}

export interface VerifyResult {
    checked: number;
    mismatches: string[];
    unchecked: number;
}

export interface SaveResult extends Partial<VerifyResult> {
    ok: boolean;
    reason?: string;
    error?: unknown;
    verified?: boolean;
    lost?: boolean;
    pending?: boolean;
    after?: string[];
}

export interface PendingVerification {
    uid: string;
    commands: string[];
    backupLines: string[];
    file: string;
    date?: string;
}

export interface PendingResult extends Partial<VerifyResult> {
    verified: boolean;
    lost: boolean;
    file: string;
}

type KeyValueStorage = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;

type CliSend = (command: string) => Promise<string[]>;

function defaultStorage(): KeyValueStorage | undefined {
    return globalThis.localStorage;
}

/** Setting lines of a "diff all", comparable from one read to the next (no comments, no identity lines). */
export function settingLines(lines: readonly unknown[] | null | undefined): string[] {
    return (lines ?? [])
        .map((l) => String(l).trim())
        .filter(
            (l) =>
                l &&
                !l.startsWith("#") &&
                !/^(batch|defaults|save|board_name|manufacturer_id|mcu_id|signature|diff|dump|version)\b/i.test(l),
        );
}

export function compareDiffs(before: readonly unknown[], after: readonly unknown[]): DiffChanges {
    const a = new Set(settingLines(before));
    const b = new Set(settingLines(after));
    return { missing: [...a].filter((l) => !b.has(l)), added: [...b].filter((l) => !a.has(l)) };
}

/**
 * Configuration lost after saving: the read is not usable, or most settings of the backup are gone (board back to
 * factory settings).
 */
export function looksLost(backup: readonly unknown[], after: readonly unknown[]): boolean {
    if (!isUsableDiff(after)) {
        return true;
    }
    const before = settingLines(backup).length;
    return before >= 10 && settingLines(after).length < before / 2;
}

export function backupFileName(label: string | null | undefined, date = new Date()): string {
    const d = date.toISOString().replace(/[:T]/g, "-").slice(0, 19);
    return `${String(label || "board").replace(/[^A-Za-z0-9_-]+/g, "_")}_backup_before_sending_${d}.txt`;
}

function download(name: string, lines: readonly string[]): void {
    if (typeof document === "undefined") {
        return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([`${lines.join("\n")}\n`], { type: "text/plain" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function errorText(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return String(error);
}

/** "diff all" of the connected board, saved on the computer. */
export async function backupBeforeWrite(label?: string | null): Promise<BackupResult> {
    if (!isMspCliSupported()) {
        return {
            ok: false,
            reason: `firmware too old (${MIN_FC_VERSION_FOR_MSP_CLI} or newer is needed)`,
        };
    }
    let lines: string[];
    try {
        lines = await send("diff all", { timeoutMs: 20000 });
    } catch (e) {
        return { ok: false, reason: errorText(e) };
    }
    if (!isUsableDiff(lines)) {
        return { ok: false, reason: "diff all unreadable" };
    }
    const file = backupFileName(label);
    // Kept in the browser too: the download can be blocked without the app knowing.
    keepBackup(file, lines);
    download(file, lines);
    return { ok: true, lines, file };
}

const BACKUPS_KEY = "betaflight-backups-before-sending";
export const MAX_KEPT_BACKUPS = 10;

function isKeptBackup(value: unknown): value is KeptBackup {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const backup = value as Partial<KeptBackup>;
    return typeof backup.file === "string" && Array.isArray(backup.lines);
}

/** Backups made before sending, kept in the browser (the last ten). */
export function keptBackups(storage = defaultStorage()): KeptBackup[] {
    try {
        const list: unknown = JSON.parse(storage?.getItem(BACKUPS_KEY) ?? "[]");
        if (!Array.isArray(list)) {
            return [];
        }
        return list.filter(isKeptBackup);
    } catch {
        return [];
    }
}

export function keepBackup(file: string, lines: string[], storage = defaultStorage()): void {
    const list = [{ file, date: new Date().toISOString(), lines }, ...keptBackups(storage)].slice(0, MAX_KEPT_BACKUPS);
    try {
        storage?.setItem(BACKUPS_KEY, JSON.stringify(list));
    } catch {
        // Storage full or unavailable: the downloaded file stays the backup.
    }
}

export function downloadKeptBackup(backup: KeptBackup): void {
    download(backup.file, backup.lines);
}

/**
 * power_guard_current from 1 to 9 A limits the throttle almost at once: the quad cannot fly. 0 means off.
 * Returns the low value found, or null.
 */
export const LOW_CURRENT_LIMIT_A = 10;
export function lowCurrentLimit(commands: readonly unknown[] | null | undefined): number | null {
    for (const command of commands ?? []) {
        const m = String(command)
            .trim()
            .match(/^set\s+power_guard_current\s*=\s*(\d+)\s*$/i);
        if (m && Number(m[1]) > 0 && Number(m[1]) < LOW_CURRENT_LIMIT_A) {
            return Number(m[1]);
        }
    }
    return null;
}

const RISKY_SET =
    /^set\s+(failsafe_\w+|yaw_motors_reversed|motor_output_reordering|3d_\w+|motor_pwm_protocol|align_board_\w+|small_angle|runaway_takeoff_\w+|mixer_type|min_command|max_throttle|dshot_idle_value|gyro_\w*sensor_align\w*|ap_rx_loss_policy)\s*=/i;
const RISKY_LINE = /^(mixer|mmix|smix|resource|timer|dma|map|aux|rxfail|serial)\b|^feature\s+-?(3D|MOTOR_STOP)\b/i;

// PID: asked only for a large change (more than 50 % from the previous value, or an arrival value outside the usual
// range), not for fine tuning.
const PID_SET = /^set\s+((?:p|i|d|f|d_max)_(?:roll|pitch|yaw)|pidsum_limit(?:_yaw)?)\s*=\s*(-?\d+)/i;
export const PID_USUAL_MAX = 150;
/**
 * Firmware defaults (src/main/flight/pid.h, Betaflight 2026.6.2). A PID left at its default is not in the diff all;
 * it is then compared with this value.
 */
export const PID_DEFAULTS: Record<string, number> = {
    p_roll: 45,
    i_roll: 80,
    d_roll: 30,
    f_roll: 120,
    d_max_roll: 40,
    p_pitch: 47,
    i_pitch: 84,
    d_pitch: 34,
    f_pitch: 125,
    d_max_pitch: 46,
    p_yaw: 45,
    i_yaw: 80,
    d_yaw: 0,
    f_yaw: 120,
    d_max_yaw: 0,
    pidsum_limit: 500,
    pidsum_limit_yaw: 400,
};

const PROFILE_HEADER = /^(profile|rateprofile|battery_profile|osd_profile)\s+(\d+)$/i;

/** Lines of the backup in the section of PID profile N; all the lines when the profile is unknown. */
function profileSectionLines(before: readonly string[], profile: number | null): readonly string[] {
    if (profile === null) {
        return before;
    }
    const out: string[] = [];
    let inside = false;
    for (const l of before) {
        const h = l.match(PROFILE_HEADER);
        if (h) {
            inside = h[1].toLowerCase() === "profile" && Number(h[2]) === profile;
        } else if (inside) {
            out.push(l);
        }
    }
    return out;
}

/** Active PID profile of the backup: its last "profile N" line ("restore original profile selection"). */
export function activePidProfile(before: readonly string[]): number | null {
    let active: number | null = null;
    for (const l of before) {
        const h = l.match(PROFILE_HEADER);
        if (h && h[1].toLowerCase() === "profile") {
            active = Number(h[2]);
        }
    }
    return active;
}

/** PIDs belong to a profile: the value before is the one of the backup in that profile, else the firmware default. */
function pidBefore(
    name: string,
    all: readonly string[],
    profile: number | null,
): { line: string | null; value: number } {
    const before = profileSectionLines(all, profile);
    const line = before.find((l) => new RegExp(`^set\\s+${name}\\s*=`, "i").test(l)) ?? null;
    if (line) {
        return { line, value: Number(line.split("=")[1]) };
    }
    const def = PID_DEFAULTS[name];
    if (def === undefined) {
        return { line: null, value: Number.NaN };
    }
    return { line: `set ${name} = ${def} (default value)`, value: def };
}

export function pidChangeIsLarge(before: number, after: number): boolean {
    if (!Number.isFinite(after)) {
        return false;
    }
    if (!Number.isFinite(before)) {
        return after > PID_USUAL_MAX;
    }
    if (before === 0) {
        return after > 0 && after > PID_USUAL_MAX / 3;
    }
    return Math.abs(after - before) / Math.abs(before) > 0.5 || (after > PID_USUAL_MAX && after !== before);
}

/**
 * MSP_SET_PID (PID tab, offline board): 3 bytes P, I, D per axis (roll, pitch, yaw), compared with the
 * "set p_/i_/d_<axis>" of the backup, with the same threshold as the CLI commands.
 */
export function pidMspRisky(
    bytes: readonly number[] | null | undefined,
    backupLines: readonly unknown[],
    profile: number | null = null,
): RiskyChange[] {
    const before = settingLines(backupLines);
    const inProfile = profile ?? activePidProfile(before);
    const axes = ["roll", "pitch", "yaw"];
    const terms = ["p", "i", "d"];
    const out: RiskyChange[] = [];
    axes.forEach((axis, a) => {
        terms.forEach((t, k) => {
            const value = bytes?.[a * 3 + k];
            if (value === undefined || !Number.isFinite(value)) {
                return;
            }
            const name = `${t}_${axis}`;
            const b = pidBefore(name, before, inProfile);
            if (pidChangeIsLarge(b.value, value)) {
                out.push({ command: `set ${name} = ${value} (PID tab)`, before: b.line });
            }
        });
    });
    return out;
}

/** Words that name the same setting: "resource MOTOR 1", "aux 0", "mmix 0", "rxfail 3", "mixer", "feature 3D". */
function settingKey(words: readonly string[]): string[] {
    if (/^(resource|timer|dma)$/i.test(words[0])) {
        return words.slice(0, 3);
    }
    if (/^(mixer|map|feature)$/i.test(words[0])) {
        return words.slice(0, 1);
    }
    return words.slice(0, 2);
}

function previousLine(c: string, before: readonly string[]): string | null {
    const words = c.split(/\s+/);
    if (/^feature$/i.test(words[0])) {
        const featureName = (words[1] ?? "").replace(/^-/, "");
        return before.filter((l) => new RegExp(`^feature\\s+-?${featureName}\\b`, "i").test(l)).join(" · ") || null;
    }
    const prefix = settingKey(words).join(" ").toLowerCase();
    return before.find((l) => l.toLowerCase() === prefix || l.toLowerCase().startsWith(`${prefix} `)) ?? null;
}

/** Risky commands (motors, mixer, resources, failsafe, arming, orientation) with their value before, from the backup. */
export function riskyChanges(
    commands: readonly unknown[] | null | undefined,
    backupLines: readonly unknown[],
    startProfile: number | null = null,
): RiskyChange[] {
    const before = settingLines(backupLines);
    const out: RiskyChange[] = [];
    // PID profile the next settings go to: the active one, then each "profile N" of the list
    let profile = startProfile ?? activePidProfile(before);
    for (const command of commands ?? []) {
        const c = String(command).trim();
        const selection = c.match(/^profile\s+(\d+)$/i);
        if (selection) {
            profile = Number(selection[1]);
            continue;
        }
        let previous: string | null;
        const set = c.match(/^set\s+(\w+)\s*=/i);
        const pid = c.match(PID_SET);
        if (pid) {
            const b = pidBefore(pid[1].toLowerCase(), before, profile);
            previous = b.line;
            if (!pidChangeIsLarge(b.value, Number(pid[2]))) {
                continue;
            }
        } else if (set && (RISKY_SET.test(c) || lowCurrentLimit([c]) !== null)) {
            const name = set[1].toLowerCase();
            previous = before.find((l) => new RegExp(`^set\\s+${name}\\s*=`, "i").test(l)) ?? null;
        } else if (RISKY_LINE.test(c)) {
            previous = previousLine(c, before);
        } else {
            continue;
        }
        if (previous !== c) {
            out.push({ command: c, before: previous });
        }
    }
    return out;
}

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readBack(name: string, getFn: CliSend): Promise<string[] | null | undefined> {
    // Right after the reboot, the CLI may not answer yet: up to 3 tries.
    let reply: string[] | null | undefined = null;
    for (let attempt = 0; attempt < 3 && reply === null; attempt++) {
        try {
            reply = await getFn(`get ${name}`);
        } catch {
            reply = null;
            if (attempt < 2) {
                await wait(1000);
            }
        }
    }
    return reply;
}

/**
 * Settings sent, read back after saving: each "set x = v" outside a profile change is read back by "get x"; the
 * other lines are looked for in the "diff all" read back, a setting of a profile in that profile's section.
 */
export async function verifySent(
    commands: readonly unknown[] | null | undefined,
    afterDiff: readonly unknown[],
    getFn: CliSend = (c) => send(c, { timeoutMs: 5000 }),
): Promise<VerifyResult> {
    const after = new Set(withContext(settingLines(afterDiff)).map((l) => `${l.context}|${l.line}`.toLowerCase()));
    const result: VerifyResult = { checked: 0, mismatches: [], unchecked: 0 };
    let profile = "";
    for (const command of commands ?? []) {
        const c = String(command).trim();
        if (/^(profile|rateprofile|battery_profile|osd_profile)\s+\d+$/i.test(c)) {
            profile = c;
            continue;
        }
        const set = c.match(/^set\s+(\w+)\s*=\s*(.*)$/i);
        // A setting of a profile is looked for in the diff, in the section of that same profile.
        let context = "";
        if (set) {
            context = profile;
        }
        if (set && !profile) {
            const reply = await readBack(set[1], getFn);
            if (reply === null) {
                result.unchecked++;
                continue;
            }
            const line = (reply ?? []).map(String).find((l) => l.toLowerCase().startsWith(`${set[1].toLowerCase()} =`));
            let value: string | null = null;
            if (line) {
                value = line.slice(line.indexOf("=") + 1).trim();
            }
            result.checked++;
            if (value === null || value.toLowerCase() !== set[2].trim().toLowerCase()) {
                result.mismatches.push(`${set[1]}: sent ${set[2].trim()}, read back ${value ?? "?"}`);
            }
        } else if (after.has(`${context}|${c}`.toLowerCase())) {
            result.checked++;
        } else {
            result.unchecked++;
        }
    }
    return result;
}

function waitFor(test: () => boolean, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
        const t0 = Date.now();
        const tick = () => {
            if (test()) {
                resolve(true);
            } else if (Date.now() - t0 > timeoutMs) {
                resolve(false);
            } else {
                setTimeout(tick, 250);
            }
        };
        tick();
    });
}

/** "save", reconnection, then read back. */
export async function saveAndVerify(
    backupLines: string[],
    { timeoutMs = 45000, commands = [] as string[], file = "" } = {},
): Promise<SaveResult> {
    // The read back happens at the board's next connection when the app does not reconnect by itself.
    const uid = boardIdentity(useFlightControllerStore().config ?? {}).uid;
    const saved = await saveAndReconnect();
    if (!saved.ok) {
        return { ok: false, reason: "save", error: saved.error };
    }
    const state = () => getConnectionState().state;
    const restarted = await waitFor(() => state() !== State.CONNECTED, 8000);
    // Link never cut: the board did not reboot, the save is not confirmed (the changes may only be in RAM).
    if (!restarted) {
        return {
            ok: false,
            reason: "save",
            error: 'the board did not reboot after "save": save not confirmed, unplug then plug it back and check',
        };
    }
    // Reconnection, or the reconnection given up (app back to idle for several seconds).
    let idleSince: number | null = null;
    await waitFor(() => {
        const s = state();
        if (s === State.IDLE || s === State.FAILED) {
            idleSince ??= Date.now();
        } else {
            idleSince = null;
        }
        return s === State.CONNECTED || (idleSince !== null && Date.now() - idleSince > 6000);
    }, timeoutMs);
    const back = state() === State.CONNECTED;
    if (!back) {
        // Auto-connect off: the app does not reconnect after the reboot. The read back waits for this board's next
        // connection.
        savePendingVerification({ uid, commands, backupLines, file });
        return { ok: true, verified: false, lost: false, pending: Boolean(uid) };
    }
    // Let the app finish its reads before opening the CLI.
    await wait(2000);
    let after: string[];
    try {
        after = await send("diff all", { timeoutMs: 20000 });
    } catch {
        savePendingVerification({ uid, commands, backupLines, file });
        return { ok: true, verified: false, lost: false, pending: Boolean(uid) };
    }
    const lost = looksLost(backupLines, after);
    let check: VerifyResult = { checked: 0, mismatches: [], unchecked: 0 };
    if (!lost && commands.length) {
        try {
            check = await verifySent(commands, after);
        } catch {
            check = { checked: 0, mismatches: [], unchecked: commands.length };
        }
    }
    return { ok: true, verified: true, lost, after, ...check };
}

/** MSP codes of the tabs that touch the motors, mixer, failsafe, arming or orientation. */
export const RISKY_MSP_NAMES = [
    "MSP_SET_MIXER_CONFIG",
    "MSP_SET_MOTOR_CONFIG",
    "MSP_SET_MOTOR_3D_CONFIG",
    "MSP2_SET_MOTOR_OUTPUT_REORDERING",
    "MSP_SET_FAILSAFE_CONFIG",
    "MSP_SET_FEATURE_CONFIG",
    "MSP_SET_BOARD_ALIGNMENT_CONFIG",
    "MSP_SET_MODE_RANGE",
    "MSP_SET_ARMING_CONFIG",
    "MSP_SET_RX_MAP",
    "MSP_SET_RXFAIL_CONFIG",
    "MSP_SET_ADVANCED_CONFIG",
    "MSP_SET_SENSOR_ALIGNMENT",
    "MSP_SET_PID_ADVANCED",
    "MSP_SET_ACC_TRIM",
];

function beforeLabel(before: string | null, msg: MessageFn): string {
    if (before === null) {
        return msg("offlineRiskyDefault");
    }
    if (before === "tab") {
        return msg("offlineRiskyTabSetting");
    }
    return before;
}

export function riskyQuestion(risky: readonly RiskyChange[], msg: MessageFn): string {
    const lines = risky
        .map((r) => `• ${r.command}\n   ${msg("offlineRiskyBefore", [beforeLabel(r.before, msg)])}`)
        .join("\n");
    return msg("offlineRiskyConfirm", [lines]);
}

export interface VerificationOutcome extends Partial<VerifyResult> {
    verified?: boolean;
    lost?: boolean;
    pending?: boolean;
}

export function verificationMessage(saved: VerificationOutcome, file: string, msg: MessageFn): string {
    if (saved.lost) {
        return msg("offlineSentLost", [file]);
    }
    if (!saved.verified) {
        if (saved.pending) {
            return msg("offlineVerifyPending", [file]);
        }
        return msg("offlineSentNotVerified", [file]);
    }
    if (saved.mismatches?.length) {
        return msg("offlineVerifyMismatch", [saved.mismatches.length, saved.mismatches.slice(0, 5).join(" ; "), file]);
    }
    if (!saved.checked) {
        // CLI settings not read back (board silent): not "in place"; tab settings only: to check on screen.
        if (saved.unchecked) {
            return msg("offlineVerifyNotRead", [saved.unchecked, file]);
        }
        return msg("offlineVerifyNone");
    }
    if (saved.unchecked) {
        return msg("offlineVerifyPartial", [saved.checked, saved.unchecked]);
    }
    return msg("offlineVerifyAllOk", [saved.checked]);
}

/** One read back waits at most (the last write), done at the same board's next connection. */
const PENDING_KEY = "betaflight-pending-verification";

export function savePendingVerification(
    { uid, commands, backupLines, file }: PendingVerification,
    storage = defaultStorage(),
): void {
    if (!uid) {
        return;
    }
    try {
        storage?.setItem(
            PENDING_KEY,
            JSON.stringify({ uid, commands, backupLines, file, date: new Date().toISOString() }),
        );
    } catch {
        // Storage unavailable: the message then asks to check with diff all.
    }
}

export function takePendingVerification(uid: string, storage = defaultStorage()): PendingVerification | null {
    try {
        const p = JSON.parse(storage?.getItem(PENDING_KEY) ?? "null") as PendingVerification | null;
        if (!p || !uid || p.uid !== uid) {
            return null;
        }
        storage?.removeItem?.(PENDING_KEY);
        return p;
    } catch {
        return null;
    }
}

/** Read back of the connected board if a write waits for it, or null when nothing waits for this board. */
export async function runPendingVerification(
    uid: string,
    {
        sendFn = (c: string) => send(c, { timeoutMs: 20000 }),
        storage,
    }: { sendFn?: CliSend; storage?: KeyValueStorage } = {},
): Promise<PendingResult | null> {
    const p = takePendingVerification(uid, storage ?? defaultStorage());
    if (!p) {
        return null;
    }
    let after: string[];
    try {
        after = await sendFn("diff all");
    } catch {
        return { verified: false, lost: false, file: p.file };
    }
    const lost = looksLost(p.backupLines, after);
    let check: VerifyResult = { checked: 0, mismatches: [], unchecked: 0 };
    if (!lost) {
        check = await verifySent(p.commands, after, (c) => sendFn(c));
    }
    return { verified: true, lost, ...check, file: p.file };
}
