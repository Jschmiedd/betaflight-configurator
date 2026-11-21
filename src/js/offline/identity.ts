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

/** Identity of a board, kept with a harvest and checked before sending the changes prepared offline. */
export interface BoardIdentity {
    name: string;
    /** craft_name: tells apart two drones with the same board. */
    craft: string;
    target: string;
    manufacturer: string;
    uid: string;
    firmware: string;
    api: string;
    /** Active profiles: PID and rate settings are written to the board's active profile. */
    pidProfile: number | null;
    rateProfile: number | null;
}

export interface IdentitySource {
    boardName?: string;
    targetName?: string;
    craftName?: string;
    name?: string;
    manufacturerId?: string;
    uid?: unknown;
    flightControllerIdentifier?: string;
    flightControllerVersion?: string;
    apiVersion?: string;
    profile?: unknown;
    rateProfile?: unknown;
}

function integerOrNull(value: unknown): number | null {
    if (Number.isInteger(value)) {
        return value as number;
    }
    return null;
}

function uidText(uid: unknown): string {
    if (!Array.isArray(uid)) {
        return "";
    }
    return uid.map((n: number) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

export function boardIdentity(config: IdentitySource): BoardIdentity {
    return {
        name: config.boardName || config.targetName || "",
        craft: config.craftName || config.name || "",
        target: config.targetName || "",
        manufacturer: config.manufacturerId || "",
        uid: uidText(config.uid),
        firmware: `${config.flightControllerIdentifier || ""} ${config.flightControllerVersion || ""}`.trim(),
        api: config.apiVersion || "",
        pidProfile: integerOrNull(config.profile),
        rateProfile: integerOrNull(config.rateProfile),
    };
}

export type SameBoardResult = { ok: true } | { ok: false; reason: "board" | "firmware" | "profile" };

function differs(a: string | undefined, b: string | undefined): boolean {
    return Boolean(a) && Boolean(b) && a !== b;
}

/**
 * Prepared changes only go to the harvested board (same unique ID), with the same firmware (message formats depend
 * on the version) and the same active profiles.
 */
export function sameBoard(
    prepared: Partial<BoardIdentity> | null | undefined,
    connected: BoardIdentity,
): SameBoardResult {
    if (!prepared?.uid || prepared.uid !== connected.uid) {
        return { ok: false, reason: "board" };
    }
    // Same chip, but another target flashed (other pin mapping): refused.
    if (differs(prepared.name, connected.name) || differs(prepared.target, connected.target)) {
        return { ok: false, reason: "board" };
    }
    if (prepared.firmware !== connected.firmware || prepared.api !== connected.api) {
        return { ok: false, reason: "firmware" };
    }
    // Unknown profile (old file) or changed since the harvest: the settings would go to another profile.
    if (
        !Number.isInteger(prepared.pidProfile) ||
        !Number.isInteger(prepared.rateProfile) ||
        prepared.pidProfile !== connected.pidProfile ||
        prepared.rateProfile !== connected.rateProfile
    ) {
        return { ok: false, reason: "profile" };
    }
    return { ok: true };
}
