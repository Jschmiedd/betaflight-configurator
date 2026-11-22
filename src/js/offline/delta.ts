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
 * Simulated board (real firmware in the browser). What changed between the harvested real board and the simulated
 * board set up offline is read by comparing their "dump all": each line of the simulated board that is not in the
 * real board is a command to send, in dump order, preceded by the profile it applies to.
 */

// Lines never sent: chip and board identity, batch commands, and what only the real board can measure (sensor
// calibrations, flight counters): the simulated board must never overwrite them.
const IGNORED =
    /^(mcu_id|signature|board_name|manufacturer_id|batch|defaults|save|dump|diff|version)\b|^set (acc_calibration|mag_calibration|gyro_calibration\w*|stats_\w+) =/;
// Profile selection (the dump writes them before the settings of that profile).
const PROFILE = /^(profile|rateprofile|battery_profile|osd_profile)\s+\d+$/;

interface LineInContext {
    line: string;
    context: string;
}

/** Lines of a "dump all" or "diff all": no comments, no empty lines, no CLI prompt. */
export function dumpLines(text: unknown): string[] {
    return String(text ?? "")
        .replaceAll("\r", "")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#") && l !== "#");
}

/** Each line with the profile it applies to (the last profile selected before it). */
export function withContext(lines: readonly string[]): LineInContext[] {
    const out: LineInContext[] = [];
    let current = "";
    for (const line of lines) {
        if (PROFILE.test(line)) {
            current = line;
            continue;
        }
        let context = "";
        if (line.startsWith("set ")) {
            context = current;
        }
        out.push({ line, context });
    }
    return out;
}

/** Profile selected at the end of the dump for each kind (the board's active profile): { profile: "profile 3", … }. */
function finalSelection(lines: readonly string[]): Record<string, string> {
    const selection: Record<string, string> = {};
    for (const line of lines) {
        if (PROFILE.test(line)) {
            selection[line.split(/\s+/)[0]] = line;
        }
    }
    return selection;
}

/** Commands that take the real board from `realDump` to `simDump` ("dump all" texts). */
export function dumpDelta(realDump: unknown, simDump: unknown): string[] {
    const realLines = dumpLines(realDump);
    const simLines = dumpLines(simDump);
    const real = new Set(withContext(realLines).map((e) => `${e.context}\n${e.line}`));
    const commands: string[] = [];
    const active: Record<string, string> = {};
    for (const { line, context } of withContext(simLines)) {
        if (IGNORED.test(line) || real.has(`${context}\n${line}`)) {
            continue;
        }
        // the profile of this setting first, when not already selected
        if (context) {
            const kind = context.split(/\s+/)[0];
            if (active[kind] !== context) {
                commands.push(context);
                active[kind] = context;
            }
        }
        commands.push(line);
    }
    // Features switched off: "dump all" lists every feature off ("feature -X") then the features on ("feature X");
    // a feature on in the real board and no longer on the simulated board therefore does not show above.
    const simSet = new Set(simLines);
    for (const line of realLines) {
        const m = /^feature\s+([A-Z0-9_]+)$/.exec(line);
        if (m && !simSet.has(line)) {
            commands.push(`feature -${m[1]}`);
        }
    }
    // Active profiles at the end: those of the simulated board (restored, or changed offline).
    const realFinal = finalSelection(realLines);
    for (const [kind, sel] of Object.entries(finalSelection(simLines))) {
        let changed: boolean;
        if (active[kind]) {
            changed = active[kind] !== sel;
        } else {
            changed = realFinal[kind] !== sel;
        }
        if (changed) {
            commands.push(sel);
        }
    }
    return commands;
}
