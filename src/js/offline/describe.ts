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
 * What will go to the real board, readable before confirming the sending of the prepared changes:
 *  - simulated board: the CLI commands (gap between the "dump all");
 *  - offline board replaying the harvest: the MSP writes, by name.
 */

import { codeNames, type CodeTable, type Recording } from "./board";

const MAX_LINES = 40;
const PROFILE = /^(profile|rateprofile)\s+(\d+)$/;

export interface PreparedDescription {
    lines: string[];
    more: number;
    /** Active profiles of the real board after sending (numbered from 1 as in the app), when the commands change them. */
    profiles: { pid: number | null; rates: number | null } | null;
}

type DescribedRecording = Pick<Partial<Recording>, "simulated" | "board" | "writes">;

function laterProfiles(rec: DescribedRecording | null | undefined, commands: readonly string[]) {
    // active profile at the end: the last selection of each kind
    let pid: number | null = null;
    let rates: number | null = null;
    for (const c of commands) {
        const m = PROFILE.exec(c.trim());
        if (m) {
            if (m[1] === "profile") {
                pid = Number(m[2]);
            } else {
                rates = Number(m[2]);
            }
        }
    }
    const before = rec?.board ?? {};
    const pidChange = pid !== null && Number.isInteger(before.pidProfile) && pid !== before.pidProfile;
    const ratesChange = rates !== null && Number.isInteger(before.rateProfile) && rates !== before.rateProfile;
    if (!pidChange && !ratesChange) {
        return null;
    }
    const profiles: { pid: number | null; rates: number | null } = { pid: null, rates: null };
    if (pidChange && pid !== null) {
        profiles.pid = pid + 1;
    }
    if (ratesChange && rates !== null) {
        profiles.rates = rates + 1;
    }
    return profiles;
}

export function describePrepared(
    rec: DescribedRecording | null | undefined,
    table: CodeTable | null | undefined,
): PreparedDescription {
    const commands = rec?.simulated?.commands ?? [];
    let all: string[];
    let profiles: PreparedDescription["profiles"] = null;
    if (commands.length) {
        all = [...commands];
        profiles = laterProfiles(rec, commands);
    } else {
        const names = Object.fromEntries(Object.entries(codeNames(table ?? {})).map(([k, v]) => [v, k]));
        all = (rec?.writes ?? []).map((w) => {
            if ("cli" in w) {
                return w.cli;
            }
            return names[w.code] ?? `MSP ${w.code}`;
        });
    }
    return { lines: all.slice(0, MAX_LINES), more: Math.max(0, all.length - MAX_LINES), profiles };
}
