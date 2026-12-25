/** Recognise authored 386DX board wiring from its nets, never from the order of its wires. */

const terminal = (part, pin) => `${part}.${String(pin).toLowerCase()}`;

/** Join wires into nets, each named by its smallest terminal as DigitalCircuit does. */
export function joinNets(parts, wires) {
    const parent = new Map(parts.flatMap(({id, pins}) => pins.map(pin => [terminal(id, pin), terminal(id, pin)])));
    const root = key => {
        while (parent.get(key) !== key) key = parent.get(key);
        return key;
    };
    for (const {from, fromTerminal, to, toTerminal} of wires) {
        const a = root(terminal(from, fromTerminal)), b = root(terminal(to, toTerminal));
        if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
    }
    for (const key of parent.keys()) parent.set(key, root(key));
    return parent;
}

/** Whether two sets of nets divide the given terminals in the same way. */
export function sameNets(left, right, terminals) {
    const forward = new Map(), backward = new Map();
    for (const key of terminals) {
        const a = left.get(key), b = right.get(key);
        if (!forward.has(a) && !backward.has(b)) {
            forward.set(a, b);
            backward.set(b, a);
        } else if (forward.get(a) !== b || backward.get(b) !== a) return false;
    }
    return true;
}

const isPermutation = (values, count) => values.length === count && new Set(values).size === count &&
    values.every(value => value >= 0 && value < count);
const inOrder = values => values.every((value, index) => value === index);

/**
 * Follow one memory chip's pins to the bank, lane and address bits they serve.
 * `slots` maps a select net to its bank and place there. Returns null unless
 * the chip answers every address of its place with a byte of its own.
 */
function recoverChip({id, readOnly, addressPins}, nets, {slots, address, data, levels, outputEnable, writeEnable}) {
    const net = pin => nets.get(terminal(id, pin));
    const slot = slots.get(net(readOnly ? 'ceb' : 'csb'));
    if (!slot || slot.readOnly !== readOnly || levels.get(net('vcc')) !== 1 || levels.get(net('gnd')) !== 0 ||
        net('oeb') !== (readOnly ? net('ceb') : outputEnable) ||
        (readOnly ? levels.get(net('web')) !== 1 : net('web') !== writeEnable)) return null;

    const dataBits = Array.from({length: 8}, (_, bit) => data.get(net(`d${bit}`)) ?? -1);
    const lane = dataBits[0] >> 3;
    if (lane < 0 || (slot.lane !== undefined && slot.lane !== lane) ||
        !isPermutation(dataBits.map(bit => bit < 0 ? -1 : bit - lane * 8), 8)) return null;

    const addressBits = [];
    let fixed = 0;
    for (const [pin, name] of addressPins.entries()) {
        const key = net(name);
        if (levels.has(key)) {
            fixed |= levels.get(key) << pin;
            addressBits.push(null);
        } else addressBits.push(address.get(key) ?? -1);
    }
    if (!isPermutation(addressBits.filter(bit => bit !== null), slot.addressBits)) return null;

    const byteOrder = dataBits.map(bit => bit & 7);
    // A lower-half chip in stock order needs no translation.
    const plain = fixed === 0 && inOrder(byteOrder) && inOrder(addressBits.slice(0, slot.addressBits));
    const place = {bank: slot.bank, index: slot.index ?? lane, id};
    if (plain) return {...place, order: null};
    const offsets = Uint32Array.from({length: 2 ** slot.addressBits}, (_, offset) =>
        addressBits.reduce((sum, bit, pin) => bit === null ? sum : sum | (((offset >>> bit) & 1) << pin), fixed));
    const store = Uint8Array.from({length: 256}, (_, value) =>
        byteOrder.reduce((sum, bit, pin) => sum | (((value >>> bit) & 1) << pin), 0));
    const load = new Uint8Array(256);
    for (const [value, stored] of store.entries()) load[stored] = value;
    return {...place, order: {offsets, store, load}};
}

/**
 * Describe the memory map that the nets implement, or null when a transfer
 * needs the nets to find out. Chips may trade places, and each may take its
 * bank's address lines and its lane's data lines in any order. PIC requests
 * may come from any one source. Every other net has to match the board's own.
 */
export function recoverMemoryMap({nets, stock, memories, banks, address, data, requests, requestSources,
    powerHigh, powerLow, outputEnable, writeEnable}) {
    const memoryIds = new Set(memories.map(({id}) => id));
    const movable = new Set(requests);
    const fixed = [...stock.keys()].filter(key => !movable.has(key) && !memoryIds.has(key.slice(0, key.indexOf('.'))));
    if (!sameNets(nets, stock, fixed)) return null;
    const sources = new Set(requestSources.map(key => nets.get(key)));
    if (requests.some(key => !sources.has(nets.get(key)))) return null;

    const slots = new Map();
    const places = {};
    for (const {bank, selects, readOnly, addressBits, count} of banks) {
        places[bank] = new Array(count).fill(null);
        for (const [index, select] of selects.entries()) {
            // One ROM select serves all four lanes. SRAM has one for each chip.
            slots.set(nets.get(select), {bank, readOnly, addressBits,
                ...(selects.length > 1 ? {index, lane: index & 3} : {})});
        }
    }
    const context = {
        slots, outputEnable: nets.get(outputEnable), writeEnable: nets.get(writeEnable),
        address: new Map(address.map((key, bit) => [nets.get(key), bit])),
        data: new Map(data.map((key, bit) => [nets.get(key), bit])),
        levels: new Map([[nets.get(powerHigh), 1], [nets.get(powerLow), 0]])
    };
    for (const memory of memories) {
        const place = recoverChip(memory, nets, context);
        if (!place || places[place.bank][place.index]) return null;
        places[place.bank][place.index] = place;
    }
    return Object.values(places).every(bank => bank.every(Boolean)) ? places : null;
}
