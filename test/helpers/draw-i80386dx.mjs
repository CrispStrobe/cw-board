import {createI80386DXMemoryBoard} from '../../src/experimental/i80386dx-memory-board.js';

function shuffled(items, random) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
}

/** The drawing of a bench: memory chips on breadboards, the rest beside them. */
export function draw386Board(options = {}, {seed = 1, chipsPerBoard = 4} = {}) {
    const random = () => {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        return (seed >>> 8) / 0x1000000;
    };
    const {parts, wires} = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', ...options}).describeTopology();
    const drawn = [], leads = new Map(), used = new Map(), names = new Map();
    // Chips carry no role: only their nets tell the bank and the byte lane.
    const isChip = id => /^(x?ram|rom|text)\d+$/.test(id);
    const chips = shuffled(parts.filter(({id}) => isChip(id)), random);
    const pitch = Math.max(...chips.map(({terminals}) => Math.ceil(terminals.length / 2))) + 1;
    chips.forEach(({id, terminals}, index) => {
        const boardId = `bb${Math.floor(index / chipsPerBoard) + 1}`, first = (index % chipsPerBoard) * pitch + 1;
        if (index % chipsPerBoard === 0) drawn.push({id: boardId, kind: 'breadboard', params: {size: 'full'}});
        // A DIP straddles the gutter: half of its pins in row f, the others back along row e.
        const half = Math.ceil(terminals.length / 2);
        const leadMap = Object.fromEntries(terminals.map((terminal, pin) =>
            [terminal, pin < half ? `f${first + pin}` : `e${first + pin - half}`]));
        const name = `IC${index + 1}`;
        names.set(id, name);
        for (const [terminal, hole] of Object.entries(leadMap)) leads.set(`${name}.${terminal}`, {boardId, hole});
        drawn.push({id: name, kind: id.startsWith('rom') ? '28c256' : id.startsWith('xram') ? terminals.includes('a19') ? 'as6c8008' : 'as6c4008' : '62256', params: {}, seat: {boardId, leadMap}});
    });
    for (const {id, terminals} of parts) {
        if (id === 'cpu') {
            names.set(id, 'U386');
            drawn.push({id: 'U386', kind: 'i80386dx_pga', params: {}});
        } else if (!isChip(id)) {
            // Half of the fixtures keep their name, the others only state a role.
            const name = random() < 0.5 ? id : `F-${id}`;
            names.set(id, name);
            drawn.push({id: name, kind: 'i80386dx_fixture', params: {pins: terminals, ...(name === id ? {} : {role: id})}});
        }
    }

    // Another free hole in the strip of a lead.
    const beside = ({boardId, hole}) => {
        const key = `${boardId} ${hole}`, next = (used.get(key) ?? 0) + 1;
        used.set(key, next);
        const row = hole[0] === 'f' ? 'ghij'[next - 1] : 'dcba'[next - 1];
        if (!row) throw new Error(`the strip of ${key} is full`);
        return {boardId, hole: row + hole.slice(1)};
    };
    const nets = new Map();
    for (const {from, fromTerminal, to, toTerminal} of wires) {
        const a = `${names.get(from)}.${fromTerminal}`, b = `${names.get(to)}.${toTerminal}`;
        const left = nets.get(a) ?? new Set([a]), right = nets.get(b) ?? new Set([b]);
        if (left === right) continue;
        for (const key of right) left.add(key);
        for (const key of left) nets.set(key, left);
    }
    const document = {vcc: 5, parts: shuffled(drawn, random), wires: [], holeWires: []};
    const rails = new Map([['vcc', 't+'], ['gnd', 't-']].map(([pin, rail]) => [nets.get(`${names.get('inputs')}.${pin}`), rail]));
    const end = key => {
        const lead = leads.get(key), split = key.indexOf('.');
        return lead ? beside(lead) : {part: key.slice(0, split), terminal: key.slice(split + 1)};
    };
    const connect = (a, b) => {
        const id = `w${document.wires.length + document.holeWires.length + 1}`;
        if (a.hole && b.hole && a.boardId === b.boardId) {
            document.holeWires.push({ref: id, boardId: a.boardId, a: a.hole, b: b.hole, color: 'red'});
        } else if (a.part && b.part && random() < 0.5) {
            document.wires.push({id, from: a.part, fromTerminal: a.terminal, to: b.part, toTerminal: b.terminal});
        } else document.wires.push({id, from: a, to: b});
    };
    for (const net of new Set(nets.values())) {
        const keys = shuffled(net, random), rail = rails.get(net);
        if (!rail) {
            for (let i = 1; i < keys.length; i++) connect(end(keys[i - 1]), end(keys[i]));
            continue;
        }
        const boards = drawn.filter(({kind}) => kind === 'breadboard').map(({id}) => id);
        let column = 1;
        const railHole = boardId => ({boardId, hole: `${rail}${column++ % 63 + 1}`});
        for (let i = 1; i < boards.length; i++) connect(railHole(boards[i - 1]), railHole(boards[i]));
        for (const key of keys) connect(end(key), railHole(leads.get(key)?.boardId ?? boards[0]));
    }
    return {document, names};
}
