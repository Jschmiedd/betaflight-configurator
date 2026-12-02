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
 * Harvest of a connected board. The app opens each of its tabs by itself (it then asks the board for everything it
 * shows), then reads "diff all" and "dump all". Everything the board answered since the connection is kept: offline,
 * the offline board gives these answers back. Nothing is written to the board.
 */

import { serial } from "../serial";
import { switchTab } from "../tab_switch";
import { sidebarItems } from "../../components/sidebar/sidebar_items";
import { useNavigationStore } from "../../stores/navigation";
import { useFlightControllerStore } from "../../stores/fc";
import { MIN_FC_VERSION_FOR_MSP_CLI, isMspCliSupported, send } from "../../composables/useMspCliSession";
import { addBoard } from "./store";
import { harvestTabs } from "./harvestTabs";
import { boardIdentity } from "./identity";
import { boardChanged, offlineState } from "./offlineState";
import { codeNames, type CodeTable, type Recording } from "./board";
import { fromHex } from "./frames";
import { profileCount } from "./profiles";
import { harvestProfiles, profileKeys } from "./profileHarvest";
import MSP from "../msp";
import MSPCodes from "../msp/MSPCodes";

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Number of different answers harvested so far. */
function harvested(): number {
    const d = serial.recorder?.data;
    if (!d) {
        return 0;
    }
    return Object.keys(d.msp).length + Object.keys(d.unsupported).length + Object.keys(d.cli).length;
}

/**
 * Waits until the tab is shown, then until no new answer arrives for a while. Requests repeated all the time
 * (status, sensors) do not count: only answers never seen before restart the wait.
 */
async function settle({ quietMs = 1200, minMs = 1500, maxMs = 10000 } = {}): Promise<void> {
    const navigation = useNavigationStore();
    const start = Date.now();
    let count = harvested();
    let quietSince = Date.now();
    while (Date.now() - start < maxMs) {
        await wait(100);
        const n = harvested();
        if (navigation.tabSwitchInProgress || n !== count) {
            count = n;
            quietSince = Date.now();
        } else if (Date.now() - start >= minMs && Date.now() - quietSince >= quietMs) {
            return;
        }
    }
}

/**
 * Reads every PID and rate profile that is not active, for the PID tab offline. MSP_SELECT_SETTING only changes the
 * profile in RAM; the active profiles are selected again at the end, and their replies read again for the recorder.
 */
async function harvestOtherProfiles(recording: Recording, recorder: NonNullable<typeof serial.recorder>) {
    const { pidProfile, rateProfile } = recording.board;
    if (!Number.isInteger(pidProfile) || !Number.isInteger(rateProfile)) {
        return;
    }
    const config = useFlightControllerStore().config;
    const names = codeNames(MSPCodes as unknown as CodeTable);
    const request = (code: number, param: string) => {
        if (param) {
            return MSP.promise(code, fromHex(param));
        }
        return MSP.promise(code);
    };
    recording.profiles = await harvestProfiles({
        msp: recording.msp,
        names,
        active: { pid: pidProfile as number, rate: rateProfile as number },
        counts: {
            pid: config.numProfiles || profileCount(recording, "profile"),
            rate: config.numberOfRateProfiles || profileCount(recording, "rateprofile"),
        },
        io: {
            select: (value) => MSP.promise(MSPCodes.MSP_SELECT_SETTING, [value]),
            shown: async () => {
                await MSP.promise(MSPCodes.MSP_STATUS_EX);
                return { pid: config.profile, rate: config.rateProfile };
            },
            read: async (code, param) => {
                await request(code, param);
                const k = `${code}:${param}`;
                if (recorder.data.unsupported[k]) {
                    return null;
                }
                return recorder.data.msp[k] ?? null;
            },
        },
    });
    for (const k of [...profileKeys(recording.msp, names, "pid"), ...profileKeys(recording.msp, names, "rate")]) {
        const at = k.indexOf(":");
        await request(Number(k.slice(0, at)), k.slice(at + 1));
    }
    // the app shows the active profiles again
    await MSP.promise(MSPCodes.MSP_STATUS_EX);
}

function errorText(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return String(error);
}

/** Harvests the connected board; the progress is in offlineState. Returns the harvest, already kept in the browser. */
export async function harvest(): Promise<Recording | null> {
    if (offlineState.running) {
        return null;
    }
    Object.assign(offlineState, { running: true, step: 0, total: 0, tab: "", done: "", error: "" });
    try {
        const recorder = serial.recorder;
        if (!recorder) {
            throw new Error("No connected board to harvest.");
        }
        const config = useFlightControllerStore().config;
        if (!isMspCliSupported()) {
            throw new Error(
                `Firmware too old for the offline board (${config?.flightControllerIdentifier ?? ""} ${config?.flightControllerVersion ?? "?"}): Betaflight ${MIN_FC_VERSION_FOR_MSP_CLI} or newer is needed.`,
            );
        }
        const navigation = useNavigationStore();
        const tabs = harvestTabs(sidebarItems, navigation.allowedTabs);
        offlineState.total = tabs.length + 1;
        const startTab = navigation.activeTab;
        for (let i = 0; i < tabs.length; i++) {
            Object.assign(offlineState, { step: i + 1, tab: tabs[i].i18n ?? "" });
            switchTab(tabs[i].tab, { mode: tabs[i].mode });
            await settle();
        }
        Object.assign(offlineState, { step: offlineState.total, tab: "tabCLI" });
        await send("diff all", { timeoutMs: 20000 });
        await send("dump all", { timeoutMs: 30000 });
        const recording = structuredClone(recorder.data);
        recording.date = new Date().toISOString();
        recording.board = boardIdentity(config);
        recording.writes = [];
        await harvestOtherProfiles(recording, recorder);
        // The harvest replaces the board of the same drone (same unique ID), otherwise takes a free place.
        addBoard(recording);
        offlineState.done = recording.board.craft || recording.board.name || "?";
        boardChanged();
        if (startTab) {
            switchTab(startTab, { mode: "connected" });
        }
        return recording;
    } catch (e) {
        offlineState.error = errorText(e);
        return null;
    } finally {
        offlineState.running = false;
    }
}
