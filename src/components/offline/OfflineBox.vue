<!--
    This file is part of Betaflight.

    Betaflight is free software. You can redistribute this software
    and/or modify this software under the terms of the GNU General
    Public License as published by the Free Software Foundation,
    either version 3 of the License, or (at your option) any later
    version.

    Betaflight is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

    See the GNU General Public License for more details.

    You should have received a copy of the GNU General Public
    License along with this software.

    If not, see <http://www.gnu.org/licenses/>.
-->
<template>
    <UiBox :title="$t('offlineTitle')">
        <p v-if="offline" class="text-sm">{{ msg("offlineConnected", [label, date]) }}</p>
        <p v-else class="text-sm">{{ $t("offlineHarvestHelp") }}</p>
        <template v-if="!offline && writes">
            <p v-if="check.ok && portsProblem" class="text-sm mt-2 font-semibold text-(--ui-error)">
                {{ msg("offlinePortsRefused", [portsProblem]) }}
            </p>
            <p v-else-if="check.ok" class="text-sm mt-2 font-semibold">{{ msg("offlinePending", [writes]) }}</p>
            <p v-else class="text-sm mt-2">{{ otherBoardText }}</p>
        </template>
        <div class="flex flex-wrap gap-2 mt-3">
            <UButton
                v-if="!offline && writes && check.ok && !portsProblem"
                :disabled="state.sending || state.running"
                size="sm"
                color="warning"
                @click="sendNow"
            >
                {{ $t("offlineSend") }}
            </UButton>
            <UButton v-if="!offline" :disabled="state.running || state.sending" size="sm" @click="start">
                {{ $t("offlineHarvest") }}
            </UButton>
            <UButton v-if="board" color="neutral" variant="soft" size="sm" @click="download">
                {{ $t("offlineDownload") }}
            </UButton>
        </div>
        <div v-if="boards.length" class="mt-3 text-sm">
            <p class="font-semibold">{{ msg("offlineKept", [boards.length, MAX_BOARDS]) }}</p>
            <ul class="mt-1">
                <li v-for="b in boards" :key="b.index" class="flex flex-wrap items-center gap-2 py-0.5">
                    <span :class="{ 'font-semibold': b.index === boardIndex }">{{ boardLabel(b.rec) }}</span>
                    <span class="opacity-70">{{ msg("offlineKeptLine", [dateOf(b.rec), pendingOf(b.rec)]) }}</span>
                    <UButton
                        size="xs"
                        color="error"
                        variant="soft"
                        :disabled="offline || state.running || state.sending"
                        @click="remove(b)"
                    >
                        {{ $t("offlineRemove") }}
                    </UButton>
                </li>
            </ul>
        </div>
        <div v-if="backups.length" class="mt-3 text-sm">
            <p class="font-semibold">{{ msg("offlineBackupsKept", [backups.length]) }}</p>
            <ul class="mt-1">
                <li v-for="b in backups" :key="b.file" class="flex flex-wrap items-center gap-2 py-0.5">
                    <span>{{ b.file }}</span>
                    <UButton size="xs" variant="soft" @click="downloadKeptBackup(b)">
                        {{ $t("offlineBackupDownload") }}
                    </UButton>
                </li>
            </ul>
        </div>
    </UiBox>
</template>

<script setup lang="ts">
import { computed, onMounted } from "vue";
import UiBox from "@/components/elements/UiBox.vue";
import { useConnectionStore } from "@/stores/connection";
import { useFlightControllerStore } from "@/stores/fc";
import { OFFLINE_PATH } from "@/js/protocols/OfflineBoardSerial";
import type { Recording } from "@/js/offline/board";
import { MAX_BOARDS, boardLabel, findBoardIndex, listBoards, placeFor, removeBoard } from "@/js/offline/store";
import { boardChanged, offlineState as state } from "@/js/offline/offlineState";
import { boardIdentity, sameBoard } from "@/js/offline/identity";
import { useOfflineBoard } from "@/composables/useOfflineBoard";
import { downloadKeptBackup, keptBackups, riskyQuestion, verificationMessage } from "@/js/offline/writeGuard";
import type { SendOptions, SendResult } from "@/js/offline/send";
import { offlineMessage as msg } from "@/js/offline/messages";

interface KeptBoard {
    index: number;
    rec: Recording;
    active: boolean;
}

const connectionStore = useConnectionStore();
const fcStore = useFlightControllerStore();
const offlineBoard = useOfflineBoard();
const offline = computed(() => connectionStore.connectedTo === OFFLINE_PATH);

// A write saved without an automatic reconnection is read back when the board connects again.
onMounted(async () => {
    if (offline.value || !connectionStore.connectionValid) {
        return;
    }
    const r = await offlineBoard.verifyPending(boardIdentity(fcStore.config).uid);
    if (!r) {
        return;
    }
    const text = `${msg("offlineVerifyAtConnection")} ${verificationMessage(r, r.file, msg)}`;
    state.sentOk = r.verified && !r.lost && !r.mismatches?.length;
    state.sent = text;
    state.version++;
    if (!state.sentOk) {
        globalThis.alert?.(text);
    }
});

const backups = computed(() => {
    void state.version;
    return keptBackups();
});
const boards = computed<KeptBoard[]>(() => {
    void state.version;
    return listBoards();
});
// Connected to a real board: its own offline board (same unique ID); otherwise the active one.
const boardIndex = computed(() => {
    if (!offline.value) {
        const own = findBoardIndex(boardIdentity(fcStore.config).uid);
        if (own >= 0) {
            return own;
        }
    }
    return boards.value.find((b) => b.active)?.index ?? -1;
});
const board = computed(() => boards.value.find((b) => b.index === boardIndex.value)?.rec ?? null);
const label = computed(() => boardLabel(board.value));

function pendingOf(rec: Recording | null | undefined): number {
    const commands = rec?.simulated?.commands?.length ?? 0;
    if (commands) {
        return commands;
    }
    return rec?.writes?.length ?? 0;
}

function dateOf(rec: Recording): string {
    if (!rec?.date) {
        return "?";
    }
    return new Date(rec.date).toLocaleString();
}

const writes = computed(() => pendingOf(board.value));
const check = computed(() => {
    if (!board.value) {
        return { ok: false as const, reason: "board" as const };
    }
    return sameBoard(board.value.board, boardIdentity(fcStore.config));
});
// The simulated board runs the real firmware, which judges the ports itself.
const portsProblem = computed(() => {
    if (!board.value || board.value.simulated?.commands?.length) {
        return null;
    }
    return offlineBoard.portsProblem(board.value);
});

function profileNumber(value: number | null | undefined): string {
    if (Number.isInteger(value)) {
        return String((value as number) + 1);
    }
    return "?";
}

const profileText = computed(() => {
    const identity = board.value?.board;
    return `PID ${profileNumber(identity?.pidProfile)}, rates ${profileNumber(identity?.rateProfile)}`;
});
const date = computed(() => {
    if (!board.value?.date) {
        return "?";
    }
    return new Date(board.value.date).toLocaleString();
});

const otherBoardText = computed(() => {
    const result = check.value;
    if (result.ok) {
        return "";
    }
    if (result.reason === "profile") {
        return msg("offlineOtherProfile", [writes.value, profileText.value]);
    }
    if (result.reason === "board") {
        return msg("offlineOtherBoard", [writes.value, label.value]);
    }
    return msg("offlineOtherFirmware", [writes.value, label.value]);
});

async function start() {
    // A harvest replaces the offline board of this drone (same unique ID), or takes a free place.
    const place = placeFor(boardIdentity(fcStore.config).uid);
    if (place < 0) {
        globalThis.alert(msg("offlineFull", [MAX_BOARDS]));
        return;
    }
    const replaced = boards.value.find((b) => b.index === place)?.rec;
    const pending = pendingOf(replaced);
    if (pending && !globalThis.confirm(msg("offlineHarvestDiscard", [pending]))) {
        return;
    }
    await offlineBoard.harvest();
}

function sendQuestion(): string {
    const d = offlineBoard.describe(board.value);
    let text = msg("offlineSendConfirm", [writes.value]);
    text += `\n\n${msg("offlineSendList")}\n${d.lines.join("\n")}`;
    if (d.more) {
        text += `\n${msg("offlineSendMore", [d.more])}`;
    }
    if (d.profiles) {
        const parts: string[] = [];
        if (d.profiles.pid !== null) {
            parts.push(msg("offlineSendProfilePid", [d.profiles.pid]));
        }
        if (d.profiles.rates !== null) {
            parts.push(msg("offlineSendProfileRates", [d.profiles.rates]));
        }
        text += `\n\n${msg("offlineSendProfiles", [parts.join(", ")])}`;
    }
    return text;
}

function sendResultText(r: SendResult): string {
    if (r.ok) {
        return `${msg("offlineSent", [r.count])} ${verificationMessage(r, r.file ?? "", msg)}`;
    }
    const write = r.write as { cli?: string; code?: number } | undefined;
    if (r.reason === "cancelled") {
        return msg("offlineSendCancelledBackup", [r.file]);
    }
    if (r.reason === "backup") {
        return msg("offlineBackupFailed", [r.reply]);
    }
    if (r.reason === "cut") {
        return msg("offlineSendCut", [r.file]);
    }
    if (r.reason === "forbidden") {
        return msg("offlineSendForbidden", [write?.cli ?? `MSP ${write?.code}`]);
    }
    if (r.reason === "refused") {
        return msg("offlineSendRefused", [write?.cli ?? write?.code, r.reply]);
    }
    return `${msg("offlineSendFailed")} ${r.reply ?? r.reason}`;
}

async function sendNow() {
    if (!globalThis.confirm(sendQuestion())) {
        return;
    }
    state.sending = true;
    state.sent = "";
    let r = await offlineBoard.sendPrepared();
    const options: SendOptions = {};
    // The real board changed since the harvest (or since the last sending): the pilot decides.
    if (!r.ok && (r.reason === "changed" || r.reason === "unknown")) {
        let question = msg("offlineBoardUnknown", [r.file]);
        if (r.reason === "changed") {
            question = msg("offlineBoardChanged", [r.count, (r.lines ?? []).join("\n"), r.file]);
        }
        if (globalThis.confirm(question)) {
            Object.assign(options, { force: true, backup: r.backup });
            r = await offlineBoard.sendPrepared(options);
        } else {
            r = { ok: false, reason: "cancelled", file: r.file };
        }
    }
    if (!r.ok && r.reason === "risky") {
        if (globalThis.confirm(riskyQuestion(r.risky ?? [], msg))) {
            Object.assign(options, { risksOk: true, backup: r.backup });
            r = await offlineBoard.sendPrepared(options);
        } else {
            r = { ok: false, reason: "cancelled", file: r.file };
        }
    }
    state.sending = false;
    state.sentOk = r.ok && !r.lost && !r.mismatches?.length;
    state.sent = sendResultText(r);
    state.version++;
}

function remove(b: KeptBoard) {
    const pending = pendingOf(b.rec);
    let text = msg("offlineRemoveConfirm", [boardLabel(b.rec)]);
    if (pending) {
        text = msg("offlineRemoveConfirmPending", [boardLabel(b.rec), pending]);
    }
    if (!globalThis.confirm(text)) {
        return;
    }
    removeBoard(b.index);
    boardChanged();
}

function download() {
    const b = board.value;
    if (!b) {
        return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(b, null, 1)], { type: "application/json" }));
    const name = (b.board?.craft || b.board?.name || "board").replace(/[^A-Za-z0-9_-]+/g, "_");
    a.download = `${name}_${(b.date || "").slice(0, 10)}.offline-board.json`;
    a.click();
    URL.revokeObjectURL(a.href);
}
</script>
