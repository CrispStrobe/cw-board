import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DigitalCircuit,readBits} from '../src/experimental/digital-circuit.js';
import {CompiledDigitalCircuit} from '../src/experimental/compiled-digital-circuit.js';
import {createHarrisMemoryBoard} from '../src/experimental/harris-80c286-memory-board.js';
import {registerBusMemory} from '../src/devices/bus-memory.js';
import {getDevice} from '../src/devices.js';
import {createMaskedBusMemorySettlement, createScheduledBusMemorySettlement, DigitalBusMemoryAdapter, settleBusMemories} from '../src/experimental/latched-memory-components.js';
registerBusMemory();
const wire=(from,to)=>({from,fromTerminal:'p',to,toTerminal:'p'});
const pair=options=>[new DigitalCircuit({enabled:true,...options}),new CompiledDigitalCircuit({enabled:true,...options})];
test('compiled net gate and board backend selection are explicit',()=>{
    assert.throws(()=>new CompiledDigitalCircuit({parts:[]}),{code:'EXPERIMENT_DISABLED'});
    assert.throws(()=>createHarrisMemoryBoard({enabled:true,netBackend:'typo'}),/netBackend/);
    assert.throws(()=>createHarrisMemoryBoard({enabled:true,decoderSpecialization:true}),/compiled/);
    assert.equal(createHarrisMemoryBoard({enabled:true}).capabilities.netBackend,'reference');
});
test('indexed nets match reference for all three-driver logic combinations and wire orderings',()=>{
    for(const reverse of [false,true]) {
        const parts=['a','B','c','in'].map(id=>({id,pins:['p','q'],outputs:id==='in'?[]:['p']}));
        const wires=[wire('a','B'),wire('B','c'),wire('c','in')];
        const [ref,fast]=pair({parts:reverse?parts.reverse():parts,wires:reverse?wires.reverse():wires});
        for(const a of [0,1,'X','Z'])for(const b of [0,1,'X','Z'])for(const c of [0,1,'X','Z']) {
            for(const net of [ref,fast]){net.drive('a',{p:a});net.drive('B',{p:b});net.drive('c',{p:c});}
            assert.deepEqual(fast.resolve(),ref.resolve());assert.equal(fast.settle(),ref.settle());
            assert.deepEqual(fast.snapshot,ref.snapshot);assert.deepEqual(fast.drives,ref.drives);
            assert.deepEqual(fast.inspect('in','P'),ref.inspect('in','P'));
        }
    }
});
test('compiled deltas preserve simultaneous evaluation, omission release and settled diagnostics',()=>{
    const [ref,fast]=pair({parts:[{id:'in',pins:['p'],outputs:['p']},
        {id:'gate',pins:['p','q'],outputs:['q'],evaluate:r=>r('p')==='Z'?{}:{q:r('p')}},
        {id:'sink',pins:['p','q'],outputs:['q'],evaluate:r=>({q:r('p')})}],
        wires:[wire('in','gate'),{from:'gate',fromTerminal:'q',to:'sink',toTerminal:'p'}]});
    for(const value of [1,0,'X','Z',1]) {
        ref.drive('in',{p:value});fast.drive('in',{p:value});
        assert.deepEqual(fast.resolve(),ref.resolve());assert.deepEqual(fast.snapshot,ref.snapshot);
        assert.equal(fast.settle(),ref.settle());assert.deepEqual(fast.snapshot,ref.snapshot);
        const copy=fast.inspect('in','p');copy.drivers.length=0;copy.value='bad';
        assert.deepEqual(fast.inspect('in','p'),ref.inspect('in','p'));
    }
});
test('compiled batches remain atomic with case aliases and bound readers use settled values',()=>{
    const [ref,fast]=pair({parts:[{id:'a',pins:['P','q'],outputs:['P','q']}]});
    const bound=fast.bind('a');assert.equal(bound,fast.bind('a'));
    for(const net of [ref,fast]){net.drive('a',{P:1,q:0});net.settle();}
    for(const net of [ref,fast])assert.throws(()=>net.drive('a',{P:0,q:'bad'}),/invalid logic level/);
    bound.drive({p:0,P:1,q:0});assert.equal(bound.require('P'),1);
    assert.equal(fast.settle(),0);assert.deepEqual(fast.snapshot,ref.snapshot);
    assert.throws(()=>bound.read('missing'),/unknown terminal/);
});
test('bound scalar pins retain settled levels and contention diagnostics', () => {
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [
            {id: 'source', pins: ['p', 'input'], outputs: ['p']},
            {id: 'peer', pins: ['p'], outputs: ['p']}
        ],
        wires: [wire('source', 'peer')]
    });
    const output = net.bind('source');
    const drive = output.pinDriver('p');
    const probe = net.bind('peer').levelReader('p');
    assert.equal(probe(), 'Z');
    assert.throws(() => output.pinDriver('input'), /not an output source.input/);

    drive(1);
    net.resolve();
    assert.equal(probe(), 'Z');
    net.settle();
    assert.equal(probe(), 1);
    assert.throws(() => drive(2), /invalid logic level/);
    net.drive('peer', {p: 0});
    net.settle();
    assert.equal(probe(), 'X');
    assert.throws(() => net.require('peer', 'p'), {code: 'CONTENTION'});
    drive('Z');
    net.settle();
    assert.equal(probe(), 0);
});

test('compiled vector readers preserve bit 31 and reject nonbinary inputs', () => {
    const pins = Array.from({length: 32}, (_, bit) => `a${bit}`);
    const value = read => ({ready: Number(read() === 0x80000001)});
    const options = {
        enabled: true,
        parts: [
            {id: 'source', pins, outputs: pins},
            {
                id: 'target', pins: [...pins, 'ready'], outputs: ['ready'],
                evaluate: read => value(() => readBits(pins, read)),
                compileEvaluate: ({vector}) => {
                    const read = vector(pins);
                    return () => value(read);
                }
            }
        ],
        wires: pins.map(pin => ({from: 'source', fromTerminal: pin, to: 'target', toTerminal: pin}))
    };
    const reference = new DigitalCircuit(options);
    const compiled = new CompiledDigitalCircuit({...options, compileEvaluators: true});
    for (const level of [1, 'X', 'Z', 0, 1]) {
        for (const circuit of [reference, compiled]) {
            circuit.drive('source', Object.fromEntries(pins.map((pin, bit) => [pin, bit === 31 ? level : Number(bit === 0)])));
            circuit.settle();
            assert.equal(circuit.read('target', 'ready'), Number(level === 1));
        }
    }
});

test('compiled input declarations skip output-only changes and retain wired feedback', () => {
    for (const wiredFeedback of [false, true]) {
        let evaluations = 0;
        const output = (input, feedback) => Number(input === 1 || feedback === 1);
        const wires = [
            {from: 'source', fromTerminal: 'p', to: 'gate', toTerminal: 'input'},
            {from: 'gate', fromTerminal: 'q', to: 'probe', toTerminal: 'p'}
        ];
        if (wiredFeedback) wires.push({from: 'gate', fromTerminal: 'q', to: 'gate', toTerminal: 'feedback'});
        const circuit = new CompiledDigitalCircuit({
            enabled: true,
            compileEvaluators: true,
            wires,
            parts: [
                {id: 'source', pins: ['p'], outputs: ['p']},
                {id: 'probe', pins: ['p'], outputs: ['p']},
                {
                    id: 'gate', pins: ['input', 'feedback', 'q'], outputs: ['q'],
                    compiledInputPins: ['input', 'feedback'],
                    evaluate: read => ({q: output(read('input'), read('feedback'))}),
                    compileEvaluateWord({pin}) {
                        const input = pin('input'), feedback = pin('feedback');
                        return () => {
                            evaluations++;
                            return output(input(), feedback());
                        };
                    }
                }
            ]
        });

        circuit.drive('source', {p: 1});
        circuit.settle();
        assert.equal(circuit.read('probe', 'p'), 1);
        assert.equal(evaluations, wiredFeedback ? 2 : 1);

        circuit.drive('probe', {p: 0});
        circuit.settle();
        assert.equal(circuit.read('probe', 'p'), 'X');
        assert.equal(evaluations, wiredFeedback ? 3 : 1);

        if (!wiredFeedback) {
            circuit.drive('probe', {p: 'Z'});
            circuit.drive('gate', {q: 0});
            circuit.settle();
            assert.equal(circuit.read('probe', 'p'), 1);
            assert.equal(evaluations, 2);

            circuit.drive('probe', {p: 0});
            circuit.settle();
            assert.equal(circuit.read('probe', 'p'), 'X');
            assert.equal(evaluations, 2);
        }
    }
});

test('compiled output words preserve bit 31 and stage alongside named evaluators', () => {
    const outputs = Array.from({length: 32}, (_, bit) => `o${bit}`);
    const value = input => input === 1 ? 0x80000001 : 0;
    const named = word => Object.fromEntries(outputs.map((pin, bit) => [pin, (word >>> bit) & 1]));
    let invalid = false;
    const options = {
        enabled: true,
        parts: [
            {id: 'source', pins: ['p'], outputs: ['p']},
            {id: 'decode', pins: ['p', ...outputs], outputs, evaluate: read => named(value(read('p'))),
                compileEvaluateWord({pin}) {
                    const read = pin('p');
                    return () => invalid ? 2 ** 32 : value(read());
                }},
            {id: 'probe', pins: ['p', 'q'], outputs: ['q'], evaluate: read => ({q: read('p')})}
        ],
        wires: [
            wire('source', 'decode'),
            {from: 'decode', fromTerminal: 'o31', to: 'probe', toTerminal: 'p'}
        ]
    };
    const reference = new DigitalCircuit(options);
    const compiled = new CompiledDigitalCircuit({...options, compileEvaluators: true});
    for (const level of [0, 1, 'Z', 1]) {
        for (const circuit of [reference, compiled]) circuit.drive('source', {p: level});
        assert.equal(compiled.settle(), reference.settle());
        assert.deepEqual(compiled.snapshot, reference.snapshot);
        assert.equal(compiled.read('probe', 'q'), Number(level === 1));
    }

    invalid = true;
    const published = compiled.snapshot;
    compiled.drive('source', {p: 0});
    assert.throws(() => compiled.settle(), /invalid compiled output word/);
    assert.deepEqual(compiled.snapshot, published);
    assert.equal(compiled.drives.get('decode.o0'), 1);
    assert.equal(compiled.drives.get('decode.o31'), 1);

    invalid = false;
    for (const circuit of [reference, compiled]) {
        circuit.drive('source', {p: 'X'});
        circuit.settle();
    }
    assert.deepEqual(compiled.snapshot, reference.snapshot);
});

test('compiled nonconvergence preserves published state and permits recovery',()=>{
    const [ref,fast]=pair({maxDeltas:4,parts:[{id:'in',pins:['p'],outputs:['p']},
        {id:'gate',pins:['p','q'],outputs:['q'],evaluate:r=>({q:r('p')===1?(r('q')===1?0:1):0})}],wires:[wire('in','gate')]});
    for(const net of [ref,fast]){net.drive('in',{p:1});assert.throws(()=>net.settle(),{code:'NON_CONVERGENT'});}
    assert.deepEqual(fast.snapshot,ref.snapshot);
    for(const net of [ref,fast]){net.drive('in',{p:0});net.settle();}
    assert.deepEqual(fast.snapshot,ref.snapshot);
});
for(const [memoryScheduling,decoderSpecialization] of [[false,false],[true,false],[true,true]])test(`compiled wired memory transactions retain every sampled bus output, READY wait and write (scheduled=${memoryScheduling},specialized=${decoderSpecialization})`,()=>{
    const [ref,fast]=['reference','compiled'].map(netBackend=>createHarrisMemoryBoard({enabled:true,netBackend,memoryScheduling:netBackend==='compiled'&&memoryScheduling,decoderSpecialization:netBackend==='compiled'&&decoderSpecialization,ramBytes:131072,textRAM:true}));
    ref.initialize();fast.initialize();
    for(const address of [0x501,0xffff,0x10000,0xb8001])for(const kind of ['memory-write','memory-read']) {
        const transaction={kind,address,width:2,value:kind==='memory-write'?0xbeef:0};ref.submit(transaction);fast.submit(transaction);
        let done=false;
        for(let i=0;i<32;i++) {
            const input={ready_n:Number(i<8)},a=ref.clock(input),b=fast.clock(input);
            assert.deepEqual(b,a);assert.deepEqual(fast.bus.outputs,ref.bus.outputs);
            assert.deepEqual(fast.circuit.snapshot,ref.circuit.snapshot);
            if(a?.last){done=true;break;}
        }
        assert.ok(done);assert.deepEqual(fast.bus.getTrace(),ref.bus.getTrace());
    }
    for(const id of ['ram0','ram1','ram1_0','ram1_1','text0','text1'])assert.deepEqual(fast.inspectMemory(id),ref.inspectMemory(id));
});
test('compiled missing READY wiring retains the named floating fault',()=>{
    for(const netBackend of ['reference','compiled'])for(const memoryScheduling of netBackend==='compiled'?[false,true]:[false]) {
        const board=createHarrisMemoryBoard({enabled:true,netBackend,memoryScheduling,editWires:w=>w.filter(x=>!(x.to==='cpu'&&x.toTerminal==='ready_n'))});
        board.initialize();board.submit({kind:'memory-read',address:0x500,width:1});
        assert.throws(()=>{for(let i=0;i<20;i++)board.clock();},{code:'FLOATING'});
    }
});

test('compiled watchers report only published logic/conflict changes and validate all pins',()=>{
    const net=new CompiledDigitalCircuit({enabled:true,parts:['a','b'].map(id=>({id,pins:['p','q'],outputs:['p']})),wires:[wire('a','b')]});
    const watch=net.bind('a').watch(['p']);assert.equal(watch(),true);assert.equal(watch(),false);
    assert.throws(()=>net.bind('a').watch(['p','bad']),/unknown terminal/);
    net.drive('a',{p:'X'});net.resolve();assert.equal(watch(),false);net.settle();assert.equal(watch(),true);
    net.drive('a',{p:0});net.drive('b',{p:1});net.settle();assert.equal(watch(),true); // X -> conflicting X
    net.drive('a',{p:0});net.settle();assert.equal(watch(),false);
    assert.throws(()=>createHarrisMemoryBoard({enabled:true,memoryScheduling:true}),/compiled/);
});

test('compiled watchers consume notifications independently on the same physical nets', () => {
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [
            {id: 'source', pins: ['p', 'q'], outputs: ['p', 'q']},
            {id: 'peer', pins: ['p', 'q']}
        ],
        wires: [wire('source', 'peer'), {from: 'source', fromTerminal: 'q', to: 'peer', toTerminal: 'q'}]
    });
    const first = net.bind('source').watch(['p', 'q']);
    assert.equal(first(), true);
    assert.equal(first(), false);
    const second = net.watchPins([['peer', 'q'], ['peer', 'p'], ['source', 'p']]);
    assert.equal(second(), true);
    assert.equal(first(), false);

    net.drive('source', {p: 0, q: 1});
    net.settle();
    assert.equal(first(), true);
    assert.equal(first(), false);
    assert.equal(second(), true);
    net.drive('source', {q: 'X'});
    net.settle();
    assert.equal(second(), true);
    assert.equal(second(), false);
    assert.equal(first(), true);
});

test('fixed watches remain active when a tracker replaces its dependencies', () => {
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [{id: 'source', pins: ['p', 'q'], outputs: ['p', 'q']}]
    });
    const binding = net.bind('source');
    const fixed = binding.watch(['p']);
    assert.equal(fixed(), true);
    net.drive('source', {p: 0, q: 0});
    net.settle();
    assert.equal(fixed(), true);

    const tracked = binding.tracker();
    assert.equal(tracked.invoke(read => read('p')), 0);
    const later = binding.watch(['p', 'q']);
    assert.equal(later(), true);
    assert.equal(tracked.invoke(read => read('q')), 0);

    net.drive('source', {p: 1});
    net.settle();
    assert.equal(fixed(), true);
    assert.equal(later(), true);
    assert.equal(tracked.changed(), false);

    net.drive('source', {q: 1});
    net.settle();
    assert.equal(fixed(), false);
    assert.equal(later(), true);
    assert.equal(tracked.changed(), true);
});

test('compiled resolutions queue each affected evaluator once in part order', () => {
    const calls = [];
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [
            {id: 'source', pins: ['p', 'q'], outputs: ['p', 'q']},
            {id: 'first', pins: ['p'], outputs: [], evaluate: read => {
                calls.push(['first', read('p')]);
                return {};
            }},
            {id: 'second', pins: ['p', 'q'], outputs: [], evaluate: read => {
                calls.push(['second', read('p'), read('q')]);
                return {};
            }}
        ],
        wires: [
            wire('source', 'first'),
            wire('source', 'second'),
            {from: 'source', fromTerminal: 'q', to: 'second', toTerminal: 'q'}
        ]
    });
    calls.length = 0;
    net.drive('source', {q: 1});
    net.resolve();
    net.drive('source', {p: 0});
    net.resolve();
    net.drive('source', {q: 0});
    net.resolve();
    assert.deepEqual(calls, []);
    assert.equal(net.settle(), 0);
    assert.deepEqual(calls, [['first', 0], ['second', 0, 0]]);
    net.settle();
    assert.equal(calls.length, 2);
});

test('compiled settlement publishes driver changes without rescheduling unrelated gates', () => {
    let calls = 0;
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [
            ...['a', 'b', 'input'].map(id => ({id, pins: ['p'], outputs: ['p']})),
            {id: 'gate', pins: ['p', 'q'], outputs: ['q'], evaluate: read => {
                calls++;
                return {q: read('p')};
            }}
        ],
        wires: [wire('a', 'b'), wire('input', 'gate')]
    });
    const watch = net.bind('a').watch(['p']);
    assert.equal(watch(), true);
    const initialCalls = calls;

    net.drive('a', {p: 1});
    net.resolve();
    assert.equal(net.read('a', 'p'), 'Z');
    assert.equal(net.settle(), 0);
    assert.equal(watch(), true);
    net.drive('a', {p: 0});
    net.drive('a', {p: 'Z'});
    net.drive('b', {p: 1});
    assert.deepEqual(net.resolve().get(net.root('a.p')).drivers, [{pin: 'b.p', value: 1}]);
    assert.deepEqual(net.inspect('a', 'p').drivers, [{pin: 'a.p', value: 1}]);
    assert.equal(net.settle(), 0);
    assert.equal(watch(), false);
    assert.deepEqual(net.inspect('a', 'p').drivers, [{pin: 'b.p', value: 1}]);

    net.drive('a', {p: 0});
    assert.equal(net.resolve().get(net.root('a.p')).conflict, true);
    net.drive('a', {p: 'Z'});
    assert.equal(net.settle(), 0);
    assert.equal(watch(), false, 'a transient conflict was never published');
    assert.deepEqual(net.inspect('a', 'p').drivers, [{pin: 'b.p', value: 1}]);
    assert.equal(calls, initialCalls);

    net.drive('input', {p: 0});
    assert.equal(net.settle(), 1);
    assert.equal(net.read('gate', 'q'), 0);
    assert.ok(calls > initialCalls);
});

test('compiled resolution handles more drivers than fit in the packed tallies', () => {
    const pins = Array.from({length: 1024}, (_, i) => `d${i}`);
    const [reference, compiled] = pair({
        parts: [{id: 'bank', pins, outputs: pins}, {id: 'bus', pins: ['p']}],
        wires: pins.map(pin => ({from: 'bank', fromTerminal: pin, to: 'bus', toTerminal: 'p'}))
    });
    for (const circuit of [reference, compiled]) {
        assert.equal(circuit.drives.has('bank.d0'), false);
        circuit.drive('bank', Object.fromEntries(pins.map(pin => [pin, 0])));
        circuit.settle();
        assert.equal(circuit.read('bus', 'p'), 0);
    }
    for (const value of [1, 'X', 'Z']) {
        for (const circuit of [reference, compiled]) {
            circuit.drive('bank', {d0: value});
            circuit.settle();
            assert.equal(circuit.drives.get('bank.d0'), value);
        }
        assert.deepEqual(compiled.inspect('bus', 'p'), reference.inspect('bus', 'p'));
    }
});

test('contention-only changes notify watchers without reevaluating an unchanged X', () => {
    let calls = 0;
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [
            ...['low', 'high', 'unknown'].map(id => ({id, pins: ['p'], outputs: ['p']})),
            {id: 'probe', pins: ['p'], evaluate: () => { calls++; return {}; }}
        ],
        wires: ['low', 'high', 'unknown'].map(id => wire(id, 'probe'))
    });
    const probe = net.bind('probe');
    const changed = probe.watch(['p']);
    const vector = probe.vectorReader(['p']);
    const tryVector = probe.tryVectorReader(['p']);

    net.drive('unknown', {p: 'X'});
    net.settle();
    assert.equal(changed(), true);
    assert.throws(vector, {code: 'UNKNOWN'});
    const evaluations = calls;

    net.drive('low', {p: 0});
    net.settle();
    assert.equal(changed(), false);
    assert.equal(net.inspect('probe', 'p').drivers.length, 2);

    net.drive('high', {p: 1});
    net.resolve();
    assert.equal(changed(), false);
    assert.throws(vector, {code: 'UNKNOWN'});
    net.settle();
    assert.equal(changed(), true);
    assert.equal(probe.read('p'), 'X');
    assert.equal(tryVector(), null);
    assert.throws(vector, {code: 'CONTENTION'});
    assert.equal(calls, evaluations);

    net.drive('high', {p: 'Z'});
    net.settle();
    assert.equal(changed(), true);
    assert.throws(vector, {code: 'UNKNOWN'});
    assert.equal(calls, evaluations);
});

test('compiled scalar and vector readers use published levels and preserve pin faults', () => {
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [{id: 'source', pins: ['p', 'q'], outputs: ['p', 'q']},
            {id: 'peer', pins: ['p'], outputs: ['p']}],
        wires: [wire('source', 'peer')]
    });
    const source = net.bind('source');
    const read = source.vectorReader(['q', 'p']);
    const tryRead = source.tryVectorReader(['q', 'p']);
    assert.equal(tryRead(), null);
    const readP = source.pinReader('P');
    const readQ = source.pinReader('q');
    assert.throws(() => source.vectorReader(['absent']), /unknown terminal/);
    assert.throws(() => source.pinReader('absent'), /unknown terminal/);
    net.drive('source', {p: 1, q: 0});
    net.settle();
    assert.equal(read(), 2);
    assert.equal(tryRead(), 2);
    assert.equal(readP(), 1);
    net.drive('source', {q: 1});
    assert.equal(read(), 2, 'the reader uses published levels');
    assert.equal(readQ(), 0);
    net.settle();
    assert.equal(read(), 3);
    assert.equal(readQ(), 1);
    net.drive('peer', {p: 0});
    net.settle();
    assert.throws(read, {code: 'CONTENTION'});
    assert.equal(tryRead(), null);
    assert.throws(readP, {code: 'CONTENTION', message: /source.p/});
    net.drive('source', {p: 'Z', q: 'Z'});
    net.settle();
    assert.throws(read, {code: 'FLOATING'});
    assert.throws(readQ, {code: 'FLOATING', message: /source.q/});
});

for (const writeJournal of [false, true]) test(`scheduled memory preserves write edges and update overrides (journal=${writeJournal})`, () => {
    const model={...getDevice('62256')};
    const memory=new DigitalBusMemoryAdapter({enabled:true,id:'ram',kind:'62256',model,writeJournal});
    const pins=memory.part().pins;
    const net=new CompiledDigitalCircuit({enabled:true,parts:[memory.part(),{id:'source',pins,outputs:pins}],
        wires:pins.map(pin=>({from:'source',fromTerminal:pin,to:'ram',toTerminal:pin}))});
    const binding=memory.scheduledBinding(net.bind('ram'));
    let previews=0;const preview=memory.preview.bind(memory);memory.preview=(...args)=>{previews++;return preview(...args);};
    let packedPreviews = 0;
    const packed = model.previewDigital;
    model.previewDigital = (...args) => { packedPreviews++; return packed(...args); };
    const drive=values=>{net.drive('source',values);settleBusMemories(net,[memory],8,[binding]);};
    drive(Object.fromEntries(pins.map(p=>[p,['vcc','csb','oeb','web','d0'].includes(p)?1:0])));
    const initial=previews;drive({});drive({a0:1});assert.equal(previews,initial);
    drive({csb:0,web:0});drive({});assert.equal(memory.inspect().writes,0);
    drive({web:1});assert.equal(memory.inspect().writes,1);assert.equal(memory.inspect().bytes[1],1);
    const done=previews;drive({});assert.equal(previews,done);
    assert.equal(packedPreviews > 0, writeJournal);
    const beforeOverride = packedPreviews;
    model.update=(...args)=>model.eventDrivenUpdate(...args);
    drive({});assert.equal(previews,done+1);
    drive({web:0,d1:1});drive({});drive({web:1});
    assert.equal(memory.inspect().bytes[1],3);
    assert.equal(packedPreviews,beforeOverride);
    assert.throws(()=>drive({vcc:'Z'}),{code:'FLOATING'}); // idle power still checked
});

test('packed memory controls preserve power and select fault ordering', () => {
    const memory = new DigitalBusMemoryAdapter({
        enabled: true, id: 'ram', kind: '62256', model: getDevice('62256'), writeJournal: true
    });
    const pins = memory.part().pins;
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [memory.part(), {id: 'source', pins, outputs: pins}],
        wires: pins.map(pin => ({from: 'source', fromTerminal: pin, to: 'ram', toTerminal: pin}))
    });
    const settle = createScheduledBusMemorySettlement(net, [memory]);
    net.drive('source', {vcc: 0, gnd: 'Z', oeb: 1, web: 1});
    assert.throws(settle, {code: 'MEMORY_POWER', message: /ram/});
    net.drive('source', {vcc: 1, gnd: 0});
    assert.doesNotThrow(settle); // Select is floating, with neither command asserted.
    net.drive('source', {oeb: 0});
    assert.throws(settle, {code: 'FLOATING', message: /ram\.csb/});
});

test('a stable memory group skips polling and wakes for writes, overrides and power faults', () => {
    const model = {...getDevice('62256')};
    const memory = new DigitalBusMemoryAdapter({enabled: true, id: 'ram', kind: '62256', model, writeJournal: true});
    const pins = memory.part().pins;
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [memory.part(), {id: 'source', pins, outputs: pins}, {id: 'other', pins: ['p'], outputs: ['p']}],
        wires: pins.map(pin => ({from: 'source', fromTerminal: pin, to: 'ram', toTerminal: pin}))
    });
    let polls = 0;
    const scheduledBinding = memory.scheduledBinding.bind(memory);
    memory.scheduledBinding = binding => {
        const scheduled = scheduledBinding(binding);
        return {...scheduled, needsUpdate() {
            polls++;
            return scheduled.needsUpdate();
        }};
    };
    const settle = createScheduledBusMemorySettlement(net, [memory]);
    const drive = values => {
        net.drive('source', values);
        settle();
    };
    drive(Object.fromEntries(pins.map(pin => [pin, ['vcc', 'csb', 'oeb', 'web', 'd0'].includes(pin) ? 1 : 0])));
    const initialPolls = polls;
    net.drive('other', {p: 1});
    settle();
    drive({a0: 1, d1: 1});
    settle();
    assert.equal(polls, initialPolls);

    drive({csb: 0, web: 0, d1: 0});
    assert.equal(memory.inspect().writes, 0);
    drive({d1: 1});
    drive({web: 1});
    assert.equal(memory.inspect().writes, 1);
    assert.equal(memory.inspect().bytes[1], 3);

    const dataPins = memory.part().outputs;
    drive({...Object.fromEntries(dataPins.map(pin => [pin, 'Z'])), oeb: 0});
    assert.equal(net.bind('ram').vectorReader(dataPins)(), 3);
    settle();
    const readPolls = polls;
    let customUpdates = 0;
    model.update = (...args) => {
        customUpdates++;
        return model.eventDrivenUpdate(...args);
    };
    settle();
    assert.ok(polls > readPolls);
    assert.ok(customUpdates > 0, 'an overridden model still updates with steady pins');
    assert.throws(() => drive({vcc: 'Z'}), /FLOATING: ram\.vcc/);
});

for (const masked of [false, true]) test(`an idle peer skips address polling but sees select and power changes (masked=${masked})`, () => {
    const makeBank = (id, contents) => new DigitalBusMemoryAdapter({
        enabled: true, id, kind: '62256', model: getDevice('62256'),
        contents: Uint8Array.from(contents), writeJournal: true
    });
    const first = makeBank('first', [0x11, 0x11]);
    const second = makeBank('second', [0x22, 0x33]);
    const common = first.part().pins;
    const sourcePins = [...common, 'second_select', 'second_power', 'second_address'];
    const net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [first.part(), second.part(), {id: 'source', pins: sourcePins, outputs: sourcePins}],
        wires: [first, second].flatMap(bank => common.map(pin => ({
            from: 'source',
            fromTerminal: bank === second && pin === 'csb' ? 'second_select' :
                bank === second && pin === 'vcc' ? 'second_power' :
                    bank === second && masked && pin === 'a0' ? 'second_address' : pin,
            to: bank.id,
            toTerminal: pin
        })))
    });
    let secondBusPolls = 0;
    if (masked) {
        const preview = second.preview.bind(second);
        second.preview = (...args) => {
            secondBusPolls++;
            return preview(...args);
        };
    } else {
        const originalBinding = second.scheduledBinding.bind(second);
        second.scheduledBinding = binding => originalBinding({...binding, watch(pins) {
            const changed = binding.watch(pins);
            if (!pins.includes('a0')) return changed;
            return () => {
                secondBusPolls++;
                return changed();
            };
        }});

    }
    const settle = (masked ? createMaskedBusMemorySettlement : createScheduledBusMemorySettlement)(net, [first, second]);
    const read = net.bind('first').vectorReader(first.part().outputs);
    const drive = values => {
        net.drive('source', values);
        settle();
    };
    drive(Object.fromEntries(sourcePins.map(pin => [
        pin, first.part().outputs.includes(pin) ? 'Z' : Number(
            ['vcc', 'second_power', 'second_select', 'web'].includes(pin))
    ])));
    assert.equal(read(), 0x11);
    const initialPolls = secondBusPolls;
    drive({a0: 1});
    assert.equal(read(), 0x11);
    assert.equal(secondBusPolls, initialPolls);

    drive({csb: 1, second_select: 0});
    assert.equal(read(), masked ? 0x22 : 0x33);
    if (masked) {
        drive({a0: 0, second_address: 1});
        assert.equal(read(), 0x33);
    }
    assert.ok(secondBusPolls > initialPolls);
    drive({csb: 0, second_select: 1});
    assert.equal(read(), 0x11);
    assert.throws(() => drive({second_power: 'Z'}), /FLOATING: second\.vcc/);
});

test('reverse evaluator scheduling preserves part order, deduplicates and recovers after a throw',()=>{
    for(const Circuit of [DigitalCircuit,CompiledDigitalCircuit]) {
        const calls=[];let fail=false;
        const net=new Circuit({enabled:true,parts:[{id:'in',pins:['p','q'],outputs:['p','q']},
            ...['first','second','unrelated'].map(id=>({id,pins:['p','q','out'],outputs:['out'],evaluate:r=>{
                calls.push(id);if(fail&&id==='first')throw new Error('probe');return {out:r('p')};
            }}))],wires:['first','second'].flatMap(id=>['p','q'].map(pin=>({from:'in',fromTerminal:pin,to:id,toTerminal:pin})))});
        net.drive('in',{q:0,p:0});net.settle();calls.length=0;
        net.drive('in',{q:1,p:1});net.settle();
        assert.deepEqual(calls,['first','second','first','second']); // output feedback requires the second delta
        calls.length=0;fail=true;net.drive('in',{p:0});assert.throws(()=>net.settle(),/probe/);
        fail=false;net.drive('in',{p:1});net.settle();
        assert.deepEqual(calls,['first','first','second']);
    }
});

for (const exclusiveDataDrivers of [false, true]) test(
    `packed memory drives and releases physical data pins (exclusive=${exclusiveDataDrivers})`, () => {
    const memory = new DigitalBusMemoryAdapter({
        enabled: true, id: 'rom', kind: '28c256', model: getDevice('28c256'),
        contents: Uint8Array.of(0, 0xa6), readOnly: true, writeJournal: true
    });
    const pins = memory.part().pins;
    const net = new CompiledDigitalCircuit({
        enabled: true, parts: [memory.part(), {id: 'source', pins, outputs: pins}],
        wires: pins.map(pin => ({from: 'source', fromTerminal: pin, to: 'rom', toTerminal: pin}))
    });
    const binding = net.bind('rom');
    const outputs = [];
    const scheduled = memory.scheduledBinding({
        ...binding,
        vectorDriver(pins) {
            const drive = binding.vectorDriver(pins);
            return (byte, highImpedance = 0, unknown = 0, changed = 0xff) => {
                outputs.push([byte, highImpedance, changed]);
                drive(byte, highImpedance, unknown, changed);
            };
        }
    }, false, exclusiveDataDrivers);
    const readData = binding.vectorReader(memory.part().outputs);
    const drive = values => {
        net.drive('source', values);
        settleBusMemories(net, [memory], 8, [scheduled]);
    };
    drive(Object.fromEntries(pins.map(pin => [
        pin, pin.startsWith('d') ? 'Z' : ['vcc', 'ceb', 'oeb', 'web'].includes(pin) ? 1 : 0
    ])));
    drive({ceb: 0, oeb: 0});
    assert.equal(readData(), 0);
    assert.deepEqual(outputs.at(-1), [0, 0, 0xff]);
    drive({a0: 1});
    assert.equal(readData(), 0xa6);
    assert.deepEqual(outputs.at(-1), [0xa6, 0, exclusiveDataDrivers ? 0xa6 : 0xff]);
    drive({ceb: 1});
    assert.deepEqual(outputs.at(-1), [0, 0xff, 0xff]);
    assert.throws(readData, {code: 'FLOATING'});

    drive({ceb: 0});
    assert.equal(readData(), 0xa6);
    assert.deepEqual(outputs.at(-1), [0xa6, 0, 0xff]);
});

for (const sharedControls of [false, true]) test(
    `masked memory settlement preserves a staged write when a later bank faults (shared controls=${sharedControls})`, () => {
    const banks = ['first', 'second'].map(id => new DigitalBusMemoryAdapter({
        enabled: true, id, kind: '62256', model: getDevice('62256'), writeJournal: true,
        contents: id === 'second' ? Uint8Array.of(0, 0x42) : undefined
    }));
    const pins = banks[0].part().pins;
    const source = [...pins, 'second_power', 'second_select'];
    const net = new CompiledDigitalCircuit({
        enabled: true, parts: [...banks.map(bank => bank.part()), {id: 'source', pins: source, outputs: source}],
        wires: banks.flatMap(({id}) => pins.map(pin => ({from: 'source', to: id,
            fromTerminal: !sharedControls && id === 'second' && pin === 'vcc' ? 'second_power' :
                id === 'second' && pin === 'csb' ? 'second_select' : pin, toTerminal: pin})))
    });
    const settle = createMaskedBusMemorySettlement(net, banks);
    net.drive('source', Object.fromEntries(source.map(pin =>
        [pin, Number(['vcc', 'second_power', 'second_select', 'csb', 'oeb', 'web', 'd0'].includes(pin))])));
    settle();
    net.drive('source', {csb: 0, web: 0});
    settle();
    assert.deepEqual(banks[0].inspect().pending, {a: 0, byte: 1});

    // Change only data while WE# stays low. The bank must still be
    // scheduled even though its select, address, and controls held.
    net.drive('source', {d0: 0, d1: 1});
    settle();
    assert.deepEqual(banks[0].inspect().pending, {a: 0, byte: 2});

    if (sharedControls) {
        net.drive('source', {web: 1, oeb: 0, second_select: 'Z'});
        assert.throws(settle, /FLOATING: second\.csb/);
    } else {
        net.drive('source', {web: 1, second_power: 'Z'});
        assert.throws(settle, /FLOATING: second\.vcc/);
    }
    assert.equal(banks[0].inspect().writes, 0);
    // Both commands are inactive, so an unresolved select is immaterial.
    net.drive('source', {second_power: 1, oeb: 1});
    settle();
    assert.equal(banks[0].inspect().bytes[0], 2);
    assert.equal(banks[0].inspect().writes, 1);
    assert.equal(banks[1].inspect().writes, 0);
    if (sharedControls) {
        // Changes while both commands are inactive still matter when the
        // next READ enables a bank on the shared control nets.
        const data = banks[1].part().outputs;
        net.drive('source', Object.fromEntries(data.map(pin => [pin, 'Z'])));
        net.drive('source', {csb: 1, second_select: 0, a0: 1});
        settle();
        net.drive('source', {oeb: 0});
        settle();
        assert.equal(net.bind('second').vectorReader(data)(), 0x42);
        net.drive('source', {second_select: 'Z'});
        assert.throws(settle, /FLOATING: second\.csb/);
    }
});

test('in-place bank commits match staged previews through random cycles, faults and shared wiring', () => {
    const outputs = Array.from({length: 8}, (_, i) => `d${i}`);
    const make = staged => {
        const banks = ['first', 'second', 'rom'].map((id, index) => new DigitalBusMemoryAdapter({
            enabled: true, id, kind: id === 'rom' ? '28c256' : '62256', writeJournal: true, readOnly: id === 'rom',
            model: getDevice(id === 'rom' ? '28c256' : '62256'), contents: Uint8Array.of(index, 0x40 + index, 0xa5, 0xff)
        }));
        let previews = 0;
        for (const bank of banks) {
            const preview = bank.preview;
            // An own preview, even an equivalent one, selects the staged path.
            if (staged) bank.preview = (...args) => {
                previews++;
                return preview.apply(bank, args);
            };
        }
        const pins = banks[0].part().pins.filter(pin => pin !== 'csb');
        const source = [...pins, 'sel_first', 'sel_second', 'sel_rom', 'second_a0'];
        const net = new CompiledDigitalCircuit({
            enabled: true, parts: [...banks.map(bank => bank.part()), {id: 'source', pins: source, outputs: source}],
            wires: banks.flatMap(bank => bank.part().pins.map(pin => ({from: 'source', to: bank.id, toTerminal: pin,
                fromTerminal: pin === bank.select ? `sel_${bank.id}` : bank.id === 'second' && pin === 'a0' ? 'second_a0' : pin})))
        });
        const settle = createMaskedBusMemorySettlement(net, banks);
        net.drive('source', Object.fromEntries(source.map(pin => [pin, Number(/^(vcc|oeb|web|sel_)/.test(pin))])));
        settle();
        return {banks, net, settle, previews: () => previews};
    };
    const direct = make(false), staged = make(true);
    let seed = 0x386;
    const random = limit => (seed = Math.imul(seed, 1103515245) + 12345 >>> 0, (seed >>> 16) % limit);
    const observe = ({banks, net, settle}, values) => {
        let fault = null;
        net.drive('source', values);
        try { settle(); } catch (error) { fault = [error.code, error.message]; }
        return {fault, nets: net.snapshot, banks: banks.map(bank => {
            const {bytes, ...state} = bank.inspect();
            return {...state, out: bank.state._out, address: bank.state.addr, armed: bank.state._armed, bytes: [...bytes.subarray(0, 8)]};
        })};
    };
    let faults = 0;
    for (let step = 0; step < 4000; step++) {
        const command = random(4), values = {oeb: Number(command !== 1), web: Number(command !== 2)};
        if (random(3) === 0) for (const id of ['first', 'second', 'rom']) values[`sel_${id}`] = random(12) ? Number(random(3) > 0) : 'Z';
        if (random(2)) Object.assign(values, {a0: random(2), a1: random(2), second_a0: random(2)});
        values.vcc = random(60) ? 1 : 'Z';
        const byte = random(256), release = command === 1 || random(20) === 0;
        for (const [bit, pin] of outputs.entries()) values[pin] = release ? 'Z' : (byte >>> bit) & 1;
        const result = observe(direct, values);
        assert.deepEqual(result, observe(staged, values), `step ${step}`);
        if (result.fault) faults++;
    }
    assert.ok(faults > 50 && faults < 2000);
    assert.ok(staged.previews() > 0);
    assert.ok(direct.banks.slice(0, 2).every(bank => bank.writes > 50));
    assert.equal(direct.banks[2].writes, 0);
});

test('replacing a packed preview together with its shareable marker disables in-place commits', () => {
    const registered = getDevice('62256');
    let previews = 0;
    const model = {...registered};
    model.previewDigital = model.shareableDigitalPreview = (...args) => {
        previews++;
        return registered.previewDigital(...args);
    };
    const bank = new DigitalBusMemoryAdapter({enabled: true, id: 'ram', kind: '62256', model, writeJournal: true});
    const pins = bank.part().pins;
    const net = new CompiledDigitalCircuit({
        enabled: true, parts: [bank.part(), {id: 'source', pins, outputs: pins}],
        wires: pins.map(pin => ({from: 'source', fromTerminal: pin, to: 'ram', toTerminal: pin}))
    });
    const settle = createMaskedBusMemorySettlement(net, [bank]);
    net.drive('source', Object.fromEntries(pins.map(pin => [pin, Number(['vcc', 'csb', 'oeb', 'web', 'd0'].includes(pin))])));
    settle();
    net.drive('source', {csb: 0, web: 0});
    settle();
    assert.ok(previews > 0);
});

test('grouped high masks track only published binary-high levels', () => {
    const circuit = new CompiledDigitalCircuit({
        enabled: true,
        parts: ['first', 'second'].map(id => ({id, pins: ['p'], outputs: ['p']})),
        wires: [wire('first', 'second')]
    });
    circuit.drive('first', {p: 1});
    circuit.settle();
    const watch = circuit.watchPinGroups([[['first', 'p']], [['second', 'p']]],
        {highPins: [['first', 'p'], ['second', 'p']]});
    assert.equal(watch.high(), 3);
    assert.equal(watch.changed(), 3);
    circuit.drive('second', {p: 0});
    circuit.resolve();
    assert.equal(watch.high(), 3);
    assert.equal(watch.changed(), 0);
    circuit.settle();
    assert.equal(watch.high(), 0);
    assert.equal(watch.changed(), 3);
    circuit.drive('second', {p: 'Z'});
    circuit.settle();
    assert.equal(watch.high(), 3);
});

test('masked memory settlement rechecks a control net fed by a read output', () => {
    const memory = new DigitalBusMemoryAdapter({
        enabled: true, id: 'rom', kind: '28c256', model: getDevice('28c256'),
        contents: Uint8Array.of(1), readOnly: true, writeJournal: true
    });
    const pins = memory.part().pins;
    const net = new CompiledDigitalCircuit({
        enabled: true, parts: [memory.part(), {id: 'source', pins, outputs: pins}],
        wires: [
            ...pins.map(pin => ({from: 'source', fromTerminal: pin, to: 'rom', toTerminal: pin})),
            {from: 'rom', fromTerminal: 'd0', to: 'rom', toTerminal: 'ceb'}
        ]
    });
    const settle = createMaskedBusMemorySettlement(net, [memory]);
    net.drive('source', Object.fromEntries(pins.map(pin =>
        [pin, pin.startsWith('d') ? 'Z' : Number(['ceb', 'web', 'vcc'].includes(pin))])));
    settle();
    net.drive('source', {ceb: 0});
    assert.throws(settle, /CONTENTION: rom\.ceb/);
});

test('a read-only bank settles contention without sampling the data bus as input', () => {
    const rom = new DigitalBusMemoryAdapter({
        enabled: true, id: 'rom', kind: '28c256', model: getDevice('28c256'),
        contents: Uint8Array.of(1, 0, 0), readOnly: true, writeJournal: true
    });
    const pins = rom.part().pins;
    const net = new CompiledDigitalCircuit({
        enabled: true, parts: [rom.part(), {id: 'source', pins, outputs: pins}],
        wires: pins.map(pin => ({from: 'source', fromTerminal: pin, to: 'rom', toTerminal: pin}))
    });
    const settle = createMaskedBusMemorySettlement(net, [rom], {exclusiveDataDrivers: true});
    let settles = 0;
    const settleNets = net.settle.bind(net);
    net.settle = () => {
        settles++;
        return settleNets();
    };
    let previews = 0;
    const preview = rom.preview.bind(rom);
    rom.preview = (...args) => {
        previews++;
        return preview(...args);
    };
    net.drive('source', Object.fromEntries(pins.map(pin =>
        [pin, pin.startsWith('d') ? 'Z' : Number(['ceb', 'web', 'vcc'].includes(pin))])));
    settle();
    net.drive('source', {ceb: 0});
    settle();
    assert.equal(net.require('rom', 'd0'), 1);

    const before = previews;
    net.drive('source', {d0: 0});
    settle();
    assert.equal(previews, before);
    assert.throws(() => net.require('rom', 'd0'), /CONTENTION: rom\.d0/);
    net.drive('source', {a0: 1});
    settle();
    assert.equal(net.require('rom', 'd0'), 0);

    const priorSettles = settles;
    net.drive('source', {a0: 0, a1: 1});
    settle();
    assert.equal(net.require('rom', 'd0'), 0);
    assert.equal(rom.state.addr, 2);
    assert.equal(settles - priorSettles, 1);
});

test('compiled words keep lane order, the high bit and the first unresolved pin', () => {
    const pins = Array.from({length: 32}, (_, i) => `d${i}`);
    const net = new CompiledDigitalCircuit({
        enabled: true, parts: [{id: 'source', pins, outputs: pins}]
    });
    const source = net.bind('source');
    const readWord = source.vectorReader(pins);
    const readTail = source.vectorReader(pins.slice(27));
    const tryWord = source.tryVectorReader(pins);
    source.vectorDriver(pins)(0x98001234);
    net.settle();
    assert.equal(readWord(), 0x98001234);
    assert.equal(readTail(), 0x13);
    source.drive({d3: 'Z', d31: 'X'});
    net.settle();
    assert.equal(tryWord(), null);
    assert.throws(readWord, /FLOATING: source\.d3/);
    assert.throws(readTail, /UNKNOWN: source\.d31/);
});

const externalWordWriters = [
    ['drive', net => net.drive('decode', {q: 0})],
    ['pinDriver', net => net.bind('decode').pinDriver('q')(0)],
    ['vectorDriver', net => net.bind('decode').vectorDriver(['q'])(0)]
];
for (const driveLayouts of [false, true]) {
    for (const [name, write] of externalWordWriters) {
        test(`compiled word output recovers after ${name} (layouts=${driveLayouts})`, () => {
            const net = new CompiledDigitalCircuit({
                enabled: true, compileEvaluators: true, driveLayouts,
                parts: [
                    {id: 'source', pins: ['p'], outputs: ['p']},
                    {id: 'decode', pins: ['p', 'q'], outputs: ['q'],
                        compiledInputPins: ['p'],
                        evaluate: () => ({q: 1}), compileEvaluateWord: () => () => 1}
                ],
                wires: [wire('source', 'decode')]
            });
            net.drive('source', {p: 0});
            net.settle();
            assert.equal(net.require('decode', 'q'), 1);

            write(net);
            assert.equal(net.drives.get('decode.q'), 0);
            net.settle();
            assert.equal(net.require('decode', 'q'), 1);
        });
    }
}

test('passive nets publish directly but remain staged during a mixed evaluator batch', () => {
    let net;
    const observed = [];
    net = new CompiledDigitalCircuit({
        enabled: true,
        parts: [
            {id: 'source', pins: ['p', 'q'], outputs: ['p', 'q']},
            {id: 'gate', pins: ['p', 'out'], outputs: ['out'], evaluate: read => {
                if (net) observed.push(net.read('source', 'q'));
                return {out: read('p')};
            }}
        ],
        wires: [wire('source', 'gate')]
    });
    net.drive('source', {p: 0, q: 0});
    net.settle();
    observed.length = 0;
    const watch = net.watchPinGroups([[['source', 'q']], [['gate', 'out']]]);
    assert.equal(watch(), 3);

    net.drive('source', {q: 1});
    assert.equal(net.read('source', 'q'), 0);
    assert.equal(net.settle(), 0);
    assert.deepEqual(observed, []);
    assert.equal(watch(), 1);
    assert.equal(net.require('source', 'q'), 1);

    net.drive('source', {p: 1, q: 0});
    net.resolve();
    assert.equal(watch(), 0);
    assert.equal(net.settle(), 1);
    assert.deepEqual(observed, [1, 1]);
    assert.equal(watch(), 3);
    assert.equal(net.require('source', 'q'), 0);
    assert.equal(net.require('gate', 'out'), 1);
});
