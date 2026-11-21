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
 * "Offline board" transport. It behaves like a port plugged into a board, in one of two ways:
 *  - simulated board: for the boards shipped in simulated/ (same firmware as the harvested board), the board's exact
 *    firmware answers, in a Web Worker (src/js/offline/simulation.ts);
 *  - harvest: otherwise, it answers with what the board answered during the harvest (src/js/offline/board.ts).
 */

import { OfflineBoard, writeCodes, type CodeTable, type Recording } from "../offline/board";
import { FrameReader, encodeResponse, type MspMessage } from "../offline/frames";
import {
    SimulatedBoard,
    fromBase64,
    prepare,
    preparedCommands,
    simulatedBoards,
    simulationFor,
    toBase64,
    uidNumbers,
    type Simulation,
} from "../offline/simulation";
import { listBoards, loadBoard, saveBoard } from "../offline/store";
import { boardChanged, offlineState } from "../offline/offlineState";
import MSPCodes from "../msp/MSPCodes";
import { i18n } from "../localization";

export const OFFLINE_PATH = "offline";

// Simulated board: requests that only make sense on the real board. Calibrations are refused (they would write
// values measured on a still, simulated board); the motors and the passthrough to the ESCs do nothing.
const REFUSED = new Set<number>([MSPCodes.MSP_ACC_CALIBRATION, MSPCodes.MSP_MAG_CALIBRATION]);
const NO_EFFECT = new Set<number>([
    MSPCodes.MSP_SET_MOTOR,
    MSPCodes.MSP_SET_PASSTHROUGH,
    MSPCodes.MSP2_SEND_DSHOT_COMMAND,
]);

function errorText(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return String(error);
}

function isMsp(message: { type: string }): message is MspMessage {
    return message.type === "msp";
}

class OfflineBoardSerial extends EventTarget {
    connected = false;
    connectionId: typeof OFFLINE_PATH | false = false;
    bitrate = 0;
    bytesReceived = 0;
    bytesSent = 0;
    failed = 0;
    board: OfflineBoard | null = null;
    simulatedBoard: SimulatedBoard | null = null;
    logHead = "[OFFLINE]";
    private simulation: Simulation | null = null;
    private uid: number[] | null = null;
    private reader = new FrameReader("request");

    async connect(): Promise<boolean> {
        const recording = loadBoard();
        if (!recording) {
            console.warn(`${this.logHead} no harvested board`);
            this.dispatchEvent(new CustomEvent("connect", { detail: false }));
            return false;
        }
        const simulation = simulationFor(recording.board, await simulatedBoards());
        if (simulation && !recording.simulated?.error) {
            try {
                await this.connectSimulated(recording, simulation);
                return true;
            } catch (e) {
                // The simulated board cannot be used: the offline board replays the harvest, as before.
                console.warn(`${this.logHead} simulated board unusable:`, e);
                this.simulatedBoard?.stop();
                this.simulatedBoard = null;
                recording.simulated = { error: errorText(e) };
                saveBoard(recording);
                boardChanged();
            }
        }
        this.board = new OfflineBoard(recording, writeCodes(MSPCodes as unknown as CodeTable));
        this.announce();
        return true;
    }

    private announce(): void {
        this.connected = true;
        this.connectionId = OFFLINE_PATH;
        this.bitrate = 115200;
        this.dispatchEvent(new CustomEvent("connect", { detail: { connectionId: OFFLINE_PATH } }));
    }

    private async connectSimulated(recording: Recording, simulation: Simulation): Promise<void> {
        if (!recording.simulated?.eeprom) {
            offlineState.preparing = true;
            try {
                const { eeprom, base } = await prepare(recording, simulation);
                recording.simulated = {
                    eeprom: toBase64(eeprom),
                    base,
                    commands: [],
                    date: new Date().toISOString(),
                };
                saveBoard(recording);
                boardChanged();
            } finally {
                offlineState.preparing = false;
            }
        }
        const uid = uidNumbers(recording.board?.uid);
        const board = new SimulatedBoard(simulation);
        this.simulatedBoard = board;
        board.addEventListener("output", (e) => {
            const octets = (e as CustomEvent<Uint8Array>).detail;
            this.bytesReceived += octets.byteLength;
            this.dispatchEvent(new CustomEvent("receive", { detail: octets }));
        });
        board.addEventListener("reboot", (e) => this.onReboot((e as CustomEvent<Uint8Array>).detail, simulation, uid));
        this.simulation = simulation;
        this.uid = uid;
        await board.start(fromBase64(recording.simulated?.eeprom ?? ""), uid);
        this.reader = new FrameReader("request");
        this.announce();
    }

    /**
     * The simulated board saved and reboots: its memory is kept, the port closes (as a real board's), then the
     * commands to send are computed again.
     */
    private async onReboot(eeprom: Uint8Array, simulation: Simulation, uid: number[] | null): Promise<void> {
        this.simulatedBoard?.stop();
        this.simulatedBoard = null;
        setTimeout(() => this.disconnect(), 50);
        await this.memorySaved(eeprom, simulation, uid);
    }

    /**
     * Save without reboot (a tab's "Save" button: MSP_EEPROM_WRITE): the board stays connected; its memory is read
     * a little later, once the firmware has finished writing.
     */
    private savedWithoutReboot(): void {
        const board = this.simulatedBoard;
        setTimeout(async () => {
            if (this.simulatedBoard !== board || !board) {
                return;
            }
            const eeprom = await board.readMemory();
            if (eeprom && this.simulatedBoard === board && this.simulation) {
                await this.memorySaved(eeprom, this.simulation, this.uid);
            }
        }, 1000);
    }

    /** Memory of the simulated board kept, and the commands to send computed again. */
    private async memorySaved(eeprom: Uint8Array, simulation: Simulation, uid: number[] | null): Promise<void> {
        const rec = loadBoard();
        if (!rec?.simulated) {
            return;
        }
        rec.simulated.eeprom = toBase64(eeprom);
        saveBoard(rec);
        try {
            const { commands, dump } = await preparedCommands(rec.simulated, simulation, uid);
            const now = loadBoard();
            if (now?.simulated && now.simulated.eeprom === rec.simulated.eeprom) {
                now.simulated.commands = commands;
                now.simulated.baseAfter = dump;
                saveBoard(now);
                boardChanged();
            }
        } catch (e) {
            console.warn(`${this.logHead} commands not computed again:`, e);
        }
    }

    async disconnect(): Promise<boolean> {
        if (!this.connectionId) {
            return false;
        }
        this.connected = false;
        this.connectionId = false;
        this.bitrate = 0;
        this.board = null;
        this.simulatedBoard?.stop();
        this.simulatedBoard = null;
        this.dispatchEvent(new CustomEvent("disconnect", { detail: true }));
        return true;
    }

    async send(data: ArrayBuffer | Uint8Array): Promise<{ bytesSent: number }> {
        const octets = new Uint8Array(data);
        if (this.simulatedBoard) {
            return this.sendSimulated(octets);
        }
        if (!this.board) {
            return { bytesSent: 0 };
        }
        const board = this.board;
        this.bytesSent += octets.byteLength;
        const before = board.rec.writes.length;
        const { replies, events } = board.handle(octets);
        if (board.rec.writes.length !== before) {
            // The kept writes stay in the offline board, even after the app is closed.
            saveBoard(board.rec);
            boardChanged();
        }
        // Answered a little later, like a real board.
        setTimeout(() => {
            for (const reply of replies) {
                this.bytesReceived += reply.byteLength;
                this.dispatchEvent(new CustomEvent("receive", { detail: reply }));
            }
            if (events.includes("reboot")) {
                // A real board reboots: the port closes.
                setTimeout(() => this.disconnect(), 50);
            }
        }, 2);
        return { bytesSent: octets.byteLength };
    }

    private sendSimulated(octets: Uint8Array): { bytesSent: number } {
        this.bytesSent += octets.byteLength;
        const messages = this.reader.feed(octets).filter(isMsp);
        if (messages.some((m) => m.code === MSPCodes.MSP_EEPROM_WRITE)) {
            this.savedWithoutReboot();
        }
        const kept = messages.filter((m) => REFUSED.has(m.code) || NO_EFFECT.has(m.code));
        if (!kept.length) {
            this.simulatedBoard?.send(octets);
            return { bytesSent: octets.byteLength };
        }
        setTimeout(() => {
            for (const m of kept) {
                const reply = encodeResponse(m.version, m.code, new Uint8Array(0), REFUSED.has(m.code));
                this.bytesReceived += reply.byteLength;
                this.dispatchEvent(new CustomEvent("receive", { detail: reply }));
            }
        }, 2);
        return { bytesSent: octets.byteLength };
    }

    getConnectedDevice(): { path: string; displayName: string } | null {
        if (this.connectionId) {
            return { path: OFFLINE_PATH, displayName: i18n.getMessage("offlineBoardName") };
        }
        return null;
    }

    async getDevices(): Promise<{ path: string; displayName: string }[]> {
        if (listBoards().length) {
            return [{ path: OFFLINE_PATH, displayName: i18n.getMessage("offlineBoardName") }];
        }
        return [];
    }
}

export default OfflineBoardSerial;
