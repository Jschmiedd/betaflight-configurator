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
 * Only SETTING commands may be kept offline or sent to a real board. A command that acts on the board at once
 * (motors, ESC or GPS passthrough, USB storage, bootloader, erase, sound…) is never replayed.
 */

// First word of the setting commands of the Betaflight CLI.
const SETTING_COMMANDS = new Set([
    "set",
    "feature",
    "serial",
    "aux",
    "adjrange",
    "rxrange",
    "rxfail",
    "map",
    "mixer",
    "mmix",
    "smix",
    "servo",
    "beeper",
    "beacon",
    "led",
    "color",
    "mode_color",
    "vtxtable",
    "vtx",
    "name",
    "resource",
    "timer",
    "dma",
    "simplified_tuning",
    "profile",
    "rateprofile",
    "battery_profile",
    "osd_profile",
    "waypoint",
    "batch",
]);

// Profile switches: only with a number.
const NUMBER_ONLY = new Set(["profile", "rateprofile", "battery_profile", "osd_profile"]);

// The firmware runs each line split by \r or \n: a command hidden behind a setting ("set a = 1\nmotor 0 2000"),
// or any other control character, is refused.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

export function isSettingCommand(line: unknown): boolean {
    const text = String(line ?? "");
    if (CONTROL_CHARACTER.test(text)) {
        return false;
    }
    const words = text.trim().split(/\s+/);
    const first = (words[0] ?? "").toLowerCase();
    if (!SETTING_COMMANDS.has(first)) {
        return false;
    }
    if (NUMBER_ONLY.has(first)) {
        return words.length === 2 && /^\d+$/.test(words[1]);
    }
    if (first === "batch") {
        return words.length === 2 && /^(start|end)$/i.test(words[1]);
    }
    return true;
}

/** The commands of a list that are not settings (empty: all allowed). */
export function forbiddenCommands(lines: readonly string[] | null | undefined): string[] {
    return (lines ?? []).filter((line) => !isSettingCommand(line));
}

/**
 * Commands to send: no comments or empty lines, never "save", "exit" or "defaults" (saving is done at the end,
 * erasing never).
 */
export function commandsToSend(text: unknown): string[] {
    return String(text ?? "")
        .replaceAll("\r", "")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#") && !/^(save|exit|defaults)\b/i.test(l));
}

/** The CLI reply line that refuses the command, or null. */
export function cliRefused(lines: readonly string[] | null | undefined): string | null {
    return (lines ?? []).find((l) => /^###ERROR/.test(l) || /Invalid|out of range|Unknown command/i.test(l)) ?? null;
}

/** A usable "diff all" reply: at least one setting line, and no CLI error. */
export function isUsableDiff(lines: unknown): lines is string[] {
    if (!Array.isArray(lines) || lines.some((line) => String(line).startsWith("###ERROR"))) {
        return false;
    }
    return lines.some((line) => /^\s*(set|board_name|serial|resource|feature)\s/.test(String(line)));
}
