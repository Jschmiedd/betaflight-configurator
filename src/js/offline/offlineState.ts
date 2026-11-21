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

/** State of the harvest and of the offline board, shown by the offline banner whatever the tab. */

import { reactive } from "vue";

export const offlineState = reactive({
    running: false,
    step: 0,
    total: 0,
    /** i18n key of the tab being harvested. */
    tab: "",
    /** Name of the harvested board (message shown until closed). */
    done: "",
    error: "",
    sending: false,
    /** Result of the sending (shown until closed). */
    sent: "",
    sentOk: false,
    /** Simulated board being prepared (harvested configuration loaded into its firmware). */
    preparing: false,
    /** Changes on each harvest or kept write: read the offline board again. */
    version: 0,
});

export function boardChanged(): void {
    offlineState.version++;
}
