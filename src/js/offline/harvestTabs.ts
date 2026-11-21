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
 * Tabs a harvest never opens: those that leave the board (flashing), show nothing of the board, record
 * continuously, or may ask for a permission (Flight Plan: browser position, third-party service).
 */
export const SKIPPED_TABS = new Set([
    "firmware_flasher",
    "cli",
    "log",
    "help",
    "landing",
    "backups",
    "user_profile",
    "logging",
    "blackbox_viewer",
    "autotune",
    "flight_plan",
]);

const HARVESTED_MODES = new Set(["connected", "shared"]);

export interface HarvestItem {
    key: string;
    tab?: string;
    mode: string;
    i18n?: string;
}

export interface HarvestTab {
    tab: string;
    i18n: string | undefined;
    mode: string;
}

export function harvestTabs(items: readonly HarvestItem[], allowed: readonly string[]): HarvestTab[] {
    const seen = new Set<string>();
    const out: HarvestTab[] = [];
    for (const item of items) {
        const tab = item.tab ?? item.key;
        if (!HARVESTED_MODES.has(item.mode) || SKIPPED_TABS.has(tab) || seen.has(tab)) {
            continue;
        }
        if (!allowed.includes(tab)) {
            continue;
        }
        seen.add(tab);
        out.push({ tab, i18n: item.i18n, mode: item.mode });
    }
    return out;
}
