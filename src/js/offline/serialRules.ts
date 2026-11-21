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
 * Offline board: check of the serial ports, as the firmware does (src/main/io/serial.c, isSerialConfigValid, called
 * by validateAndFixConfig). A configuration the firmware refuses is reset entirely to defaults when the real board
 * reboots (PG_RESET(serialConfig)), receiver included: the offline board, replaying the harvest, would not do it by
 * itself. It is reported and nothing is sent.
 */

import { fromHex } from "./frames";

export const FUNCTION = {
    MSP: 1 << 0,
    GPS: 1 << 1,
    TELEMETRY_FRSKY_HUB: 1 << 2,
    TELEMETRY_HOTT: 1 << 3,
    TELEMETRY_LTM: 1 << 4,
    TELEMETRY_SMARTPORT: 1 << 5,
    RX_SERIAL: 1 << 6,
    BLACKBOX: 1 << 7,
    TELEMETRY_MAVLINK: 1 << 9,
    TELEMETRY_IBUS: 1 << 12,
    VTX_MSP: 1 << 17,
};
const F = FUNCTION;
// port numbers (src/main/io/serial.h): USB 20, soft serial 30 to 39, LPUART 40 to 49, UART 50 to 69
// (UART1 = 51, or UART0 = 50 on processors that have one), PIO ports 70 and above
const SERIAL_PORT_USB_VCP = 20;
const SOFTSERIAL_FIRST = 30;
const LPUART_FIRST = 40;
const UART_FIRST = 50;
const PIOUART_FIRST = 70;
const MAX_MSP_PORT_COUNT = 3;
const TELEMETRY_SHAREABLE = F.TELEMETRY_FRSKY_HUB | F.TELEMETRY_LTM | F.TELEMETRY_MAVLINK;
const TELEMETRY_PORT_FUNCTIONS = TELEMETRY_SHAREABLE | F.TELEMETRY_HOTT | F.TELEMETRY_SMARTPORT;
const SHARABLE_WITH_MSP = F.BLACKBOX | TELEMETRY_PORT_FUNCTIONS | F.VTX_MSP;
// serial receivers whose TX line can carry a shared telemetry (telemetryCheckRxPortShared): SPEKTRUM2048, SBUS,
// SUMD, SUMH, XBUS ×2, IBUS, SPEKTRUM1024, MAVLINK
const SERIALRX_SHARED_TELEMETRY = new Set([1, 2, 3, 4, 5, 6, 7, 15, 16]);
const SERIALRX_IBUS = 7;

export interface SerialPortFunctions {
    identifier: number;
    mask: number;
}

interface CodesForPorts {
    MSP2_COMMON_SERIAL_CONFIG: number;
    MSP_RX_CONFIG: number;
}

interface RecordedReplies {
    msp?: Record<string, string>;
}

function isSoftSerial(id: number): boolean {
    return id >= SOFTSERIAL_FIRST && id < LPUART_FIRST;
}

function bitCount(mask: number): number {
    let n = 0;
    for (let m = mask >>> 0; m; m >>>= 1) {
        n += m & 1;
    }
    return n;
}

function portName(id: number): string {
    if (id === SERIAL_PORT_USB_VCP) {
        return "USB";
    }
    if (isSoftSerial(id)) {
        return `SOFTSERIAL${id - SOFTSERIAL_FIRST + 1}`;
    }
    if (id >= LPUART_FIRST && id < UART_FIRST) {
        return `LPUART${id - LPUART_FIRST + 1}`;
    }
    if (id >= UART_FIRST && id < PIOUART_FIRST) {
        return `UART${id - UART_FIRST}`;
    }
    if (id >= PIOUART_FIRST) {
        return `PIOUART${id - PIOUART_FIRST}`;
    }
    return `port ${id}`;
}

function rxSharesTelemetry(mask: number, serialrxProvider: number): boolean {
    if (mask & F.RX_SERIAL && mask & TELEMETRY_SHAREABLE && SERIALRX_SHARED_TELEMETRY.has(serialrxProvider)) {
        return true;
    }
    return Boolean(mask & F.TELEMETRY_IBUS && mask & F.RX_SERIAL && serialrxProvider === SERIALRX_IBUS);
}

/**
 * Same rule as the firmware. Returns the reason of the refusal, or null when the configuration is accepted.
 * @param serialrxProvider value of serialrx_provider (MSP_RX_CONFIG, byte 0)
 */
export function serialPortsProblem(ports: readonly SerialPortFunctions[], serialrxProvider: number): string | null {
    let mspPorts = 0;
    for (const { identifier, mask: raw } of ports) {
        // soft serial ports: the firmware removes MSP and receiver by itself, without refusing
        let mask = raw >>> 0;
        if (isSoftSerial(identifier)) {
            mask = (raw & ~(F.MSP | F.RX_SERIAL)) >>> 0;
        }
        if (mask & F.MSP) {
            mspPorts++;
        }
        if (identifier === SERIAL_PORT_USB_VCP && !(mask & F.MSP)) {
            return "the USB port must keep MSP";
        }
        const bits = bitCount(mask);
        if (mask & F.VTX_MSP && bits === 1) {
            return `${portName(identifier)}: VTX (MSP) must share the port with MSP or the receiver`;
        }
        if (bits > 1) {
            if (bits > bitCount(F.MSP | SHARABLE_WITH_MSP)) {
                return `${portName(identifier)}: too many functions on the same port`;
            }
            const mspShared = mask & F.MSP && mask & SHARABLE_WITH_MSP;
            if (!mspShared && !rxSharesTelemetry(mask, serialrxProvider)) {
                return `${portName(identifier)}: these functions cannot share the same port`;
            }
        }
    }
    if (mspPorts === 0) {
        return "no port with MSP";
    }
    if (mspPorts > MAX_MSP_PORT_COUNT) {
        return `MSP on ${mspPorts} ports (${MAX_MSP_PORT_COUNT} at most)`;
    }
    return null;
}

/** Ports read in the MSP2_COMMON_SERIAL_CONFIG reply: count, then per port: id, 32-bit mask, 4 baud rates. */
export function parseSerialConfig(bytes: Uint8Array | null | undefined): SerialPortFunctions[] | null {
    if (!bytes?.length) {
        return null;
    }
    const count = bytes[0];
    if (!count) {
        return [];
    }
    const size = Math.floor((bytes.length - 1) / count);
    if (size < 5) {
        return null;
    }
    const ports: SerialPortFunctions[] = [];
    for (let i = 0; i < count; i++) {
        const at = 1 + i * size;
        const mask = (bytes[at + 1] | (bytes[at + 2] << 8) | (bytes[at + 3] << 16) | (bytes[at + 4] << 24)) >>> 0;
        ports.push({ identifier: bytes[at], mask });
    }
    return ports;
}

/**
 * Reason of the refusal for the offline board (board file), or null: configuration accepted, or no port read in the
 * harvest (nothing to judge).
 */
export function recordingSerialProblem(rec: RecordedReplies | null | undefined, codes: CodesForPorts): string | null {
    const serial = rec?.msp?.[`${codes.MSP2_COMMON_SERIAL_CONFIG}:`];
    const rx = rec?.msp?.[`${codes.MSP_RX_CONFIG}:`];
    if (!serial) {
        return null;
    }
    const ports = parseSerialConfig(fromHex(serial));
    if (!ports) {
        return null;
    }
    let provider = 0;
    if (rx) {
        provider = fromHex(rx)[0];
    }
    return serialPortsProblem(ports, provider);
}
