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
import english from "../../../locales/en/messages.json";
import {
    MAX_KEPT_BACKUPS,
    backupFileName,
    compareDiffs,
    keepBackup,
    keptBackups,
    looksLost,
    riskyChanges,
    runPendingVerification,
    savePendingVerification,
    settingLines,
    verificationMessage,
    verifySent,
} from "../../../src/js/offline/writeGuard";

const diff = (extra: string[] = []) => [
    "# diff all",
    "# version",
    "board_name SPEEDYBEEF405MINI",
    "batch start",
    "serial UART2 64 115200 57600 0 115200",
    "aux 0 0 0 1700 2100 0 0",
    "feature GPS",
    "set p_roll = 45",
    "set craft_name = Mini",
    "set motor_poles = 14",
    "set dshot_bidir = ON",
    "set vbat_min_cell_voltage = 340",
    "set gyro_lpf1_static_hz = 0",
    "set dyn_notch_count = 1",
    "set rpm_filter_q = 800",
    ...extra,
    "save",
];

const msg = (k: string, a: (string | number)[] = []) => `${k}(${a.join("|")})`;

function memoryStorage() {
    const m = new Map<string, string>();
    return {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => {
            m.set(k, v);
        },
        removeItem: (k: string) => {
            m.delete(k);
        },
    };
}

describe("writeGuard", () => {
    it("leaves out comments and identity", () => {
        expect(settingLines(diff())).not.toContain("board_name SPEEDYBEEF405MINI");
        expect(settingLines(diff())).toContain("set p_roll = 45");
    });

    it("finds the changes since the harvest", () => {
        const c = compareDiffs(diff(), diff(["set d_roll = 30"]));
        expect(c.added).toEqual(["set d_roll = 30"]);
        expect(c.missing).toEqual([]);
        expect(compareDiffs(diff(), diff())).toEqual({ missing: [], added: [] });
    });

    it("spots a board back to factory settings", () => {
        expect(looksLost(diff(), diff())).toBe(false);
        expect(looksLost(diff(), ["# diff all", "board_name X", "set a = 1"])).toBe(true);
        expect(looksLost(diff(), ["###ERROR"])).toBe(true);
    });

    it("names the backup file", () => {
        expect(backupFileName("Mini Pouce", new Date("2026-11-06T18:30:05Z"))).toBe(
            "Mini_Pouce_backup_before_sending_2026-11-06-18-30-05.txt",
        );
    });
});

describe("risky changes with the value before", () => {
    const backup = [
        "set failsafe_procedure = GPS-RESCUE",
        "resource MOTOR 1 B06",
        "aux 0 0 0 1700 2100 0 0",
        "mixer QUADX",
        "set p_roll = 45",
    ];

    it("finds motors, mixer, failsafe, arming, orientation", () => {
        const r = riskyChanges(
            [
                "set failsafe_procedure = DROP",
                "resource MOTOR 1 B07",
                "aux 0 0 0 1300 1700 0 0",
                "mixer QUADX1234",
                "set yaw_motors_reversed = ON",
                "feature 3D",
                "set p_roll = 50",
                "set align_board_yaw = 90",
            ],
            backup,
        );
        expect(r.map((x) => x.command)).toEqual([
            "set failsafe_procedure = DROP",
            "resource MOTOR 1 B07",
            "aux 0 0 0 1300 1700 0 0",
            "mixer QUADX1234",
            "set yaw_motors_reversed = ON",
            "feature 3D",
            "set align_board_yaw = 90",
        ]);
        expect(r[0].before).toBe("set failsafe_procedure = GPS-RESCUE");
        expect(r[1].before).toBe("resource MOTOR 1 B06");
        expect(r[2].before).toBe("aux 0 0 0 1700 2100 0 0");
        expect(r[4].before).toBeNull();
    });

    it("asks nothing when the value does not change or is not risky", () => {
        expect(riskyChanges(["set failsafe_procedure = GPS-RESCUE", "set p_roll = 60"], backup)).toEqual([]);
        expect(riskyChanges(["serial UART2 64 115200 57600 0 115200"], backup).length).toBe(1);
    });

    it("counts rxfail as risky, with the line before", () => {
        expect(riskyChanges(["rxfail 3 s 1500"], ["rxfail 3 h"])).toEqual([
            { command: "rxfail 3 s 1500", before: "rxfail 3 h" },
        ]);
    });
});

describe("read back setting by setting", () => {
    const get = (table: Record<string, string>) => async (c: string) => {
        const name = c.replace(/^get\s+/, "");
        if (name in table) {
            return [`${name} = ${table[name]}`];
        }
        return ["###ERROR: get: unknown"];
    };

    it("reports a value other than the one sent", async () => {
        const r = await verifySent(
            ["set p_roll = 50", "set small_angle = 30"],
            [],
            get({ p_roll: "50", small_angle: "180" }),
        );
        expect(r.checked).toBe(2);
        expect(r.mismatches).toEqual(["small_angle: sent 30, read back 180"]);
    });

    it("asks again when the CLI gives no answer, and counts an empty answer as a mismatch", async () => {
        const answers: (string[] | null | undefined)[] = [null, null, undefined];
        const r = await verifySent(["set p_roll = 50"], [], async () => answers.shift() as string[]);
        expect(answers).toEqual([]);
        expect(r).toEqual({ checked: 1, mismatches: ["p_roll: sent 50, read back ?"], unchecked: 0 });
    });

    it("does not read back a setting of another profile, counts the lines found in the diff", async () => {
        const r = await verifySent(
            ["feature GPS", "profile 2", "set p_roll = 50", "serial UART3 2 115200 57600 0 115200"],
            ["feature GPS"],
            get({ p_roll: "50" }),
        );
        expect(r).toEqual({ checked: 1, mismatches: [], unchecked: 2 });
    });

    it("finds a setting of a profile in the diff, in that profile's section only", async () => {
        const diff = ["profile 1", "set p_roll = 60", "profile 3", "set p_roll = 52", "profile 3"];
        const getFn = get({});
        expect(await verifySent(["profile 3", "set p_roll = 52"], diff, getFn)).toEqual({
            checked: 1,
            mismatches: [],
            unchecked: 0,
        });
        expect(await verifySent(["profile 1", "set p_roll = 52"], diff, getFn)).toEqual({
            checked: 0,
            mismatches: [],
            unchecked: 1,
        });
    });

    it("says once that the board reboots after a sending, whether the read back waits or could not be done", () => {
        const pending = `${english.offlineSent.message} ${english.offlineVerifyPending.message}`;
        const notVerified = `${english.offlineSent.message} ${english.offlineSentNotVerified.message}`;
        expect(pending.match(/reboot/gi)).toHaveLength(1);
        expect(notVerified.match(/reboot/gi)).toHaveLength(1);
    });

    it("never says everything is in place without a real read back", () => {
        expect(verificationMessage({ verified: true, checked: 0, mismatches: [], unchecked: 3 }, "f.txt", msg)).toBe(
            "offlineVerifyNotRead(3|f.txt)",
        );
        expect(verificationMessage({ verified: true, checked: 0, mismatches: [], unchecked: 0 }, "f.txt", msg)).toBe(
            "offlineVerifyNone()",
        );
        expect(
            verificationMessage({ verified: true, checked: 2, mismatches: ["x"], unchecked: 0 }, "f.txt", msg),
        ).toMatch(/^offlineVerifyMismatch/);
        expect(verificationMessage({ verified: false }, "f.txt", msg)).toBe("offlineSentNotVerified(f.txt)");
        expect(verificationMessage({ verified: true, lost: true }, "f.txt", msg)).toBe("offlineSentLost(f.txt)");
        expect(verificationMessage({ verified: true, checked: 3, mismatches: [], unchecked: 0 }, "f.txt", msg)).toBe(
            "offlineVerifyAllOk(3)",
        );
    });

    it("retries a silent CLI right after the reboot, then counts it as not read back, never in place", async () => {
        let n = 0;
        const getFn = async () => {
            n++;
            if (n < 3) {
                throw new Error("CLI not ready");
            }
            return ["craft_name = Mini Pouce"];
        };
        expect(await verifySent(["set craft_name = Mini Pouce"], [], getFn)).toEqual({
            checked: 1,
            mismatches: [],
            unchecked: 0,
        });
        const silent = await verifySent(["set craft_name = Mini Pouce"], [], async () => {
            throw new Error("silent");
        });
        expect(silent).toEqual({ checked: 0, mismatches: [], unchecked: 1 });
        expect(verificationMessage({ verified: true, ...silent }, "f.txt", msg)).toBe("offlineVerifyNotRead(1|f.txt)");
    }, 10000);
});

describe("backups kept in the browser too", () => {
    it("keeps the last ten, the newest first", () => {
        const storage = memoryStorage();
        for (let i = 0; i < 12; i++) {
            keepBackup(`f${i}.txt`, [`set a = ${i}`], storage);
        }
        const list = keptBackups(storage);
        expect(list).toHaveLength(MAX_KEPT_BACKUPS);
        expect(list[0].file).toBe("f11.txt");
        expect(list[0].lines).toEqual(["set a = 11"]);
    });
});

describe("read back at the next connection (auto-connect off)", () => {
    const backup = Array.from({ length: 12 }, (_, i) => `set r${i} = ${i}`);
    const pending = { uid: "AAA", commands: ["set craft_name = AUDIT"], backupLines: backup, file: "f.txt" };

    it("reads back only the same board, once", async () => {
        const storage = memoryStorage();
        savePendingVerification(pending, storage);
        const sendFn = async (c: string) => {
            if (c === "diff all") {
                return [...backup, "set craft_name = AUDIT"];
            }
            return ["craft_name = AUDIT"];
        };
        expect(await runPendingVerification("BBB", { sendFn, storage })).toBeNull();
        expect(await runPendingVerification("AAA", { sendFn, storage })).toMatchObject({
            verified: true,
            lost: false,
            checked: 1,
            mismatches: [],
            unchecked: 0,
            file: "f.txt",
        });
        expect(await runPendingVerification("AAA", { sendFn, storage })).toBeNull();
    });

    it("reports a setting not in place, and a board back to factory settings", async () => {
        const storage = memoryStorage();
        savePendingVerification(pending, storage);
        const r = await runPendingVerification("AAA", {
            sendFn: async (c: string) => {
                if (c === "diff all") {
                    return backup;
                }
                return ["craft_name = Mini"];
            },
            storage,
        });
        expect(r?.mismatches).toEqual(["craft_name: sent AUDIT, read back Mini"]);
        savePendingVerification(pending, storage);
        const lost = await runPendingVerification("AAA", {
            sendFn: async () => ["# diff all", "board_name X"],
            storage,
        });
        expect(lost?.lost).toBe(true);
    });
});
