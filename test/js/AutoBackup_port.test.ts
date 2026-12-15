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

import { beforeEach, describe, expect, it, vi } from "vitest";

// The backup before a flash connects to the selected serial port. The desktop app lists serial
// ports under their OS path ("/dev/ttyACM0", "COM8"), not Web Serial's "serial_N", so a prefix
// check skipped them and never called back, which left Flash hanging.

const { handler, serialConnect, guiLog, pickSaveFile } = vi.hoisted(() => {
    const listed = ["serial_1", "/dev/ttyACM0", "COM8"];
    return {
        handler: {
            devicePicker: { selectedDevice: "noselection", selectedBauds: 115200 },
            isSerialDevicePath: (path: string) => listed.includes(path),
        },
        serialConnect: vi.fn(async () => true),
        guiLog: vi.fn(),
        pickSaveFile: vi.fn(),
    };
});

vi.mock("../../src/js/device_handler", () => ({ default: handler }));
vi.mock("../../src/js/serial", () => ({
    serial: {
        connect: serialConnect,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    },
}));
vi.mock("../../src/js/gui_log", () => ({ gui_log: guiLog }));
vi.mock("../../src/js/localization", () => ({ i18n: { getMessage: (key: string) => key } }));
vi.mock("../../src/js/FileSystem", () => ({ default: { pickSaveFile } }));
vi.mock("../../src/js/utils/generate_filename", () => ({ generateFilename: () => "cli_backup.txt" }));

import AutoBackup from "../../src/js/utils/AutoBackup";

describe("AutoBackup.execute port routing", () => {
    beforeEach(() => {
        serialConnect.mockClear();
        guiLog.mockClear();
        pickSaveFile.mockReset();
        pickSaveFile.mockResolvedValue({ name: "cli_backup.txt" });
    });

    it.each(["serial_1", "/dev/ttyACM0", "COM8"])("connects to the listed serial port %s", async (port) => {
        handler.devicePicker.selectedDevice = port;
        const callback = vi.fn();

        await AutoBackup.execute(callback);

        expect(serialConnect).toHaveBeenCalledWith(port, { baudRate: 115200 }, undefined);
        expect(callback).not.toHaveBeenCalled();
    });

    it("skips the backup on an Android port and lets the flash go ahead", async () => {
        handler.devicePicker.selectedDevice = "capacitor-usb-1";
        const callback = vi.fn();

        await AutoBackup.execute(callback);

        expect(pickSaveFile).not.toHaveBeenCalled();
        expect(serialConnect).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith(true);
    });

    it("reports a port that is not a serial port and calls back, so Flash does not hang", async () => {
        handler.devicePicker.selectedDevice = "usb_316B387E3331";
        const callback = vi.fn();

        await AutoBackup.execute(callback);

        expect(serialConnect).not.toHaveBeenCalled();
        expect(guiLog).toHaveBeenCalledWith("firmwareFlasherNoValidPort");
        expect(callback).toHaveBeenCalledWith(false);
    });

    it("picks the backup file before it connects to the board", async () => {
        handler.devicePicker.selectedDevice = "serial_1";

        await AutoBackup.execute(vi.fn());

        expect(pickSaveFile).toHaveBeenCalledOnce();
        expect(pickSaveFile.mock.invocationCallOrder[0]).toBeLessThan(serialConnect.mock.invocationCallOrder[0]);
    });

    it.each([
        [
            "cancelled",
            () => pickSaveFile.mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" })),
        ],
        ["refused", () => pickSaveFile.mockResolvedValue(null)],
    ])("does not connect to the board when the file picker is %s", async (_, setUp) => {
        handler.devicePicker.selectedDevice = "serial_1";
        setUp();
        const callback = vi.fn();

        await AutoBackup.execute(callback);

        expect(serialConnect).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith(false);
    });
});
