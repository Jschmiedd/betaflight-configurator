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
 * Offline board. The harvest records, board connected, every request of the app and the board's reply. Offline, the
 * offline board answers with those same replies: the app shows its tabs exactly as with the board connected. Writes
 * are kept in order, to be sent later to the real board.
 */

import { isSettingCommand } from "./cliSafety";
import { FrameReader, encodeCli, encodeResponse, fromHex, hex, type FrameMessage, type MspMessage } from "./frames";
import type { BoardIdentity } from "./identity";
import { applyCliSet, applyWrite } from "./writes";
import { profileGet, profileSwitch, setOutsideActive } from "./profiles";
import {
    applyToViewedProfile,
    profileResponse,
    selectProfile,
    shareCommonBytes,
    type HarvestedProfiles,
} from "./profileHarvest";

export type { BoardIdentity } from "./identity";

export const FORMAT = "betaflight-offline-board";
export const VERSION = 1;

export type Write = { cli: string } | { code: number; payload: string };

export interface SimulatedState {
    eeprom?: string;
    base?: string;
    commands?: string[];
    baseAfter?: string;
    date?: string;
    error?: string;
}

export interface LastSending {
    date: string;
    count: number;
    verified: boolean;
    lost: boolean;
    file: string;
}

export interface Recording {
    format: typeof FORMAT;
    version: typeof VERSION;
    date: string;
    board: Partial<BoardIdentity>;
    msp: Record<string, string>;
    unsupported: Record<string, boolean>;
    cli: Record<string, string[]>;
    writes: Write[];
    notReread?: number[];
    profiles?: HarvestedProfiles;
    simulated?: SimulatedState;
    reference?: string[] | null;
    sentAt?: string;
    lastSending?: LastSending;
}

/** MSP codes by name. An enum's reverse entries (number to name) are left out. */
export type CodeTable = Readonly<Record<string, string | number>>;

export interface WriteCodes {
    writes: Set<number>;
    live: Set<number>;
    eepromWrite: number | undefined;
    reboot: number | undefined;
    names: Record<string, number>;
    refused: Set<number>;
}

export function codeNames(table: CodeTable): Record<string, number> {
    const names: Record<string, number> = {};
    for (const [name, code] of Object.entries(table)) {
        if (typeof code === "number") {
            names[name] = code;
        }
    }
    return names;
}

export function key(code: number, payload: string | ArrayLike<number>): string {
    if (typeof payload === "string") {
        return `${code}:${payload}`;
    }
    return `${code}:${hex(payload)}`;
}

export function emptyRecording(): Recording {
    return {
        format: FORMAT,
        version: VERSION,
        date: "",
        board: {},
        msp: {},
        unsupported: {},
        cli: {},
        writes: [],
    };
}

/** Plugged on the port while the board is connected. */
export class Recorder {
    private readonly requests = new FrameReader("request");
    private readonly responses = new FrameReader("response");
    private readonly lastRequest = new Map<number, string>();
    private readonly cliQueue: string[] = [];
    data: Recording = emptyRecording();

    sent(bytes: ArrayLike<number>): void {
        for (const m of this.requests.feed(bytes)) {
            if (m.type === "msp") {
                this.lastRequest.set(m.code, hex(m.payload));
            } else if ("command" in m) {
                this.cliQueue.push(m.command);
            }
        }
    }

    received(bytes: ArrayLike<number>): void {
        for (const m of this.responses.feed(bytes)) {
            if (m.type === "cli") {
                const command = this.cliQueue.shift();
                if (command !== undefined && "lines" in m) {
                    this.data.cli[command] = m.lines;
                }
                continue;
            }
            const k = key(m.code, this.lastRequest.get(m.code) ?? "");
            if (m.error) {
                this.data.unsupported[k] = true;
                delete this.data.msp[k];
            } else {
                this.data.msp[k] = hex(m.payload);
                delete this.data.unsupported[k];
            }
        }
    }
}

/**
 * Commands that act on the board at once (motors, radio channels, clock, calibration, ESC passthrough, flash erase):
 * never kept for sending, never run offline. Master names: MSP_REBOOT, MSP_SET_ARMING_DISABLED and
 * MSP_SET_PASSTHROUGH carry the codes 68, 99 and 245.
 */
export const LIVE_CODE_NAMES = [
    "MSP_SET_MOTOR",
    "MSP_SET_RAW_RC",
    "MSP_SET_RTC",
    "MSP_SET_ARMING_DISABLED",
    "MSP_REBOOT",
    "MSP_EEPROM_WRITE",
    "MSP_ACC_CALIBRATION",
    "MSP_MAG_CALIBRATION",
    "MSP_SET_PASSTHROUGH",
    "MSP_SET_BOARD_INFO",
    "MSP_SET_SIGNATURE",
    "MSP_SET_RAW_GPS",
    "MSP_SET_HEADING",
    "MSP_SET_WP",
    "MSP_DATAFLASH_ERASE",
    "MSP2_SEND_DSHOT_COMMAND",
];

/**
 * Copying or resetting a profile: refused offline (the app shows its usual error). Selecting a profile
 * (MSP_SELECT_SETTING) is accepted when the harvest read every profile (profileHarvest.ts), refused otherwise.
 */
export const OFFLINE_REFUSED_NAMES = ["MSP_SELECT_SETTING", "MSP_COPY_PROFILE", "MSP_SET_RESET_CURR_PID"];

const HASH = 0x23;
const LF = 0x0a;
const CR = 0x0d;
const TAB = 0x09;

// CLI commands that do not change the configuration: answered from the harvest.
const CLI_READ =
    /^(get|diff|dump|version|status|help|tasks|resource|serial$|feature$|map$|aux$|mmix$|smix$|vtxtable$|led$|color$|mode_color$|adjrange$|rxrange$|rxfail$|profile$|rateprofile$|batch\s+end|#)|^(mixer|feature|beeper|beacon|timer|dma|resource|mmix|smix|servo)\s+(list|show)\b|^(timer|dma|beeper|beacon|mixer)$/i;

export type BoardEvent = "reboot" | "save";

interface MspAnswer {
    reply: Uint8Array;
    event?: BoardEvent | null;
}

function textBytes(text: string): Uint8Array {
    return Uint8Array.from(Array.from(text, (c) => c.charCodeAt(0) & 0xff));
}

export class OfflineBoard {
    rec: Recording;
    private readonly codes: WriteCodes;
    private readonly reader = new FrameReader("request");
    private rawCli = false;
    private rawLine: number[] = [];

    constructor(recording: Recording, codes: WriteCodes) {
        this.rec = recording;
        this.codes = codes;
        if (!Array.isArray(this.rec.writes)) {
            this.rec.writes = [];
        }
    }

    handle(bytes: ArrayLike<number>): { replies: Uint8Array[]; events: BoardEvent[] } {
        const replies: Uint8Array[] = [];
        const events: BoardEvent[] = [];
        for (let i = 0; i < bytes.length; i++) {
            const o = bytes[i];
            // CLI tab: raw text ("#" to enter, then lines), as the serial CLI of the real board
            if (this.rawCli || (o === HASH && this.reader.state === "idle")) {
                const text = this.rawCliByte(o);
                if (text !== null) {
                    replies.push(textBytes(text));
                }
                continue;
            }
            this.handleMessages(this.reader.feed([o]), replies, events);
        }
        return { replies, events };
    }

    /**
     * Offline CLI tab: same answers and same allow list as the CLI over MSP (cli()). "exit" leaves the text mode
     * without rebooting (nothing is saved on a board: the settings stay kept for sending).
     */
    private rawCliByte(o: number): string | null {
        if (!this.rawCli) {
            this.rawCli = true;
            this.rawLine = [];
            return "\r\nEntering CLI Mode (offline board: settings typed here are kept for sending), type 'exit' to return\r\n\r\n# ";
        }
        if (o === CR || o === TAB) {
            return null;
        }
        if (o !== LF) {
            this.rawLine.push(o);
            return null;
        }
        const line = String.fromCodePoint(...this.rawLine).trim();
        this.rawLine = [];
        if (/^exit$/i.test(line)) {
            this.rawCli = false;
            return "\r\nLeaving CLI mode (offline board)\r\n";
        }
        if (/^save$/i.test(line)) {
            return "\r\n# save: nothing to save offline, the settings are already kept. Sending to the real board: Setup tab.\r\n# ";
        }
        let lines: string[] = [];
        if (line) {
            lines = this.cli(line);
        }
        let end = "";
        if (lines.length) {
            end = "\r\n";
        }
        return `\r\n${lines.join("\r\n")}${end}# `;
    }

    private handleMessages(messages: FrameMessage[], replies: Uint8Array[], events: BoardEvent[]): void {
        for (const m of messages) {
            if (m.type === "cli") {
                if ("command" in m) {
                    replies.push(encodeCli(this.cli(m.command)));
                }
                continue;
            }
            const { reply, event } = this.msp(m);
            replies.push(reply);
            if (event) {
                events.push(event);
            }
        }
    }

    private liveEvent(code: number): BoardEvent | null {
        if (code === this.codes.reboot) {
            return "reboot";
        }
        if (code === this.codes.eepromWrite) {
            return "save";
        }
        return null;
    }

    msp(m: MspMessage): MspAnswer {
        const k = key(m.code, m.payload);
        const { writes, live } = this.codes;
        const refused = new Uint8Array(0);
        const names = this.codes.names;
        // profile selected in the PID tab: kept for sending as "profile N"
        if (names && m.code === names.MSP_SELECT_SETTING) {
            const selection = selectProfile(this.rec, m.payload[0] ?? 0);
            if (selection) {
                this.rec.writes.push({ cli: selection });
                return { reply: encodeResponse(m.version, m.code) };
            }
            return { reply: encodeResponse(m.version, m.code, refused, true) };
        }
        if (this.codes.refused?.has(m.code)) {
            return { reply: encodeResponse(m.version, m.code, refused, true) };
        }
        // write of a function the harvested board does not have (read refused at the harvest): refused too
        if (writes.has(m.code) && !live.has(m.code) && this.readRefused(m.code)) {
            return { reply: encodeResponse(m.version, m.code, refused, true) };
        }
        if (writes.has(m.code) && !live.has(m.code)) {
            this.rec.writes.push({ code: m.code, payload: hex(m.payload) });
            // the matching read returns the new value; otherwise it is noted (display not up to date)
            if (names && !this.applyToShownProfile(names, m)) {
                this.rec.notReread = [...new Set([...(this.rec.notReread ?? []), m.code])];
            }
            if (names) {
                shareCommonBytes(this.rec, names);
            }
            return { reply: encodeResponse(m.version, m.code) };
        }
        if (live.has(m.code)) {
            return { reply: encodeResponse(m.version, m.code), event: this.liveEvent(m.code) };
        }
        const shown = names && profileResponse(this.rec, names, k);
        if (shown) {
            return { reply: encodeResponse(m.version, m.code, fromHex(shown)) };
        }
        if (k in this.rec.msp) {
            return { reply: encodeResponse(m.version, m.code, fromHex(this.rec.msp[k])) };
        }
        // same request with other parameters: the reply without parameter, otherwise the last one recorded
        const prefix = `${m.code}:`;
        const keys = Object.keys(this.rec.msp).filter((x) => x.startsWith(prefix));
        if (keys.length) {
            let best = keys[keys.length - 1];
            if (keys.includes(prefix)) {
                best = prefix;
            }
            return { reply: encodeResponse(m.version, m.code, fromHex(this.rec.msp[best])) };
        }
        return { reply: encodeResponse(m.version, m.code, refused, true) };
    }

    /** A write goes to the profile shown in the tab; true when the matching read is up to date. */
    private applyToShownProfile(names: Record<string, number>, m: MspMessage): boolean {
        const onProfile = applyToViewedProfile(this.rec, names, (copy) => applyWrite(copy, names, m.code, m.payload));
        return onProfile ?? applyWrite(this.rec, names, m.code, m.payload);
    }

    private readRefused(code: number): boolean {
        const names = this.codes.names ?? {};
        const name = Object.keys(names).find((k) => names[k] === code);
        if (name === undefined) {
            return false;
        }
        const read = names[name.replace("_COMMON_SET_", "_COMMON_").replace("_SET_", "_")];
        return read !== undefined && `${read}:` in this.rec.unsupported;
    }

    cli(command: string): string[] {
        const c = command.trim();
        // a setting of another profile than the active one: its value from the harvest and the settings kept
        const fromProfile = profileGet(this.rec, c);
        if (fromProfile) {
            return fromProfile;
        }
        if (c in this.rec.cli) {
            return this.rec.cli[c];
        }
        // profile selection: kept for sending, the next settings go to that profile
        const selection = profileSwitch(this.rec, c);
        if (selection) {
            if (selection.ok) {
                this.rec.writes.push({ cli: c.toLowerCase().replace(/\s+/g, " ") });
            }
            return selection.reply;
        }
        if (!c || CLI_READ.test(c)) {
            return [`# ${c}`, "# (offline board: no harvested answer for this command)"];
        }
        if (/^(save|exit|defaults|bl|dfu|reboot|flash_erase)\b|^battery_profile\s+\d/i.test(c)) {
            return [`# ${c}: not possible offline`];
        }
        // only settings: never a command that acts on the board at once (motors, passthrough…)
        if (!isSettingCommand(c)) {
            return [`# ${c}: refused offline (only settings are kept for sending)`];
        }
        this.rec.writes.push({ cli: c });
        // the tabs show the active profile: a setting of another profile leaves them unchanged
        const set = c.match(/^set\s+(\w+)\s*=/i);
        if (!set || !setOutsideActive(this.rec, set[1])) {
            applyCliSet(this.rec, c);
        }
        return [`# ${c}`];
    }
}

const WRITE_NAME = /^MSP2?_(COMMON_)?SET_|^MSP2?_SET_|^MSP_COPY_PROFILE$|^MSP_SELECT_SETTING$|^MSP_EEPROM_WRITE$/;

export function writeCodes(table: CodeTable): WriteCodes {
    const names = codeNames(table);
    const writes = new Set<number>();
    const live = new Set<number>();
    const refused = new Set<number>();
    for (const name of OFFLINE_REFUSED_NAMES) {
        if (names[name] !== undefined) {
            refused.add(names[name]);
        }
    }
    for (const [name, code] of Object.entries(names)) {
        if (WRITE_NAME.test(name)) {
            writes.add(code);
        }
        if (LIVE_CODE_NAMES.includes(name)) {
            live.add(code);
            writes.add(code);
        }
    }
    return {
        writes,
        live,
        eepromWrite: names.MSP_EEPROM_WRITE,
        reboot: names.MSP_REBOOT,
        names,
        refused,
    };
}
