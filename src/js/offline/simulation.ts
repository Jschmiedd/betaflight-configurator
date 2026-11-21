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
 * Offline board on the real firmware. For the boards listed in simulated/boards.json, the board's exact firmware runs
 * in a Web Worker of the page.
 *  - preparation: the simulated board starts blank, gets the state of the "feature" lines of the harvested
 *    "dump all", then the harvested "diff all", and saves; its "dump all" must then be the real board's, otherwise
 *    the simulated board is not used;
 *  - offline tuning: the app talks to the simulated board as to a connected board;
 *  - sending: the commands are the difference between the starting "dump all" and the tuned simulated board's.
 *
 * The worker files are prebuilt: their message types ("demarrer", "entree", "lire", "prete", "sortie",
 * "redemarrage", "memoire") are part of them.
 */

import { dumpDelta, dumpLines } from "./delta";
import type { Recording, SimulatedState } from "./board";

export interface Simulation {
    name: string;
    firmware: string;
    api: string;
    folder: string;
}

export type SimulationManifest = Record<string, Simulation>;

interface BoardFields {
    name?: string;
    firmware?: string;
    api?: string;
}

interface WorkerMessage {
    type?: string;
    port?: number;
    octets?: Uint8Array;
    eeprom?: Uint8Array | null;
}

let manifest: SimulationManifest | null = null;

/** Simulated boards shipped with the app. */
export async function simulatedBoards(base = globalThis.location?.href): Promise<SimulationManifest> {
    if (!manifest) {
        try {
            const r = await fetch(new URL("simulated/boards.json", base));
            if (r.ok) {
                manifest = (await r.json()) as SimulationManifest;
            } else {
                manifest = {};
            }
        } catch {
            manifest = {};
        }
    }
    return manifest;
}

/**
 * Simulated board for this harvested board: same board, same firmware, same API version; otherwise null.
 * A board can have several simulated boards, one per firmware.
 */
export function simulationFor(
    board: BoardFields | null | undefined,
    boards: SimulationManifest | null | undefined,
): Simulation | null {
    return (
        Object.values(boards ?? {}).find(
            (s) => s.name === board?.name && s.firmware === board.firmware && s.api === board.api,
        ) ?? null
    );
}

/** Unique ID (24 hexadecimal digits, as in identity.ts) to [3 numbers], or null. */
export function uidNumbers(uid: string | null | undefined): number[] | null {
    if (!uid || !/^[0-9a-f]{24}$/i.test(uid)) {
        return null;
    }
    return [0, 8, 16].map((i) => Number.parseInt(uid.slice(i, i + 8), 16));
}

export function toBase64(octets: ArrayLike<number>): string {
    let s = "";
    for (let i = 0; i < octets.length; i++) {
        s += String.fromCharCode(octets[i]);
    }
    return btoa(s);
}

export function fromBase64(text: string): Uint8Array {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A simulated board in a Web Worker. Events: "output" (detail: Uint8Array), "reboot" (detail: settings memory). */
export class SimulatedBoard extends EventTarget {
    private readonly url: URL;
    private worker: Worker | null = null;
    private text = "";

    constructor(simulation: Simulation, base = globalThis.location?.href) {
        super();
        this.url = new URL(`${simulation.folder}carte_worker.js`, base);
    }

    /** Starts the board; resolves when its firmware answers (like a board just plugged in). */
    async start(eeprom: Uint8Array | null, uid: number[] | null): Promise<void> {
        this.stop();
        const worker = new Worker(this.url);
        this.worker = worker;
        worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
            const m = e.data;
            if (m.type === "sortie" && m.port === 0 && m.octets) {
                this.text += String.fromCharCode(...m.octets);
                this.dispatchEvent(new CustomEvent("output", { detail: m.octets }));
            } else if (m.type === "redemarrage") {
                this.dispatchEvent(new CustomEvent("reboot", { detail: m.eeprom }));
            } else if (m.type === "memoire") {
                this.dispatchEvent(new CustomEvent("memory", { detail: m.eeprom }));
            }
        };
        const ready = new Promise<void>((resolve) => {
            const listen = (e: MessageEvent<WorkerMessage>) => {
                if (e.data?.type === "prete") {
                    worker.removeEventListener("message", listen);
                    resolve();
                }
            };
            worker.addEventListener("message", listen);
        });
        let memory: Uint8Array | null = null;
        if (eeprom) {
            memory = eeprom.slice();
        }
        worker.postMessage({ type: "demarrer", eeprom: memory, uid });
        await ready;
        // The firmware boots: it answers MSP_API_VERSION when it is ready.
        for (let i = 0; i < 100; i++) {
            this.text = "";
            this.send(Uint8Array.from([0x24, 0x4d, 0x3c, 0, 1, 1]));
            await wait(100);
            if (this.text.includes("$M>")) {
                return;
            }
        }
        throw new Error("the simulated board does not answer");
    }

    send(octets: ArrayLike<number>): void {
        this.worker?.postMessage({ type: "entree", octets: Uint8Array.from(octets) });
    }

    /** One CLI command; returns its answer (lines, without the prompt). */
    async cli(command: string, timeoutMs = 20000): Promise<string> {
        this.text = "";
        this.send(new TextEncoder().encode(`${command}\r\n`));
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            await wait(20);
            if (/\r?\n# $/.test(this.text)) {
                break;
            }
        }
        return this.text.replace(/\r/g, "");
    }

    async enterCli(): Promise<void> {
        this.text = "";
        this.send(new TextEncoder().encode("#"));
        for (let i = 0; i < 50 && !this.text.includes("#"); i++) {
            await wait(20);
        }
        await wait(200);
    }

    /** Settings memory saved (after a save without reboot), or null. */
    readMemory(): Promise<Uint8Array | null> {
        const read = new Promise<Uint8Array | null>((resolve) =>
            this.addEventListener("memory", (e) => resolve((e as CustomEvent<Uint8Array | null>).detail), {
                once: true,
            }),
        );
        this.worker?.postMessage({ type: "lire" });
        return read;
    }

    /** "save": the board saves and reboots; returns its settings memory. */
    async save(): Promise<Uint8Array> {
        const done = new Promise<Uint8Array>((resolve) =>
            this.addEventListener("reboot", (e) => resolve((e as CustomEvent<Uint8Array>).detail), { once: true }),
        );
        this.send(new TextEncoder().encode("save\r\n"));
        const eeprom = await done;
        this.stop();
        return eeprom;
    }

    stop(): void {
        this.worker?.terminate();
        this.worker = null;
    }
}

function refusal(text: string): string | null {
    return (
        text.split("\n").find((l) => /###ERROR|Invalid|out of range|Unknown command|PARSING FAILED/i.test(l)) ?? null
    );
}

export interface Prepared {
    eeprom: Uint8Array;
    /** The starting "dump all". */
    base: string;
}

/**
 * Prepares the simulated board of a harvested board: the real board's configuration, saved. Throws when the
 * simulated board differs from the real board.
 */
export async function prepare(
    rec: Recording,
    simulation: Simulation,
    base = globalThis.location?.href,
): Promise<Prepared> {
    const diff = rec.cli?.["diff all"];
    const realDump = rec.cli?.["dump all"];
    if (!diff || !realDump) {
        throw new Error('harvest without "diff all" or "dump all"');
    }
    const uid = uidNumbers(rec.board?.uid);
    const board = new SimulatedBoard(simulation, base);
    try {
        await board.start(null, uid);
        await board.enterCli();
        // The real board's features first: a new board turns some on by itself at its first boot (LED_STRIP…),
        // and the "diff all" does not turn them off.
        const features = dumpLines(realDump.join("\n")).filter((l) => /^feature\s/.test(l));
        for (const line of [...features, ...dumpLines(diff.join("\n"))]) {
            if (/^(batch|defaults|save|exit|diff|dump|version)\b/.test(line)) {
                continue;
            }
            const r = refusal(await board.cli(line));
            if (r) {
                throw new Error(`command refused by the simulated board: ${line} (${r})`);
            }
        }
        const eeprom = await board.save();
        await board.start(eeprom, uid);
        await board.enterCli();
        const dump = await board.cli("dump all");
        const differences = dumpDelta(realDump.join("\n"), dump);
        if (differences.length) {
            throw new Error(
                `the simulated board differs from the real board (${differences.length}: ${differences.slice(0, 3).join(" ; ")})`,
            );
        }
        // Leaving the CLI would save: the board is stopped as it is saved.
        board.stop();
        return { eeprom, base: dump };
    } finally {
        board.stop();
    }
}

/** Commands to send: the difference between the start and the tuned simulated board (settings memory `eeprom`). */
export async function preparedCommands(
    simulated: SimulatedState,
    simulation: Simulation,
    uid: number[] | null,
    base = globalThis.location?.href,
): Promise<{ commands: string[]; dump: string }> {
    const board = new SimulatedBoard(simulation, base);
    try {
        await board.start(fromBase64(simulated.eeprom ?? ""), uid);
        await board.enterCli();
        const dump = await board.cli("dump all");
        return { commands: dumpDelta(simulated.base ?? "", dump), dump };
    } finally {
        board.stop();
    }
}
