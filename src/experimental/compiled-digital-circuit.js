/** Default-off indexed ideal-net backend. Stateful device scheduling is unchanged.
 * The reference constructor validates/settles the actual netlist once; runtime
 * resolution below uses driver/net indices, not an alternative machine topology.
 */
import {DigitalCircuit,CircuitFault} from './digital-circuit.js';
const CONTENTION = 4;
const LEVEL_MASK = 3;
// A resolved net carries the logic level and the contention bit together.
const decode=[0,1,'X','Z',undefined,undefined,'X'];
const UNDRIVEN = 4;
const MAX_PACKED_COUNT = 0x3ff;
const HIGH_COUNT_MASK = MAX_PACKED_COUNT << 10;
const UNKNOWN_COUNT_MASK = MAX_PACKED_COUNT << 20;
const COUNT_WEIGHTS = Uint32Array.of(1, 1 << 10, 1 << 20, 0, 0);
const encode=v=>v===0?0:v===1?1:v==='X'?2:v==='Z'?3:-1;
const RESOLVE_PENDING = 1;
const PUBLISH_PENDING = 2;
const EVALUATOR_INPUT = 4;
const keyOf=(part,pin)=>`${part}.${String(pin).toLowerCase()}`;

// Read four resolved pins per iteration. A second bit set in any pin code
// signals X or Z, so the common binary path validates the whole word once.
function sampleVector(levels,nets) {
    let value=0,combined=0,i=0;
    for(;i+3<nets.length;i+=4) {
        const a=levels[nets[i]],b=levels[nets[i+1]],c=levels[nets[i+2]],d=levels[nets[i+3]];
        combined|=a|b|c|d;
        value|=(a|(b<<1)|(c<<2)|(d<<3))<<i;
    }
    for(;i<nets.length;i++) {
        const bit=levels[nets[i]];
        combined|=bit;
        value|=bit<<i;
    }
    return combined>1?null:value>>>0;
}

export class CompiledDigitalCircuit {
    #roots; #rootIndices; #bindings=new Map(); #bound=new Map();
    #driverNames; #driverNets; #netDriverOffsets; #netDriverIds;
    #drivers; #previousDrivers; #driverEpoch; #publishEpoch=1;
    #netCounts; #scanNet; #idleCodes;
    #netCodes; #publishedCodes;
    // Pending bits admit each net or evaluator once, so fixed queues cannot
    // overflow. Clearing an array would drop its storage on every settle.
    #dirty; #dirtyCount=0;
    #pendingEvaluators; #pendingEvaluatorCount=0;
    #snapshotDirty; #snapshotDirtyCount=0;
    #netPending; #dirtyEvaluatorInput=0;
    #evaluators; #netEvaluators; #scheduled; #watchers;
    #sharedWatchers=new Map(); #watchRevision=0;
    #wordEvaluators=new Map();
    #driveLayouts; #layouts=new Map();
    constructor(options = {}) {
        const compileEvaluators=options.compileEvaluators??false;
        if(typeof compileEvaluators!=='boolean')throw new TypeError('compileEvaluators');
        this.#driveLayouts=options.driveLayouts??false;
        if(typeof this.#driveLayouts!=='boolean')throw new TypeError('driveLayouts');
        const reference=new DigitalCircuit(options);
        this.parts=reference.parts;this.parent=reference.parent;this.outputs=reference.outputs;
        this.maxDeltas=reference.maxDeltas;
        this.#roots=[...reference.snapshot.keys()];
        this.#rootIndices=new Map(this.#roots.map((root,i)=>[root,i]));
        this.#driverNames=[...this.outputs];
        const driverIndices=new Map(this.#driverNames.map((name,i)=>[name,i]));
        this.#driverNets=new Uint32Array(this.#driverNames.length);
        const netDrivers=this.#roots.map(()=>[]);
        this.#drivers=new Uint8Array(this.#driverNames.length);this.#drivers.fill(UNDRIVEN);
        this.#netCounts=new Uint32Array(this.#roots.length);
        this.#netPending=new Uint8Array(this.#roots.length);
        this.#dirty=new Uint32Array(this.#roots.length);
        this.#snapshotDirty=new Uint32Array(this.#roots.length);
        this.#driverEpoch=new Uint32Array(this.#driverNames.length);
        this.#previousDrivers=new Uint8Array(this.#driverNames.length);
        for(let d=0;d<this.#driverNames.length;d++) {
            const name=this.#driverNames[d],n=this.#rootIndices.get(this.parent.get(name));
            this.#driverNets[d]=n;netDrivers[n].push(d);
            if(reference.drives.has(name)){
                const value=encode(reference.drives.get(name));
                this.#drivers[d]=value;
                this.#netCounts[n]+=COUNT_WEIGHTS[value];
            }
        }
        // Each net owns one contiguous range in canonical diagnostic order.
        this.#netDriverOffsets=new Uint32Array(netDrivers.length+1);
        this.#netDriverIds=new Uint32Array(this.#driverNames.length);
        for(let n=0;n<netDrivers.length;n++) {
            const drivers=netDrivers[n];
            // The packed counters are read only for nets where they cannot overflow.
            if(drivers.length>MAX_PACKED_COUNT) {
                this.#scanNet??=new Uint8Array(this.#roots.length);
                this.#scanNet[n]=1;
            }
            drivers.sort((a,b)=>this.#driverNames[a].localeCompare(this.#driverNames[b]));
            const offset=this.#netDriverOffsets[n];
            this.#netDriverIds.set(drivers,offset);
            this.#netDriverOffsets[n+1]=offset+drivers.length;
        }
        this.#idleCodes=new Uint8Array(this.#roots.length).fill(3);
        for(const {id,pullups=[]} of this.parts.values())
            for(const pin of pullups)this.#idleCodes[this.#rootIndices.get(this.parent.get(keyOf(id,pin)))]=1;
        this.#netCodes=new Uint8Array(this.#roots.length);
        for(let n=0;n<this.#roots.length;n++) {
            const state=reference.snapshot.get(this.#roots[n]);
            this.#netCodes[n]=encode(state.value)|(state.conflict?CONTENTION:0);
        }
        this.#publishedCodes=this.#netCodes.slice();
        for(const [id,part] of this.parts) {
            const bindings=new Map();
            for(const pin of part.pins) {
                const key=keyOf(id,pin);
                bindings.set(pin.toLowerCase(),{key,net:this.#rootIndices.get(this.parent.get(key)),driver:driverIndices.get(key)});
            }
            this.#bindings.set(id,bindings);
        }
        this.#evaluators=[...this.parts].filter(([,part])=>part.evaluate).map(([id,part],index)=>{
            const read=pin=>decode[this.#netCodes[this.#lookup(id,pin).net]];
            // A word evaluator drives binary levels in declared output order.
            const factory=compileEvaluators&&(part.compileEvaluateWord??part.compileEvaluate);
            const wordOutput=Boolean(compileEvaluators&&part.compileEvaluateWord);
            const outputDrivers=wordOutput?part.outputs.map(pin=>this.#lookup(id,pin).driver):null;
            if(outputDrivers&&(outputDrivers.length>32||new Set(outputDrivers).size!==outputDrivers.length))
                throw new RangeError('compiled output word requires up to 32 distinct pins');
            const evaluate=factory?factory.call(part,Object.freeze({
                pin:pin=>{const net=this.#lookup(id,pin).net;return ()=>decode[this.#netCodes[net]];},
                vector:pins=>{
                    if(!Array.isArray(pins)||pins.length>32)throw new RangeError('compiled vector width 0..32');
                    const nets=Uint32Array.from(pins,pin=>this.#lookup(id,pin).net);
                    return ()=>sampleVector(this.#netCodes,nets);
                }
            })):()=>part.evaluate(read);
            if(typeof evaluate!=='function')throw new TypeError('compiled evaluator must return a function');
            // Pure compiled evaluators may declare every pin they read.
            // A driven output can still schedule evaluation if it shares an input net.
            const inputPins = wordOutput ? part.compiledInputPins ?? part.pins : part.pins;
            const entry={id,part,index,roots:new Set(inputPins.map(pin=>this.#lookup(id,pin).net)),evaluate,
                outputDrivers,outputLimit:outputDrivers?2**outputDrivers.length:0,lastWord:null,boundWriter:false,
                scopedInputs:inputPins!==part.pins};
            if(outputDrivers)this.#wordEvaluators.set(id,entry);
            return entry;
        });
        this.#netEvaluators=this.#roots.map(()=>[]);
        this.#watchers=new Array(this.#roots.length);
        this.#scheduled=new Uint8Array(this.#evaluators.length);
        this.#pendingEvaluators=new Uint32Array(this.#evaluators.length);
        for(let i=0;i<this.#evaluators.length;i++)for(const net of this.#evaluators[i].roots) {
            this.#netEvaluators[net].push(i);
            this.#netPending[net]|=EVALUATOR_INPUT;
        }
        this.capabilities=Object.freeze({experimental:true,indexedConnectivity:true,eventScheduling:false,analog:false,compileEvaluators,driveLayouts:this.#driveLayouts});
    }

    root(key) {const root=this.parent.get(key);if(root===undefined)throw new Error(`unknown terminal ${key}`);return root;}
    #lookup(part,pin) {
        const bindings=this.#bindings.get(part);
        const info=bindings?.get(pin)??bindings?.get(String(pin).toLowerCase());
        if(!info)throw new Error(`unknown terminal ${keyOf(part,pin)}`);return info;
    }
    #apply(driver,value) {
        const previous=this.#drivers[driver];
        if(previous!==value) {
            // Remember the published value on the first write. A successful
            // settle commits all driver values by advancing the epoch.
            if(this.#driverEpoch[driver]!==this.#publishEpoch) {
                this.#driverEpoch[driver]=this.#publishEpoch;
                this.#previousDrivers[driver]=previous;
            }
            this.#drivers[driver]=value;
            const net=this.#driverNets[driver];
            this.#netCounts[net]+=COUNT_WEIGHTS[value]-COUNT_WEIGHTS[previous];
            const pending=this.#netPending[net];
            if(!(pending&RESOLVE_PENDING)) {
                this.#netPending[net]=pending|RESOLVE_PENDING;
                this.#dirty[this.#dirtyCount++]=net;
                this.#dirtyEvaluatorInput|=pending&EVALUATOR_INPUT;
            }
        }
    }
    #recheckScopedEvaluator(entry) {
        // Recompute after an external driver write or checkpoint replay.
        // Subsequent phases remain scheduled by the declared input nets.
        if(!entry.scopedInputs||this.#scheduled[entry.index])return;
        this.#scheduled[entry.index]=1;
        this.#pendingEvaluators[this.#pendingEvaluatorCount++]=entry.index;
    }
    #drive(part,bindings,values) {
        const wordEvaluator=this.#wordEvaluators.get(part);
        if(this.#driveLayouts) {
            this.#driveLayout(part,bindings,values);
            if(wordEvaluator) {
                this.#recheckScopedEvaluator(wordEvaluator);
                wordEvaluator.lastWord=null;
            }
            return;
        }
        const updates=[];
        for(const pin of Object.keys(values)) {
            const info=bindings?.get(pin.toLowerCase()),value=values[pin];
            if(info?.driver===undefined)throw new Error(`not an output ${keyOf(part,pin)}`);
            const code=encode(value);if(code<0)throw new Error(`invalid logic level ${value}`);
            updates.push(info.driver,code);
        }
        if(wordEvaluator) {
            this.#recheckScopedEvaluator(wordEvaluator);
            wordEvaluator.lastWord=null;
        }
        for(let i=0;i<updates.length;i+=2)this.#apply(updates[i],updates[i+1]);
    }
    #driveLayout(part,bindings,values) {
        const keys=Object.keys(values);if(!keys.length)return;
        let layouts=this.#layouts.get(part);
        let layout=layouts?.find(entry=>entry.keys.length===keys.length&&entry.keys.every((key,i)=>key===keys[i]));
        if(!layout) {
            const drivers=new Uint32Array(keys.length),codes=new Uint8Array(keys.length);
            // Keep the original per-key pin/value validation order on a miss.
            for(let i=0;i<keys.length;i++) {
                const info=bindings?.get(keys[i].toLowerCase()),value=values[keys[i]];
                if(info?.driver===undefined)throw new Error(`not an output ${keyOf(part,keys[i])}`);
                const code=encode(value);if(code<0)throw new Error(`invalid logic level ${value}`);
                drivers[i]=info.driver;codes[i]=code;
            }
            layout={keys,drivers,codes,active:0};
            layouts=this.#layouts.get(part); // A getter may have inserted a layout.
            if(!layouts){layouts=[];this.#layouts.set(part,layouts);}
            if(layouts.length===8)layouts.shift(); // Bound changing/custom output shapes.
            layouts.push(layout);
            for(let i=0;i<keys.length;i++)this.#apply(drivers[i],codes[i]);
            return;
        }
        // Accessors may reenter drive(). Never let a nested call overwrite the
        // outer batch's already-validated values before it can be committed.
        const codes=layout.active?new Uint8Array(keys.length):layout.codes;layout.active++;
        try {
            for(let i=0;i<keys.length;i++) {
                const value=values[keys[i]],code=encode(value);
                if(code<0)throw new Error(`invalid logic level ${value}`);
                codes[i]=code;
            }
            for(let i=0;i<keys.length;i++)this.#apply(layout.drivers[i],codes[i]);
        }finally{layout.active--;}
    }
    drive(part,values) {this.#drive(part,this.#bindings.get(part),values);}

    #resolveCode(n) {
        let low, high, unknown;
        if(this.#scanNet?.[n]) {
            // Very wide nets use a scan because a packed counter can overflow.
            let mask=0;
            const end=this.#netDriverOffsets[n+1];
            for(let i=this.#netDriverOffsets[n];i<end;i++)mask|=1<<this.#drivers[this.#netDriverIds[i]];
            low=mask&1;high=mask&2;unknown=mask&4;
        } else {
            // Count driven low, high and unknown levels separately.
            // High-impedance and undriven pins contribute zero.
            const counts=this.#netCounts[n];
            low=counts&MAX_PACKED_COUNT;high=counts&HIGH_COUNT_MASK;unknown=counts&UNKNOWN_COUNT_MASK;
        }
        if(low&&high)return 2|CONTENTION;
        return unknown?2:low?0:high?1:this.#idleCodes[n];
    }
    #resolveDirty() {
        const dirty=this.#dirty,count=this.#dirtyCount;
        for(let i=0;i<count;i++) {
            const n=dirty[i];
            const code=this.#resolveCode(n);
            const pending=this.#netPending[n];
            // Evaluators see the logic level. Watchers also see changes in
            // contention when the level itself remains X.
            if((pending&EVALUATOR_INPUT)&&((this.#netCodes[n]^code)&LEVEL_MASK)) {
                for(const evaluator of this.#netEvaluators[n]) {
                    if(this.#scheduled[evaluator])continue;
                    this.#scheduled[evaluator]=1;
                    this.#pendingEvaluators[this.#pendingEvaluatorCount++]=evaluator;
                }
            }
            this.#netCodes[n]=code;
            if(!(pending&PUBLISH_PENDING))this.#snapshotDirty[this.#snapshotDirtyCount++]=n;
            this.#netPending[n]=(pending&EVALUATOR_INPUT)|PUBLISH_PENDING;
        }
        this.#dirtyCount=0;
        this.#dirtyEvaluatorInput=0;
    }
    #state(n,published) {
        const code=published?this.#publishedCodes[n]:this.#netCodes[n];
        const drivers=[];
        const end=this.#netDriverOffsets[n+1];
        for(let i=this.#netDriverOffsets[n];i<end;i++) {
            const d=this.#netDriverIds[i];
            const value=published&&this.#driverEpoch[d]===this.#publishEpoch?
                this.#previousDrivers[d]:this.#drivers[d];
            if(value<3)drivers.push({pin:this.#driverNames[d],value:decode[value]});
        }
        return {value:decode[code],conflict:Boolean(code&CONTENTION),drivers};
    }
    // Diagnostics are materialized only when requested, never per settled clock.
    get snapshot(){return new Map(this.#roots.map((root,n)=>[root,this.#state(n,true)]));}
    get drives(){return new Map(this.#driverNames.flatMap((name,d)=>this.#drivers[d]!==UNDRIVEN?[[name,decode[this.#drivers[d]]]]:[]));}
    resolve(){this.#resolveDirty();return new Map(this.#roots.map((root,n)=>[root,this.#state(n,false)]));}
    #publishNet(n,code,revision) {
        if(this.#publishedCodes[n]===code)return;
        const watchers=this.#watchers[n];
        if(watchers)
            for(const watcher of watchers) {
                if(watcher.group) {
                    watcher.group.changed|=watcher.mask;
                    const highMask=watcher.highMask;
                    if(highMask) {
                        if(code===1)watcher.group.high|=highMask;
                        else watcher.group.high&=~highMask;
                    }
                } else watcher.revision=revision;
            }
        this.#publishedCodes[n]=code;
    }
    #commitDrivers() {
        if(this.#publishEpoch===0xffffffff) {
            this.#driverEpoch.fill(0);
            this.#publishEpoch=1;
        } else this.#publishEpoch++;
    }
    #publish() {
        const revision=++this.#watchRevision;
        const dirty=this.#snapshotDirty,count=this.#snapshotDirtyCount;
        for(let i=0;i<count;i++) {
            const n=dirty[i];
            this.#publishNet(n,this.#netCodes[n],revision);
            this.#netPending[n]&=~PUBLISH_PENDING;
        }
        this.#commitDrivers();
        this.#snapshotDirtyCount=0;
    }
    #settlePassive() {
        // With no evaluator to run, the current driver levels are already
        // final. Resolve and publish each changed wire in the same pass.
        const revision=++this.#watchRevision;
        const dirty=this.#dirty,count=this.#dirtyCount;
        for(let i=0;i<count;i++) {
            const n=dirty[i];
            const code=this.#resolveCode(n);
            this.#netCodes[n]=code;
            this.#netPending[n]=0;
            this.#publishNet(n,code,revision);
        }
        this.#dirtyCount=0;
        this.#commitDrivers();
    }
    settle() {
        if(this.resolve!==CompiledDigitalCircuit.prototype.resolve)throw new CircuitFault('UNSUPPORTED_COMPILED_OVERRIDE','select reference backend for custom resolution');
        if(!this.#dirtyCount&&!this.#pendingEvaluatorCount&&!this.#snapshotDirtyCount)return 0;
        for(let delta=0;delta<this.maxDeltas;delta++) {
            if(!this.#dirtyEvaluatorInput&&!this.#pendingEvaluatorCount&&!this.#snapshotDirtyCount) {
                this.#settlePassive();
                return delta;
            }
            this.#resolveDirty();
            // Some drives change only wires sampled by the board. Publish
            // those without allocating an evaluator batch.
            if(!this.#pendingEvaluatorCount) {
                this.#publish();
                return delta;
            }
            // A single word evaluator has distinct output drivers. It can
            // validate and apply directly without staging a second batch.
            if(this.#pendingEvaluatorCount===1) {
                const index=this.#pendingEvaluators[0];
                const entry=this.#evaluators[index];
                const {evaluate,outputDrivers,outputLimit}=entry;
                if(outputDrivers) {
                    this.#pendingEvaluatorCount=0;
                    this.#scheduled[index]=0;
                    const word=evaluate();
                    if(!Number.isInteger(word)||word<0||word>=outputLimit)
                        throw new RangeError('invalid compiled output word');
                    let changed=false;
                    if(entry.lastWord!==null&&!entry.boundWriter) {
                        // Each bit owns a distinct driver. Reapply just the
                        // bits that changed since the last evaluation.
                        for(let mask=word^entry.lastWord;mask;mask&=mask-1) {
                            const i=31-Math.clz32(mask&-mask);
                            this.#apply(outputDrivers[i],(word>>>i)&1);
                            changed=true;
                        }
                    } else {
                        for(let i=0;i<outputDrivers.length;i++) {
                            const driver=outputDrivers[i],value=(word>>>i)&1;
                            if(this.#drivers[driver]===value)continue;
                            this.#apply(driver,value);
                            changed=true;
                        }
                    }
                    entry.lastWord=word;
                    if(changed)continue;
                    this.#publish();
                    return delta;
                }
            }
            const staged=[],before=new Map();
            const scheduled=this.#pendingEvaluators.slice(0,this.#pendingEvaluatorCount);
            this.#pendingEvaluatorCount=0;
            // Resolving changed nets already deduplicates their evaluators.
            // Keep original part order so evaluation and fault order agree.
            if(scheduled.length>1)scheduled.sort();
            // Clear before invoking user evaluators, including throwing ones.
            for(const i of scheduled)this.#scheduled[i]=0;
            for(const i of scheduled) {
                const entry=this.#evaluators[i];
                const {id,part,outputDrivers,outputLimit}=entry,values=entry.evaluate();
                if(outputDrivers) {
                    entry.lastWord=null;
                    staged.push({outputDrivers,outputLimit,word:values});
                    continue;
                }
                const updates=[];
                for(const pin of Object.keys(values))if(!part.outputs.includes(pin))throw new Error(`undeclared output ${id}.${pin}`);
                for(const pin of part.outputs) {
                    const d=this.#lookup(id,pin).driver;
                    if(!before.has(d))before.set(d,this.#drivers[d]);
                    updates.push(d,values[pin]??'Z');
                }
                staged.push(updates);
            }
            // Match reference atomicity: validate each part's complete batch
            // before applying it; all evaluators read the same pre-drive state.
            for(const updates of staged) {
                if(!Array.isArray(updates)) {
                    const {outputDrivers,outputLimit,word}=updates;
                    if(!Number.isInteger(word)||word<0||word>=outputLimit)
                        throw new RangeError('invalid compiled output word');
                    for(let i=0;i<outputDrivers.length;i++) {
                        const driver=outputDrivers[i],value=(word>>>i)&1;
                        const previous=this.#drivers[driver];
                        if(previous===value)continue;
                        before.set(driver,previous);
                        this.#apply(driver,value);
                    }
                    continue;
                }
                for(let i=1;i<updates.length;i+=2){const code=encode(updates[i]);if(code<0)throw new Error(`invalid logic level ${updates[i]}`);updates[i]=code;}
                for(let i=0;i<updates.length;i+=2)this.#apply(updates[i],updates[i+1]);
            }
            let stable=true;for(const [d,value] of before)if(this.#drivers[d]!==value){stable=false;break;}
            if(stable) {
                this.#publish();
                return delta;
            }
        }
        throw new CircuitFault('NON_CONVERGENT',`digital network did not settle in ${this.maxDeltas} deltas`);
    }
    inspect(part,pin){return this.#state(this.#lookup(part,pin).net,true);}
    read(part,pin){return decode[this.#publishedCodes[this.#lookup(part,pin).net]];}
    #require(info) {
        const value=this.#publishedCodes[info.net];if(value<2)return value;
        const state=this.#state(info.net,true);
        throw new CircuitFault(state.conflict?'CONTENTION':value===3?'FLOATING':'UNKNOWN',
            `${info.key} (${state.drivers.map(d=>`${d.pin}=${d.value}`).join(', ')||'no driver'})`);
    }
    require(part,pin){return this.#require(this.#lookup(part,pin));}
    #watchNets(nets) {
        const key=[...nets].sort((a,b)=>a-b).join(',');
        let watcher=this.#sharedWatchers.get(key);
        if(!watcher) {
            watcher={revision:0};
            this.#sharedWatchers.set(key,watcher);
            for(const net of nets) {
                const watchers=this.#watchers[net]??=[];
                if(Array.isArray(watchers))watchers.push(watcher);
                else watchers.add(watcher);
            }
        }
        // Identical subscriptions share notifications but consume them
        // independently. Each caller also sees its initial change.
        let seen=-1;
        return ()=>{
            const changed=seen!==watcher.revision;
            seen=watcher.revision;
            return changed;
        };
    }
    tryVectorReader(terminals) {
        if(!Array.isArray(terminals)||terminals.length>32)throw new RangeError('compiled vector width 0..32');
        const nets=Uint32Array.from(terminals,([part,pin])=>this.#lookup(part,pin).net);
        const levels=this.#publishedCodes;
        return ()=>sampleVector(levels,nets);
    }
    watchPins(terminals) {
        const nets=new Set();
        for(const [part,pin] of terminals)nets.add(this.#lookup(part,pin).net);
        return this.#watchNets(nets);
    }
    // When requested, track one physical select per group alongside the
    // change mask. Only a published binary high counts as deselected.
    watchPinGroups(groups, {highPins = null} = {}) {
        if(!Array.isArray(groups)||groups.length>32)throw new RangeError('compiled watch groups 0..32');
        const masks=new Map();
        for(const [index,terminals] of groups.entries()) {
            for(const [part,pin] of terminals) {
                const {net}=this.#lookup(part,pin);
                masks.set(net,(masks.get(net)??0)|(1<<index));
            }
        }
        const group={changed:(2**groups.length-1)|0,high:0};
        const highMasks=highPins?new Map():null;
        if(highPins) {
            if(!Array.isArray(highPins)||highPins.length!==groups.length)throw new RangeError('compiled high pins must match groups');
            for(const [index,terminal] of highPins.entries()) {
                if(!terminal)continue;
                const net=this.#lookup(...terminal).net;
                const bit=1<<index;
                highMasks.set(net,(highMasks.get(net)??0)|bit);
                if(this.#publishedCodes[net]===1)group.high|=bit;
                masks.set(net,(masks.get(net)??0)|bit);
            }
        }
        for(const [net,mask] of masks) {
            const watchers=this.#watchers[net]??=[];
            const watcher={group,mask,highMask:highMasks?.get(net)??0};
            if(Array.isArray(watchers))watchers.push(watcher);
            else watchers.add(watcher);
        }
        const changed=()=>{
            const mask=group.changed;
            group.changed=0;
            return mask;
        };
        return highPins?{changed,high:()=>group.high}:changed;
    }
    bind(part) {
        if(this.#bound.has(part))return this.#bound.get(part);
        const bindings=this.#bindings.get(part);if(!bindings)throw new Error(`unknown part ${part}`);
        const lookup=pin=>{
            const info=bindings.get(pin)??bindings.get(String(pin).toLowerCase());
            if(!info)throw new Error(`unknown terminal ${keyOf(part,pin)}`);
            return info;
        };
        const vectorReader=(pins, allowUnresolved)=>{
            if(!Array.isArray(pins)||pins.length>32)throw new RangeError('compiled vector width 0..32');
            const infos=pins.map(lookup);
            const nets=Uint32Array.from(infos,info=>info.net);
            const levels=this.#publishedCodes;
            return ()=>{
                const word=sampleVector(levels,nets);
                if(word===null&&!allowUnresolved) {
                    for(let i=0;i<nets.length;i++)if(levels[nets[i]]>1)this.#require(infos[i]);
                }
                return word;
            };
        };
        const wordEvaluator=this.#wordEvaluators.get(part);
        const bound=Object.freeze({read:pin=>decode[this.#publishedCodes[lookup(pin).net]],
            require:pin=>this.#require(lookup(pin)),drive:values=>this.#drive(part,bindings,values),
            levelReader:pin=>{
                const net=lookup(pin).net;
                return ()=>decode[this.#publishedCodes[net]];
            },
            pinDriver:pin=>{
                const info=lookup(pin);
                if(info.driver===undefined)throw new Error(`not an output ${info.key}`);
                const driver=info.driver;
                if(wordEvaluator)wordEvaluator.boundWriter=true;
                const write=value=>{
                    const code=encode(value);
                    if(code<0)throw new Error(`invalid logic level ${value}`);
                    this.#apply(driver,code);
                };
                if(!wordEvaluator?.scopedInputs)return write;
                return value=>{
                    write(value);
                    this.#recheckScopedEvaluator(wordEvaluator);
                };
            },
            pinReader:pin=>{
                const info=lookup(pin);
                return ()=>this.#require(info);
            },
            vectorDriver:pins=>{
                if(!Array.isArray(pins)||pins.length>32)throw new RangeError('compiled vector width 0..32');
                const drivers=Uint32Array.from(pins,pin=>{
                    const info=lookup(pin);if(info.driver===undefined)throw new Error(`not an output ${info.key}`);return info.driver;
                });
                const max=2**pins.length-1;
                if(wordEvaluator)wordEvaluator.boundWriter=true;
                const write=(value,zMask=0,xMask=0,changedMask=max)=>{
                    if(!Number.isInteger(value)||value<0||value>max||
                        !Number.isInteger(zMask)||zMask<0||zMask>max||
                        !Number.isInteger(xMask)||xMask<0||xMask>max||
                        !Number.isInteger(changedMask)||changedMask<0||changedMask>max)
                        throw new RangeError('compiled vector value/mask');
                    if(zMask&xMask)throw new RangeError('overlapping X/Z masks');
                    if(changedMask===max) {
                        for(let i=0;i<drivers.length;i++)
                            this.#apply(drivers[i],zMask&(1<<i)?3:xMask&(1<<i)?2:(value>>>i)&1);
                        return;
                    }
                    // A caller which owns this group's drivers can update a
                    // subset without scanning the held lanes.
                    for(let mask=changedMask;mask;mask&=mask-1) {
                        const i=31-Math.clz32(mask&-mask);
                        this.#apply(drivers[i],zMask&(1<<i)?3:xMask&(1<<i)?2:(value>>>i)&1);
                    }
                };
                if(!wordEvaluator?.scopedInputs)return write;
                return (...args)=>{
                    write(...args);
                    this.#recheckScopedEvaluator(wordEvaluator);
                };
            },
            vectorReader:pins=>vectorReader(pins,false),
            tryVectorReader:pins=>vectorReader(pins,true),
            watch:pins=>this.#watchNets(new Set(pins.map(pin=>lookup(pin).net))),
            tracker:()=>{
                const watcher={revision:0};let dependencies=new Set(),reading=null,seen=-1;
                const read=pin=>{
                    if(!reading)throw new Error('dependency read outside evaluation');
                    const info=lookup(pin);reading.add(info.net);return this.#require(info);
                };
                return Object.freeze({changed:()=>seen!==watcher.revision,invalidate:()=>{seen=-1;},
                    invoke:evaluate=>{
                        if(reading)throw new Error('reentrant dependency evaluation');
                        seen=-1;reading=new Set();
                        try {
                            const result=evaluate(read);
                            for(const net of dependencies)if(!reading.has(net))this.#watchers[net].delete(watcher);
                            for(const net of reading)if(!dependencies.has(net)) {
                                // Static subscriptions never detach. Promote
                                // the list when a tracker needs removals.
                                let watchers=this.#watchers[net];
                                if(!(watchers instanceof Set))watchers=this.#watchers[net]=new Set(watchers);
                                watchers.add(watcher);
                            }
                            dependencies=reading;seen=watcher.revision;return result;
                        } finally {reading=null;}
                    }
                });
            }});
        this.#bound.set(part,bound);return bound;
    }
}
