/**
 * Build the wired 386DX board from a drawn circuit: its parts, wires,
 * breadboards, seats and jumpers. The nets of the drawing are the only wiring;
 * no stock connection is added. See docs/I80386DX-CIRCUIT.md.
 */
import {CircuitFault, bitPins} from './digital-circuit.js';
import {extendedOptionOf, I80386DX_EXTENDED_CHIPS} from './i80386dx-a20.js';
import {createI80386DXMemoryBoard, I80386DX_SRAM_BYTES} from './i80386dx-memory-board.js';
import {networkSettings} from './i80386dx-network.js';
import {soundBlasterSettings} from './i80386dx-sound-blaster.js';
import {i80386DXPackagePin} from './i80386dx-pga.js';

const CPU_KIND = 'i80386dx_pga';
const FIXTURE_KIND = 'i80386dx_fixture';
const RAM_KIND = '62256';
const ROM_KIND = '28c256';
const CHIP_ROLES = new Map([[RAM_KIND, /^(ram\d+|text[0-3])$/], [ROM_KIND, /^rom[0-3]$/],
    ...[...I80386DX_EXTENDED_CHIPS.values()].map(kind => [kind, /^xram[0-7]$/])]);
const BREADBOARD_KIND = 'breadboard';
const SUPPLY_KINDS = new Set(['vcc', 'gnd']);
const COLUMNS = {full: 63, half: 30, mini: 17};
const CHIP_DATA = bitPins('d', 8);

const FIXTURE_ROLES = new Set(['decode', 'control', 'post', 'inputs', 'latch', 'com1', 'pit', 'pit_clock', 'pit_probe', 'port_b', 'speaker', 'refresh_toggle', 'rtc', 'npx', 'npx_port',
    'pic', 'pic_probe', 'pic_secondary', 'fdc', 'fdc_dma', 'isa_dma', 'isa_dma_page', 'dma', 'dma_peripheral', 'dma_secondary',
    'dma_secondary_page', 'dma_word_peripheral', 'dma_word_peripheral_6', 'dma_word_peripheral_7',
    'dma_primary_eop', 'dma_secondary_eop', 'hold_switch', 'hlda_probe', 'halt_probe', 'nmi_switch', 'reset_port', 'a20_port', 'a20_gate', 'xram_bank', 'data_pullups', 'ide', 'cga', 'vga', 'lpt', 'printer', 'lan', 'adlib', 'sound_blaster', 'sound_blaster_dma']);
// A terminal which only one fixture has. The other fixtures need a role or its id.
const ROLE_BY_TERMINAL = new Map([
    ['rom_cs_n', 'decode'], ['ram_we_n', 'control'], ['clk2', 'inputs'], ['le', 'latch'], ['irq', 'com1'],
    ['out0', 'pit'], ['clk', 'pit_clock'], ['gate2', 'port_b'], ['tone', 'speaker'], ['ir0', 'pic'], ['irq6', 'fdc'], ['irq13', 'npx_port'], ['irq14', 'ide'], ['irq7', 'lpt'], ['lan_irq', 'lan'], ['strobe_n', 'printer'], ['a20_gated', 'a20_gate'], ['a20_open', 'a20_port'], ['lane0_n', 'xram_bank'], ['cpu_reset', 'reset_port'], ['common', 'data_pullups'], ['pereq', 'npx'], ['dreq2', 'isa_dma'], ['sound_irq', 'sound_blaster'], ['tc1', 'sound_blaster_dma'],
    ['dreq5', 'dma_secondary'], ['ads_n', 'dma'], ['dack5_n', 'dma_word_peripheral'],
    ['dack6_n', 'dma_word_peripheral_6'], ['dack7_n', 'dma_word_peripheral_7']
]);

const refuse = (code, message) => { throw new CircuitFault(code, message); };
const pinKey = (part, terminal) => `${part}.${terminal.toLowerCase()}`;

/** The strip which joins a hole to its neighbours, or null when there is no such hole. */
function stripOf({size = 'full', splitRails = false}, hole) {
    const columns = COLUMNS[size] ?? COLUMNS.full;
    const [, row, digits] = /^([tb][+-]|[a-j])([1-9]\d*)$/.exec(hole) ?? [];
    const column = Number(digits);
    if (!row || column > columns) return null;
    if (row.length === 1) return `${row <= 'e' ? 't' : 'b'}${column}`;
    if (size === 'mini') return null;
    return splitRails ? `${row}${column <= Math.floor(columns / 2) ? 'left' : 'right'}` : row;
}

/** Join everything which the drawing connects. */
function drawnNets(document) {
    const parts = new Map(), breadboards = new Map(), parent = new Map(), pins = new Map();
    for (const part of document.parts) {
        if (typeof part?.id !== 'string' || !part.id) refuse('DRAWN_PART', 'every part needs an id');
        if (parts.has(part.id) || breadboards.has(part.id)) refuse('DRAWN_PART', `two parts have the id "${part.id}"`);
        (part.kind === BREADBOARD_KIND ? breadboards : parts).set(part.id, part);
    }
    const root = key => {
        if (!parent.has(key)) parent.set(key, key);
        while (parent.get(key) !== key) key = parent.get(key);
        return key;
    };
    const join = (a, b) => {
        const left = root(a), right = root(b);
        if (left !== right) parent.set(right, left);
    };
    const pin = (part, terminal, where) => {
        if (!parts.has(part) || typeof terminal !== 'string') refuse('DRAWN_WIRE', `${where} has no pin "${part}.${terminal}"`);
        const key = pinKey(part, terminal);
        pins.set(key, {part, terminal: terminal.toLowerCase()});
        return key;
    };
    const holeKey = (boardId, hole, where) => {
        const id = boardId ?? (breadboards.size === 1 ? breadboards.keys().next().value : undefined);
        const board = breadboards.get(id);
        const strip = board && typeof hole === 'string' ? stripOf(board.params ?? {}, hole) : null;
        // A space keeps strips apart from pins, whose names have none.
        return strip ? `hole ${id} ${strip}` : refuse('DRAWN_HOLE', `${where} has no hole "${hole}" on breadboard "${id}"`);
    };
    // Both endpoint dialects occur, sometimes in one file.
    const endpoint = (wire, side, where) => {
        const value = wire?.[side];
        if (typeof value === 'string') return pin(value, wire[`${side}Terminal`], where);
        if (!value || typeof value !== 'object') return refuse('DRAWN_WIRE', `${where} has no "${side}" end`);
        return value.board || value.boardId || value.hole ? holeKey(value.board ?? value.boardId, value.hole, where) :
            pin(value.part, value.terminal, where);
    };

    for (const [index, wire] of (document.wires ?? []).entries()) {
        const where = `wire ${wire?.id ?? index + 1}`;
        join(endpoint(wire, 'from', where), endpoint(wire, 'to', where));
    }
    for (const [index, {ref, boardId, a, b}] of (document.holeWires ?? []).entries()) {
        const where = `jumper ${ref ?? index + 1}`;
        join(holeKey(boardId, a, where), holeKey(boardId, b, where));
    }
    for (const {id, seat} of parts.values()) {
        for (const [terminal, hole] of Object.entries(seat?.leadMap ?? {})) {
            const where = `seat of "${id}"`;
            join(pin(id, terminal, where), holeKey(seat.boardId, hole, where));
        }
    }
    for (const {id, terminals} of document.nets ?? []) {
        const keys = terminals.map(({part, terminal}) => pin(part, terminal, `net ${id}`));
        for (const key of keys.slice(1)) join(keys[0], key);
    }

    const nets = new Map();
    for (const [key, end] of pins) {
        const name = root(key);
        if (!nets.has(name)) nets.set(name, []);
        nets.get(name).push(end);
    }
    const netOf = (part, terminal) => {
        const key = pinKey(part, terminal);
        return pins.has(key) ? nets.get(root(key)) : [];
    };
    return {parts: [...parts.values()], nets: [...nets.values()], netOf};
}

/** Which part of the board model each drawn part is. */
function assignRoles({parts, netOf}) {
    const ids = new Map(), roles = new Map();
    const assign = (part, role) => {
        if (roles.has(role)) refuse('DRAWN_PART', `"${roles.get(role)}" and "${part.id}" are both the ${role} part`);
        roles.set(role, part.id);
        ids.set(part.id, role);
    };
    const isRole = (kind, role) => kind === FIXTURE_KIND ? FIXTURE_ROLES.has(role) :
        CHIP_ROLES.get(kind).test(role);
    const chips = [];
    for (const part of parts) {
        const {id, kind, params} = part;
        if (kind === CPU_KIND) assign(part, 'cpu');
        else if (SUPPLY_KINDS.has(kind)) {
            // A supply symbol is one more pin of the supply on the inputs part.
            if (kind === 'vcc' && (params?.volts ?? 5) !== 5) refuse('DRAWN_PART', `"${id}" is not a 5 V supply`);
            ids.set(id, 'inputs');
        } else if (kind !== FIXTURE_KIND && !CHIP_ROLES.has(kind)) {
            refuse('DRAWN_PART', `the 386DX board has no model for "${id}" (${kind})`);
        } else if (params?.role !== undefined && !isRole(kind, params.role)) {
            refuse('DRAWN_PART', `"${id}" cannot have the role "${params.role}"`);
        } else if (params?.role !== undefined || isRole(kind, id)) assign(part, params?.role ?? id);
        else if (kind !== FIXTURE_KIND) chips.push(part);
        else {
            const terminals = params?.pins ?? part.terminals ?? [];
            const role = terminals.length === CHIP_DATA.length && CHIP_DATA.every(pin => terminals.includes(pin)) ? 'post' :
                [...ROLE_BY_TERMINAL].find(([terminal]) => terminals.includes(terminal))?.[1];
            assign(part, role ?? refuse('DRAWN_PART', `give "${id}" a params.role; its pins do not tell what it is`));
        }
    }
    if (!roles.has('cpu')) refuse('DRAWN_PART', 'the drawing has no 386DX');

    // An unnamed chip is known by its select line, and a ROM also by its byte lane.
    const cpu = roles.get('cpu'), selectors = [roles.get('decode'), roles.get('xram_bank')];
    const lanes = new Map(bitPins('d', 32).map((signal, bit) => [i80386DXPackagePin(signal).toLowerCase(), bit >> 3]));
    for (const part of chips) {
        const isROM = part.kind === ROM_KIND;
        let role;
        if (isROM) {
            const lane = CHIP_DATA.flatMap(pin => netOf(part.id, pin)).filter(end => end.part === cpu)
                .map(({terminal}) => lanes.get(terminal)).find(value => value !== undefined);
            if (lane !== undefined) role = `rom${lane}`;
        } else {
            role = netOf(part.id, 'csb').filter(end => selectors.includes(end.part))
                .map(({terminal}) => /^(x?ram\d+|text\d)_cs_n$/.exec(terminal)?.[1]).find(Boolean);
        }
        assign(part, role ?? refuse('DRAWN_PART', isROM ? `no data pin of "${part.id}" reaches the 386DX` :
            `"${part.id}" is on no select line of the decoder`));
    }
    return {ids, roles};
}

/** The board options which the drawn parts imply. */
function boardOptions({parts, netOf}, roles) {
    const has = role => roles.has(role);
    const find = role => parts.find(({id}) => id === roles.get(role));
    const ramChips = [...roles.keys()].filter(role => role.startsWith('ram')).length;
    let sramBytes = find('decode')?.params?.sramBytes;
    if (sramBytes === undefined) {
        // Four chips hold 64 KiB, or 128 KiB once A16 reaches them.
        const a16 = new Set([pinKey(roles.get('cpu'), i80386DXPackagePin('a16')), pinKey(roles.get('latch') ?? '', 'a16_q')]);
        const wide = [...roles].some(([role, id]) => role.startsWith('ram') &&
            netOf(id, 'a14').some(end => a16.has(pinKey(end.part, end.terminal))));
        sramBytes = ramChips === 4 && !wide ? 0x10000 : ramChips * 0x8000;
    }
    if (!I80386DX_SRAM_BYTES.includes(sramBytes)) refuse('DRAWN_PART', `${ramChips} SRAM chips do not fill a memory size`);
    const extendedKinds = new Set([...roles.keys()].filter(role => /^xram\d$/.test(role)).map(role => find(role).kind));
    if (extendedKinds.size > 1) refuse('DRAWN_PART', 'the SRAM above 1 MiB mixes two kinds of chip');
    const [chipBytes] = [...I80386DX_EXTENDED_CHIPS].find(([, kind]) => extendedKinds.has(kind)) ?? [0x200000];
    const extendedBytes = has('xram_bank') ? 0x800000 : chipBytes;
    const interrupts = has('pic') && netOf(roles.get('pic'), 'inta_n').length > 0;
    return {
        sramBytes, com1: has('com1'), pit: has('pit'), speaker: has('speaker'), refreshTimer: has('refresh_toggle'), haltCycle: has('halt_probe'), rtc: has('rtc'), pic: has('pic'), interrupts, atPIC: has('pic_secondary'), npx: has('npx'), npxPort: has('npx_port'), nmi: has('nmi_switch'),
        atDMA: has('dma_secondary'), floppy: has('fdc'), isa8237: has('isa_dma'), dma: has('dma'),
        hold: has('dma') || has('hold_switch'), pipelining: has('latch'), resetPort: has('reset_port'), keyboard: has('reset_port') && netOf(roles.get('reset_port'), 'irq1').length > 0,
        mouse: has('reset_port') && netOf(roles.get('reset_port'), 'irq12').length > 0, extendedMemory: has('a20_port') && extendedOptionOf(extendedBytes), openBus: has('data_pullups'), cga: has('cga'), vga: has('vga'), printer: has('lpt'), adlib: has('adlib')
    };
}

/**
 * Create the board which the drawing describes. `options` carries what is not
 * drawn: ROM and diskette contents, the hard disk's image and geometry,
 * `floppyBIOS`, the solver and a checkpoint.
 * Returns the board, the options derived from the parts, and the model part
 * of each drawn part. Faulty wiring is not repaired: it faults when it runs.
 */
export function createI80386DXCircuitBoard(document, options = {}) {
    if (!Array.isArray(document?.parts)) throw new TypeError('expected a drawn circuit with parts');
    if (document.vcc !== undefined && document.vcc !== 5) refuse('DRAWN_PART', 'the 386DX board needs a 5 V supply');
    const drawing = drawnNets(document);
    const {ids, roles} = assignRoles(drawing);
    const derived = boardOptions(drawing, roles);
    // The jumpers of a card are not drawn. Its interrupt goes where the wire does.
    if (roles.has('lan')) derived.network = networkSettings(options.network || true);
    if (roles.has('sound_blaster')) derived.soundBlaster = soundBlasterSettings(options.soundBlaster || true);
    if (roles.has('ide') && !options.hardDisk) refuse('DRAWN_PART', `"${roles.get('ide')}" needs the hardDisk option for its contents`);
    const supplies = new Map(drawing.parts.filter(({kind}) => SUPPLY_KINDS.has(kind)).map(({id, kind}) => [id, kind]));

    function drawnWires(_stock, manifest) {
        const terminals = new Map(manifest.map(({id, terminals: names}) =>
            [id, new Map(names.map(name => [name.toLowerCase(), name]))]));
        for (const role of terminals.keys()) {
            if (!roles.has(role)) refuse('DRAWN_PART', `the drawing lacks the ${role} part`);
        }
        for (const [role, id] of roles) {
            if (!terminals.has(role)) refuse('DRAWN_PART', `"${id}" has no place as the ${role} part of this board`);
        }
        return drawing.nets.flatMap(net => {
            const ends = net.map(({part, terminal}) => {
                const role = ids.get(part), kind = supplies.get(part);
                const pin = kind && kind !== terminal ? undefined : terminals.get(role).get(terminal);
                return [role, pin ?? refuse('DRAWN_WIRE', `"${part}" has no pin "${terminal}" to wire`)];
            });
            return ends.slice(1).map(([to, toTerminal], index) =>
                ({from: ends[index][0], fromTerminal: ends[index][1], to, toTerminal}));
        });
    }

    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend: 'compiled', ...options, ...derived, cpuPackage: 'pga132', editWires: drawnWires
    });
    return {board, options: derived, ids: Object.fromEntries(ids)};
}
