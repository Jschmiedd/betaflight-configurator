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

import MSPCodes from "@/js/msp/MSPCodes";
import type { Recording } from "@/js/offline/board";
import { describePrepared } from "@/js/offline/describe";
import { recordingSerialProblem } from "@/js/offline/serialRules";
import { parseBoardFile } from "@/js/offline/store";
import { runPendingVerification } from "@/js/offline/writeGuard";
import type { SendOptions } from "@/js/offline/send";

/** What the offline-board screens do with the board and the MSP code table, kept out of the components (#4800). */
export function useOfflineBoard() {
    const portsProblem = (rec: Recording) => recordingSerialProblem(rec, MSPCodes);
    const describe = (rec: Recording | null) => describePrepared(rec, MSPCodes);
    const parseFile = (text: string) => parseBoardFile(text, MSPCodes);
    const harvest = async () => (await import("@/js/offline/harvest")).harvest();
    const sendPrepared = async (options?: SendOptions) => (await import("@/js/offline/send")).sendPrepared(options);
    const verifyPending = (uid: string) => runPendingVerification(uid);
    return { portsProblem, describe, parseFile, harvest, sendPrepared, verifyPending };
}
