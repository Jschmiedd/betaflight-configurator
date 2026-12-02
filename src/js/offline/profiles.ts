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
 * PID and rate profiles on the offline board. The harvested "dump all" holds the values of every profile, so the
 * offline CLI can select a profile ("profile N", "rateprofile N") and tune it; sending then selects the harvested
 * active profiles again at the end.
 */

import type { Recording, Write } from "./board";

type Kind = "profile" | "rateprofile";
type Profiles = Record<Kind, number>;

const SWITCH = /^(profile|rateprofile)\s+(\d+)$/i;
// Battery and OSD profiles close the section before them: their settings are neither PID nor rates.
const OTHER_PROFILE = /^(battery_profile|osd_profile)\s+\d+$/i;
const SET = /^set\s+(\w+)\s*=\s*(.*)$/i;
/** Without a harvested "dump all": 4 profiles, like the firmware. */
export const PROFILE_COUNT = 4;

interface Sections {
    scope: Record<string, Kind>;
    values: Record<string, Record<string, string>>;
}

function cliOf(write: Write): string {
    if ("cli" in write) {
        return write.cli.trim();
    }
    return "";
}

function switchOf(line: string): { kind: Kind; n: number } | null {
    const m = line.trim().match(SWITCH);
    if (!m) {
        return null;
    }
    return { kind: m[1].toLowerCase() as Kind, n: Number(m[2]) };
}

/** Active profiles of the harvested board, as read over MSP at the harvest; null when unknown. */
export function harvestedProfiles(rec: Recording | null | undefined): Profiles | null {
    const profile = rec?.board?.pidProfile;
    const rateprofile = rec?.board?.rateProfile;
    if (!Number.isInteger(profile) || !Number.isInteger(rateprofile)) {
        return null;
    }
    return { profile: profile as number, rateprofile: rateprofile as number };
}

/** Profiles the next settings go to: the harvested ones, then every profile selection kept for sending. */
export function currentProfiles(rec: Recording | null | undefined): Profiles | null {
    const current = harvestedProfiles(rec);
    if (!current) {
        return null;
    }
    for (const w of rec?.writes ?? []) {
        const sw = switchOf(cliOf(w));
        if (sw) {
            current[sw.kind] = sw.n;
        }
    }
    return current;
}

/** Settings of every profile from the harvested "dump all". */
export function profileSections(rec: Recording | null | undefined): Sections {
    const sections: Sections = { scope: {}, values: {} };
    let section: string | null = null;
    for (const raw of rec?.cli?.["dump all"] ?? []) {
        const line = String(raw).trim();
        const sw = switchOf(line);
        if (sw) {
            section = `${sw.kind} ${sw.n}`;
            sections.values[section] ??= {};
        } else if (OTHER_PROFILE.test(line)) {
            section = null;
        } else {
            const set = line.match(SET);
            if (set && section) {
                const name = set[1].toLowerCase();
                sections.scope[name] = section.split(" ")[0] as Kind;
                sections.values[section][name] = set[2].trim();
            }
        }
    }
    return sections;
}

/** Number of profiles of a kind: sections of the harvested "dump all", otherwise PROFILE_COUNT. */
export function profileCount(rec: Recording | null | undefined, kind: Kind): number {
    const numbers = Object.keys(profileSections(rec).values)
        .filter((k) => k.startsWith(`${kind} `))
        .map((k) => Number(k.split(" ")[1]));
    if (!numbers.length) {
        return PROFILE_COUNT;
    }
    return Math.max(...numbers) + 1;
}

function profileLabel(kind: Kind): string {
    if (kind === "profile") {
        return "PID profile";
    }
    return "rate profile";
}

/** A "profile N" or "rateprofile N" typed offline: { ok, reply }, or null for any other command. */
export function profileSwitch(rec: Recording, command: string): { ok: boolean; reply: string[] } | null {
    const sw = switchOf(command);
    if (!sw) {
        return null;
    }
    if (!harvestedProfiles(rec)) {
        return {
            ok: false,
            reply: [`# ${command}: not possible offline (active profiles not harvested: harvest again)`],
        };
    }
    const count = profileCount(rec, sw.kind);
    if (sw.n >= count) {
        return { ok: false, reply: [`# ${command}: no such profile (0 to ${count - 1})`] };
    }
    return {
        ok: true,
        reply: [
            `# ${sw.kind} ${sw.n}`,
            `# (offline board: the next settings go to ${profileLabel(sw.kind)} ${sw.n}; sending selects the active profiles again at the end)`,
        ],
    };
}

/** Does "set name = …" touch a profile other than the one the tabs show (the harvested active profile)? */
export function setOutsideActive(rec: Recording, name: string): boolean {
    const kind = profileSections(rec).scope[name.toLowerCase()];
    if (!kind) {
        return false;
    }
    return currentProfiles(rec)?.[kind] !== harvestedProfiles(rec)?.[kind];
}

/** Last value of a setting in a profile: from the "dump all", then the settings kept for that profile, in order. */
function keptValue(rec: Recording, name: string, kind: Kind, wanted: number, harvested: string | undefined) {
    let value = harvested;
    const running = harvestedProfiles(rec) as Profiles;
    for (const w of rec.writes ?? []) {
        const c = cliOf(w);
        const sw = switchOf(c);
        const set = c.match(SET);
        if (sw) {
            running[sw.kind] = sw.n;
        } else if (set && set[1].toLowerCase() === name && running[kind] === wanted) {
            value = set[2].trim();
        }
    }
    return value;
}

/** "get name" of a profile setting outside the active profile: the value for the selected profile, otherwise null. */
export function profileGet(rec: Recording, command: string): string[] | null {
    const m = command.trim().match(/^get\s+(\w+)$/i);
    if (!m) {
        return null;
    }
    const name = m[1].toLowerCase();
    const { scope, values } = profileSections(rec);
    const kind = scope[name];
    const current = currentProfiles(rec);
    const harvested = harvestedProfiles(rec);
    if (!kind || !current || !harvested || current[kind] === harvested[kind]) {
        return null;
    }
    const value = keptValue(rec, name, kind, current[kind], values[`${kind} ${current[kind]}`]?.[name]);
    if (value === undefined) {
        return null;
    }
    return [`${name} = ${value}`, `# (${profileLabel(kind)} ${current[kind]}, from the harvest)`];
}

/** Lines added at the end of a sending that selects profiles: back to the harvested active profiles. */
export function restoreCommands(
    rec: Recording | null | undefined,
    writes: readonly Write[] | null | undefined,
): Write[] {
    const used = new Set<Kind>();
    for (const w of writes ?? []) {
        const sw = switchOf(cliOf(w));
        if (sw) {
            used.add(sw.kind);
        }
    }
    const active = harvestedProfiles(rec);
    if (!used.size || !active) {
        return [];
    }
    const kinds: Kind[] = ["profile", "rateprofile"];
    return kinds.filter((k) => used.has(k)).map((k) => ({ cli: `${k} ${active[k]}` }));
}

/** PID profile each write goes to, by position: the harvested active one, then each "profile N" kept, in order. */
export function pidProfileOfWrites(writes: readonly Write[], active: number | null): (number | null)[] {
    let running = active;
    return writes.map((w) => {
        const sw = switchOf(cliOf(w));
        if (sw?.kind === "profile") {
            running = sw.n;
        }
        return running;
    });
}
