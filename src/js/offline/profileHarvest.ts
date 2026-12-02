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
 * PID and rate profiles in the PID tab of the offline board. At the harvest, each profile is selected in turn
 * (MSP_SELECT_SETTING only changes the profile in RAM: nothing is saved on the board), its replies are kept, then the
 * active profiles are selected again. Offline, selecting a profile in the tab shows that profile; the selection is
 * kept for sending as "profile N" / "rateprofile N".
 */

import type { Recording } from "./board";
import { fromHex, hex } from "./frames";
import { currentProfiles, harvestedProfiles } from "./profiles";

export type ProfileKind = "pid" | "rate";
type Pair = Record<ProfileKind, number>;
type Replies = Record<string, string>;
type Names = Readonly<Record<string, number>>;

export interface HarvestedProfiles {
    count: Pair;
    pid: Record<number, Replies>;
    rate: Record<number, Replies>;
}

export interface ProfileIo {
    select(value: number): Promise<unknown>;
    /** Profiles the board says it shows (MSP_STATUS_EX). */
    shown(): Promise<Pair>;
    /** Reply of a read (hex), or null when the board refused it. */
    read(code: number, param: string): Promise<string | null>;
}

export const RATE_FLAG = 0x80;
export const BATTERY_FLAG = 0x40;
const KINDS: ProfileKind[] = ["pid", "rate"];
// Reads that depend on the PID profile or on the rate profile (src/main/msp/msp.c: currentPidProfile,
// currentControlRateProfile); MSP2_GET_TEXT only for the profile names.
const READS: Record<ProfileKind, string[]> = {
    pid: ["MSP_PID", "MSP_PID_ADVANCED", "MSP_FILTER_CONFIG", "MSP_SIMPLIFIED_TUNING"],
    rate: ["MSP_RC_TUNING"],
};
const TEXT_NAME: Record<ProfileKind, string> = { pid: "03", rate: "04" };
// MSP_STATUS and MSP_STATUS_EX: byte of the PID profile, and of the rate profile (MSP_STATUS_EX only)
const STATUS_PID_BYTE = 10;
const STATUS_RATE_BYTE = 14;
// Bytes of the PID profile in the replies that mix profile and common settings. MSP_FILTER_CONFIG: D-term filters
// and yaw lowpass belong to the profile; gyro filters, notches and RPM filter are common. MSP_SIMPLIFIED_TUNING:
// simplified PIDs and D-term filters (bytes 0 to 34) belong to the profile; simplified gyro filters are common.
const FILTER_PROFILE_BYTES = [1, 2, 3, 4, 9, 10, 11, 12, 17, 26, 27, 28, 33, 34, 35, 36, 47];
const SIMPLIFIED_PROFILE_BYTES = Array.from({ length: 35 }, (_, i) => i);

function splitKey(k: string): [number, string] {
    const at = k.indexOf(":");
    return [Number(k.slice(0, at)), k.slice(at + 1)];
}

function selectValue(kind: ProfileKind, n: number): number {
    if (kind === "rate") {
        return n | RATE_FLAG;
    }
    return n;
}

function cliName(kind: ProfileKind): string {
    if (kind === "rate") {
        return "rateprofile";
    }
    return "profile";
}

/** Keys ("code:parameters") of the harvested reads that belong to a kind of profile. */
export function profileKeys(msp: Replies, names: Names, kind: ProfileKind): string[] {
    const codes = READS[kind].map((n) => names[n]).filter((c) => c !== undefined);
    return Object.keys(msp).filter((k) => {
        const [code, param] = splitKey(k);
        return codes.includes(code) || (code === names.MSP2_GET_TEXT && param === TEXT_NAME[kind]);
    });
}

/**
 * Replies of every profile that is not active, when the board answered all its reads. The active profiles are
 * selected again, even after an error.
 */
export async function harvestProfiles({
    msp,
    names,
    active,
    counts,
    io,
}: {
    msp: Replies;
    names: Names;
    active: Pair;
    counts: Pair;
    io: ProfileIo;
}): Promise<HarvestedProfiles> {
    const out: HarvestedProfiles = { count: { ...counts }, pid: {}, rate: {} };
    try {
        for (const kind of KINDS) {
            const keys = profileKeys(msp, names, kind);
            for (let n = 0; n < counts[kind]; n++) {
                if (n === active[kind]) {
                    continue;
                }
                await io.select(selectValue(kind, n));
                // an armed board ignores a PID profile selection: the replies would be those of another profile
                if ((await io.shown())[kind] !== n) {
                    throw new Error(`The board did not select ${cliName(kind)} ${n}: disarm it and harvest again.`);
                }
                const values: Replies = {};
                for (const k of keys) {
                    const v = await io.read(...splitKey(k));
                    if (v !== null) {
                        values[k] = v;
                    }
                }
                // a profile with a refused read is left out: the tab would show the active profile's value instead
                if (Object.keys(values).length === keys.length) {
                    out[kind][n] = values;
                }
            }
        }
    } finally {
        await io.select(selectValue("pid", active.pid));
        await io.select(selectValue("rate", active.rate));
    }
    return out;
}

function pair(p: { profile: number; rateprofile: number } | null): Pair | null {
    if (!p) {
        return null;
    }
    return { pid: p.profile, rate: p.rateprofile };
}

/** Profiles shown offline: the harvested active ones, then each selection kept for sending. */
export function viewedProfiles(rec: Recording): Pair | null {
    return pair(currentProfiles(rec));
}

/**
 * Profile selection asked by the tab (MSP_SELECT_SETTING): the CLI line kept for sending, or null when refused. On
 * purpose, a missing profile or a battery profile is refused, where the real board would select profile 0.
 */
export function selectProfile(rec: Recording, value: number): string | null {
    if (!rec.profiles || !harvestedProfiles(rec) || value & BATTERY_FLAG) {
        return null;
    }
    let kind: ProfileKind = "pid";
    if (value & RATE_FLAG) {
        kind = "rate";
    }
    const n = value & ~RATE_FLAG;
    const active = pair(harvestedProfiles(rec));
    if (n >= rec.profiles.count[kind] || (n !== active?.[kind] && !rec.profiles[kind][n])) {
        return null;
    }
    return `${cliName(kind)} ${n}`;
}

function statusReply(base: string, code: number, names: Names, view: Pair): string {
    const b = fromHex(base);
    if (b.length > STATUS_PID_BYTE) {
        b[STATUS_PID_BYTE] = view.pid;
    }
    if (code === names.MSP_STATUS_EX && b.length > STATUS_RATE_BYTE) {
        b[STATUS_RATE_BYTE] = view.rate;
    }
    return hex(b);
}

/** Reply (hex) shown offline for the key k, after the profiles shown; undefined: the usual reply. */
export function profileResponse(rec: Recording, names: Names, k: string): string | undefined {
    const view = viewedProfiles(rec);
    const active = pair(harvestedProfiles(rec));
    if (!view || !active || !rec.profiles) {
        return undefined;
    }
    const [code] = splitKey(k);
    if (code === names.MSP_STATUS || code === names.MSP_STATUS_EX) {
        const base = rec.msp[k] ?? rec.msp[`${code}:`];
        if (base === undefined) {
            return undefined;
        }
        return statusReply(base, code, names, view);
    }
    for (const kind of KINDS) {
        const value = rec.profiles[kind][view[kind]]?.[k];
        if (view[kind] !== active[kind] && value !== undefined) {
            return value;
        }
    }
    return undefined;
}

/**
 * A write made offline while another profile than the active one is shown: it changes the replies of that profile,
 * not those of the active one. apply(copy) applies the write as usual; returns its result (true: the read is up to
 * date), or null when the active profiles are shown (the write is then applied as usual).
 */
export function applyToViewedProfile(
    rec: Recording,
    names: Names,
    apply: (copy: Pick<Recording, "msp" | "cli">) => boolean,
): boolean | null {
    const view = viewedProfiles(rec);
    const active = pair(harvestedProfiles(rec));
    const profiles = rec.profiles;
    if (!view || !active || !profiles || (view.pid === active.pid && view.rate === active.rate)) {
        return null;
    }
    const owner: Record<string, ProfileKind> = {};
    for (const kind of KINDS) {
        for (const k of profileKeys(rec.msp, names, kind)) {
            owner[k] = kind;
        }
    }
    const shown: Replies = { ...rec.msp };
    for (const k of Object.keys(owner)) {
        shown[k] = profileResponse(rec, names, k) ?? shown[k];
    }
    const copy = { msp: { ...shown }, cli: rec.cli };
    const ok = apply(copy);
    for (const [k, v] of Object.entries(copy.msp)) {
        if (v === shown[k]) {
            continue;
        }
        const kind = owner[k];
        if (kind && view[kind] !== active[kind]) {
            profiles[kind][view[kind]] ??= {};
            profiles[kind][view[kind]][k] = v;
        } else {
            rec.msp[k] = v;
        }
    }
    return ok;
}

function ownBytes(names: Names, code: number): Set<number> | null {
    if (code === names.MSP_FILTER_CONFIG) {
        return new Set(FILTER_PROFILE_BYTES);
    }
    if (code === names.MSP_SIMPLIFIED_TUNING) {
        return new Set(SIMPLIFIED_PROFILE_BYTES);
    }
    return null;
}

/**
 * After a write: the common settings (gyro filters…) of the profile shown are copied into the reply of every PID
 * profile, so that selecting another profile does not show their old value.
 */
export function shareCommonBytes(rec: Recording, names: Names): void {
    const profiles = rec.profiles;
    if (!profiles) {
        return;
    }
    for (const k of Object.keys(rec.msp)) {
        const own = ownBytes(names, splitKey(k)[0]);
        if (!own) {
            continue;
        }
        const src = fromHex(profileResponse(rec, names, k) ?? rec.msp[k]);
        const copy = (target: string): string => {
            const t = fromHex(target);
            for (let i = 0; i < Math.min(t.length, src.length); i++) {
                if (!own.has(i)) {
                    t[i] = src[i];
                }
            }
            return hex(t);
        };
        rec.msp[k] = copy(rec.msp[k]);
        for (const replies of Object.values(profiles.pid)) {
            if (replies[k] !== undefined) {
                replies[k] = copy(replies[k]);
            }
        }
    }
}
