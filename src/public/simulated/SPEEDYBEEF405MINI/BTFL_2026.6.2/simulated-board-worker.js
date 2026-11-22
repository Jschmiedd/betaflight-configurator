// Simulated board (simulated-board.js + simulated-board.wasm): the board's firmware runs in this Web Worker.
// Messages from the page: { type: 'start', eeprom, uid } (eeprom: Uint8Array or null; uid: the chip unique ID,
// 3 numbers, or null); { type: 'input', bytes }; { type: 'read' } (settings memory as saved).
// Messages to the page: { type: 'ready' }; { type: 'output', port, bytes }; { type: 'restart', eeprom };
// { type: 'memory', eeprom } (answer to "read"; eeprom is null while nothing is saved yet).
/* global SimulatedBoard */
importScripts('simulated-board.js');

let board = null;

// The firmware writes bytes one at a time: they are grouped and sent to the page once per loop turn.
const pending = new Map();
function output(port, bytes) {
    if (!pending.size) {
        queueMicrotask(flush);
    }
    const list = pending.get(port) || [];
    list.push(bytes);
    pending.set(port, list);
}
function flush() {
    for (const [port, list] of pending) {
        const bytes = new Uint8Array(list.reduce((n, b) => n + b.length, 0));
        let i = 0;
        for (const b of list) {
            bytes.set(b, i);
            i += b.length;
        }
        self.postMessage({ type: 'output', port, bytes }, [bytes.buffer]);
    }
    pending.clear();
}

self.addEventListener('message', async (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object') {
        return; // Emscripten's own messages ("setimmediate")
    }
    if (m.type === 'start') {
        board = await SimulatedBoard({
            print: () => {},
            printErr: () => {},
            arguments: [],
            preRun: [(M) => { if (m.eeprom) M.FS.writeFile('/eeprom.bin', m.eeprom); }],
            // Before the firmware starts: the unique ID of the harvested board (real board only).
            onRuntimeInitialized() {
                if (m.uid && this._sim_set_uid) this._sim_set_uid(m.uid[0] >>> 0, m.uid[1] >>> 0, m.uid[2] >>> 0);
            },
            onOutput: output,
            onRestart: () => {
                flush();
                const eeprom = board.FS.readFile('/eeprom.bin');
                board = null;
                self.postMessage({ type: 'restart', eeprom }, [eeprom.buffer]);
            },
        });
        self.postMessage({ type: 'ready' });
    } else if (m.type === 'read' && board) {
        // Saved without a reboot (MSP_EEPROM_WRITE): the page reads the settings memory back.
        const eeprom = board.FS.analyzePath('/eeprom.bin').exists ? board.FS.readFile('/eeprom.bin') : null;
        self.postMessage({ type: 'memory', eeprom }, eeprom ? [eeprom.buffer] : []);
    } else if (m.type === 'input' && board) {
        const p = board._malloc(m.bytes.length);
        board.HEAPU8.set(m.bytes, p);
        board._sim_input(0, p, m.bytes.length);
        board._free(p);
    }
});
