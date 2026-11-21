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
import { harvestTabs } from "../../../src/js/offline/harvestTabs";
import { sidebarItems } from "../../../src/components/sidebar/sidebar_items";

describe("harvestTabs", () => {
    it("opens the board tabs, never the flash or CLI tabs", () => {
        const items = [
            { key: "setup", mode: "connected" },
            { key: "firmware_flasher", mode: "disconnected" },
            { key: "ports", mode: "connected" },
            { key: "help_connected", tab: "help", mode: "connected" },
            { key: "cli", mode: "cli" },
            { key: "landing", mode: "disconnected" },
        ];
        expect(harvestTabs(items, ["setup", "firmware_flasher", "ports", "help", "cli"]).map((t) => t.tab)).toEqual([
            "setup",
            "ports",
        ]);
    });

    it("skips the tabs that record continuously or may ask for a permission", () => {
        const allowed = sidebarItems.map((item) => item.tab ?? item.key);
        const tabs = harvestTabs(sidebarItems, allowed).map((t) => t.tab);
        for (const skipped of ["logging", "blackbox_viewer", "autotune", "flight_plan", "cli", "log"]) {
            expect(tabs).not.toContain(skipped);
        }
        expect(tabs).toContain("pid_tuning");
    });
});
