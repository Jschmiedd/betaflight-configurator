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
    <div class="offline-status">
        <div v-if="state.running" class="offline-bar offline-bar--busy">
            <strong>{{ msg("offlineHarvesting", [state.step, state.total, $t(state.tab || "tabSetup")]) }}</strong>
            <span>{{ $t("offlineHarvestWait") }}</span>
        </div>
        <div v-else-if="state.preparing" class="offline-bar offline-bar--busy">
            <strong>{{ $t("offlinePreparing") }}</strong>
        </div>
        <div v-else-if="offline" class="offline-bar offline-bar--offline">
            <strong>{{ msg("offlineConnected", [boardLabel(board), date]) }}</strong>
            <span>{{ msg("offlineWrites", [writes]) }}</span>
            <span v-if="simulated">{{ $t("offlineSimulated") }}</span>
            <span v-else-if="board?.simulated?.error">{{
                msg("offlineSimulatedUnavailable", [board.simulated.error])
            }}</span>
            <span v-if="notReread">{{ msg("offlineNotReread", [notReread]) }}</span>
            <strong v-if="portsProblem" class="offline-warn">{{ msg("offlinePortsRefused", [portsProblem]) }}</strong>
        </div>
        <div v-else-if="state.sending" class="offline-bar offline-bar--busy">
            <strong>{{ $t("offlineSending") }}</strong>
        </div>
        <div v-else-if="state.sent" class="offline-bar" :class="{ 'offline-bar--busy': !state.sentOk }">
            <span>{{ state.sent }}</span>
            <UButton size="xs" color="neutral" variant="soft" @click="state.sent = ''">{{ $t("close") }}</UButton>
        </div>
        <div v-else-if="state.done || state.error" class="offline-bar">
            <span v-if="state.done">{{ msg("offlineHarvested", [state.done]) }}</span>
            <span v-else>{{ $t("offlineHarvestFailed") }} {{ state.error }}</span>
            <UButton size="xs" color="neutral" variant="soft" @click="close">{{ $t("close") }}</UButton>
        </div>
        <div v-if="state.running || state.sending || state.preparing" class="offline-shield"></div>
    </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useConnectionStore } from "@/stores/connection";
import { OFFLINE_PATH } from "@/js/protocols/OfflineBoardSerial";
import { boardLabel, loadBoard } from "@/js/offline/store";
import { offlineState as state } from "@/js/offline/offlineState";
import { useOfflineBoard } from "@/composables/useOfflineBoard";
import { offlineMessage as msg } from "@/js/offline/messages";

const connectionStore = useConnectionStore();
const { portsProblem: findPortsProblem } = useOfflineBoard();
const offline = computed(() => connectionStore.connectedTo === OFFLINE_PATH);
const board = computed(() => {
    void state.version;
    return loadBoard();
});
const date = computed(() => {
    if (!board.value?.date) {
        return "?";
    }
    return new Date(board.value.date).toLocaleString();
});
const simulated = computed(() => Boolean(board.value?.simulated?.eeprom));
// A simulated board sends the difference between the dumps; otherwise the writes the offline board kept.
const writes = computed(() => {
    if (simulated.value) {
        return board.value?.simulated?.commands?.length ?? 0;
    }
    return board.value?.writes?.length ?? 0;
});
const notReread = computed(() => board.value?.notReread?.length ?? 0);
// The simulated board runs the real firmware, which judges the ports itself.
const portsProblem = computed(() => {
    if (simulated.value || !board.value) {
        return null;
    }
    return findPortsProblem(board.value);
});

function close() {
    state.done = "";
    state.error = "";
}
</script>

<style>
.offline-status .offline-warn {
    color: var(--ui-error);
}
.offline-status .offline-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 14px;
    margin: 0 16px 8px;
    padding: 8px 12px;
    border-radius: 8px;
    border-left: 4px solid var(--ui-primary);
    background: var(--surface-200);
    font-size: 13px;
}
.offline-status .offline-bar--busy {
    border-left-color: var(--warning-500);
    position: relative;
    z-index: 51;
}
.offline-status .offline-bar--offline {
    border-left-color: var(--warning-500);
}
/* The harvest switches tabs by itself: a click would interrupt it. */
.offline-status .offline-shield {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: color-mix(in srgb, var(--surface-950) 8%, transparent);
    cursor: progress;
}
</style>
