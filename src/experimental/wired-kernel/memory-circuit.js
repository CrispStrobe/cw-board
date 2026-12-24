/** Explicit owned bank descriptors plus actual-net wiring, not a board backend. */
import {CircuitFault,DigitalCircuit} from '../digital-circuit.js';
import {CompiledDigitalCircuit} from '../compiled-digital-circuit.js';
import {captureKernelEvaluatorImage,EVALUATOR_STRIDE} from './evaluator-image.js';
import {validateWiredNetImage} from './net-resolver.js';
import {MEMORY_BANK_PINS} from './memory-banks.js';
import {preparePhaseCircuit} from './phase-circuit-image.js';
import {prepareBusCircuit} from './bus-circuit-image.js';
const SIZE=32768,WORDS=9;
const WORK_COUNTERS=['driverComparisons','valueChangingDriverWrites','dirtyNetResolutions','netDriverVisits','evaluatorRows','dependencyProbes',
    'stagedDriverCopies','committedEvaluatorOutputs','publishNetCopies','deltas','reverseIndexVisits','operationBitsetWordVisits'];
const PRODUCER_NAMES=['other','busExternal','busOutput','phaseController','phaseLatch','memoryBank','phaseSchedule','evaluator','fullScan'];
const MEMORY_PASS_COUNTERS=['settleCalls','passes','previewCalls','previewBanks','presentBanks','changedBanks',
    'postMemorySettles','postMemorySettlesWithoutDriverChange'];
const MEMORY_PREVIEW_COUNTERS=['ownedPreviewCalls','checkedValidationBanks','checkedValidationPinRecords'];
const NATIVE_STAGE_COUNTERS=['memoryMappingCalls','memoryMappingVisits','memoryGatherCalls','memoryGatherPinRecords',
    'memoryPreviewCalls','memoryPreviewBanks','memoryPreviewStateWordCopies','memoryCommitBanks','memoryCommitStateWordCopies',
    'memoryWriterPublications','memoryPostSettles','phaseValidationCalls','phaseValidationVisits','busValidationCalls','busValidationVisits'];
const MEMORY_ADMISSION_COUNTERS=['attempts','admissions','failures','inputMapVisits','outputMapVisits','outputAliasComparisons','protectionVisits','runtimeMapVisits'];
export function assertIncrementalKernelABI(exports,enabled) {
    if(enabled&&(exports.incremental_kernel_version?.()!==4||typeof exports.write_owned_driver!=='function'))
        throw new TypeError('rebuild native incremental kernel: ABI version/writer mismatch');
}
export function assertProducerCounterABI(exports) {
    if(exports.producer_work_counters_version?.()!==1||exports.memory_pass_counters_version?.()!==1||
        typeof exports.producer_work_counters_ptr!=='function'||typeof exports.memory_pass_counters_ptr!=='function'||
        typeof exports.reset_producer_work_counters!=='function'||typeof exports.reset_memory_pass_counters!=='function'||
        typeof exports.write_owned_driver_tagged!=='function'||exports.memory_preview_counters_version?.()!==1||
        typeof exports.memory_preview_counters_ptr!=='function'||typeof exports.reset_memory_preview_counters!=='function')
        throw new TypeError('rebuild native producer counters: ABI version/exports mismatch');
}
export function assertOwnedMemoryPreviewABI(exports) {
    if(exports.memory_circuit_version?.()!==4)
        throw new TypeError('rebuild native owned memory preview: ABI version mismatch');
}
export function assertOwnedMemoryAdmissionABI(exports) {
    if(exports.memory_admission_version?.()!==1||exports.memory_admission_counters_version?.()!==1||
        typeof exports.admit_owned_memory_context!=='function'||typeof exports.memory_admission_counters_ptr!=='function'||
        typeof exports.reset_memory_admission_counters!=='function')
        throw new TypeError('rebuild native memory-map admission: ABI version mismatch');
}
/** Diagnostic totals for accepted submits and returned/native-progress runs.
 * Rejections before those main Wasm boundaries are deliberately excluded. */
export function createAcceptedBusStageAttribution(rawBusMethods) {
    if(typeof rawBusMethods?.submit!=='function'||typeof rawBusMethods?.runUntilCompletion!=='function')throw new TypeError('raw bus methods');
    const values={wasmBusInspectEntries:0,wasmBusSubmitEntries:0,wasmBusRunEntries:0,
        completionObjects:0,materializedCompletionRecordBytes:0};
    return {...rawBusMethods,
        submit(...args){const result=rawBusMethods.submit(...args);
            values.wasmBusInspectEntries=(values.wasmBusInspectEntries+4)>>>0;
            values.wasmBusSubmitEntries=(values.wasmBusSubmitEntries+1)>>>0;return result;},
        runUntilCompletion(...args){try{const result=rawBusMethods.runUntilCompletion(...args),count=result.completions.length;
                values.wasmBusInspectEntries=(values.wasmBusInspectEntries+1)>>>0;
                values.wasmBusRunEntries=(values.wasmBusRunEntries+1)>>>0;
                values.completionObjects=(values.completionObjects+count)>>>0;
                values.materializedCompletionRecordBytes=(values.materializedCompletionRecordBytes+count*36)>>>0;return result;}
            catch(error){const count=error.progress?.completions?.length??0;if(error.progress){
                    values.wasmBusInspectEntries=(values.wasmBusInspectEntries+2)>>>0;
                    values.wasmBusRunEntries=(values.wasmBusRunEntries+1)>>>0;
                    values.completionObjects=(values.completionObjects+count)>>>0;
                    values.materializedCompletionRecordBytes=(values.materializedCompletionRecordBytes+count*36)>>>0;}
                throw error;}},
        inspectJSStageAttribution:()=>({...values}),
        resetJSStageAttribution:()=>{for(const name of Object.keys(values))values[name]=0;}};
}
export async function createNativeMemoryCircuit({enabled=false,circuit,banks,wasmBytes,phase=null,bus=null,admittedGraph=false,incrementalGraph=false,
    stageAttribution=false,dxRegion=null}={}) {
    captureKernelEvaluatorImage({enabled,circuit});
    if(typeof admittedGraph!=='boolean')throw new TypeError('admittedGraph');
    if(typeof incrementalGraph!=='boolean'||incrementalGraph&&!admittedGraph)throw new TypeError('incrementalGraph requires admittedGraph:true');
    if(typeof stageAttribution!=='boolean')throw new TypeError('stageAttribution');
    if(stageAttribution&&bus===null)throw new TypeError('stage attribution requires owned bus');
    const prototype=circuit instanceof CompiledDigitalCircuit?CompiledDigitalCircuit.prototype:DigitalCircuit.prototype;
    if(circuit.resolve!==prototype.resolve||circuit.settle!==prototype.settle)throw new CircuitFault('UNSUPPORTED_KERNEL_OVERRIDE','custom resolution/settling');
    if(!Array.isArray(banks)||banks.length<1||banks.length>32)throw new RangeError('native banks 1..32');
    // Descriptors explicitly choose the owned native model. No JS model/state
    // import is accepted, and a part name alone never selects its semantics.
    const descriptors=banks.map(({id,kind,contents=new Uint8Array(),readOnly=false,model,state})=>{
        if(model!==undefined||state!==undefined)throw new TypeError('live/custom memory model import unsupported');
        if(!['62256','28c256'].includes(kind))throw new TypeError('owned 62256/28c256 descriptor required');
        if(typeof id!=='string'||!id||typeof readOnly!=='boolean')throw new TypeError('bank id/readOnly');
        if(!(contents instanceof Uint8Array)||contents.length>SIZE)throw new RangeError('bank contents');
        const part=circuit.parts.get(id),pins=MEMORY_BANK_PINS.map(p=>p==='select'?(kind==='62256'?'csb':'ceb'):p);
        if(!part||part.evaluate||part.pins.length!==pins.length||!pins.every(p=>part.pins.includes(p))||part.outputs.length!==8||
            !Array.from({length:8},(_,i)=>`d${i}`).every(p=>part.outputs.includes(p)))throw new TypeError('exact memory pin/output contract required');
        return {id,kind,readOnly,contents:contents.slice(),pins};
    });
    if(new Set(descriptors.map(b=>b.id)).size!==banks.length)throw new TypeError('duplicate bank id');
    if(!(wasmBytes instanceof Uint8Array))throw new TypeError('owned Wasm bytes required');
    circuit.settle();
    const image=captureKernelEvaluatorImage({enabled,circuit}),{nets,drivers}=validateWiredNetImage(image);
    const phaseBinding=phase===null?null:preparePhaseCircuit({circuit,image,phase});
    const busBinding=bus===null?null:prepareBusCircuit({circuit,image,bus,phase,banks:descriptors});
    if(!Number.isInteger(image.maxDeltas)||image.maxDeltas<1||image.maxDeltas>1024)throw new RangeError('native maxDeltas 1..1024');
    const terminals=new Map(image.terminals.map(t=>[t.name,t]));
    let dxMapping=null, dxNames=null;
    const dxHasUART=dxRegion?.uart!==undefined, dxHasPIT=dxRegion?.pit!==undefined;
    if(dxRegion!==null) {
        const checkIO=io=>io.drivers?.length===32&&io.inputs?.length===68;
        if(!incrementalGraph||bus!==null||phase!==null||
            dxRegion.drivers?.length!==75||dxRegion.inputs?.length!==38||
            (dxHasUART&&!checkIO(dxRegion.uart))||(dxHasPIT&&
                (!checkIO(dxRegion.pit)||dxRegion.pit.clockDrivers?.length!==2||dxRegion.pit.clockInputs?.length!==4)))
            throw new TypeError('386DX memory region requires an incremental graph and exact pin mapping');
        const groups=[['driver',dxRegion.drivers],['net',dxRegion.inputs]];
        if(dxHasUART)groups.push(['driver',dxRegion.uart.drivers],['net',dxRegion.uart.inputs]);
        else if(dxHasPIT)groups.push([null,new Array(100).fill(null)]);
        if(dxHasPIT)groups.push(['driver',dxRegion.pit.drivers],['net',dxRegion.pit.inputs],
            ['driver',dxRegion.pit.clockDrivers],['net',dxRegion.pit.clockInputs]);
        dxNames=groups.flatMap(([,names])=>names);
        const outputIds=[];
        dxMapping=Uint32Array.from(groups.flatMap(([direction,names])=>names.map(name=>{
            if(direction===null)return 0;
            const value=terminals.get(name)?.[direction];
            if(!Number.isInteger(value))throw new TypeError(`386DX memory region ${direction}: ${name}`);
            if(direction==='driver')outputIds.push(value);
            return value;
        })));
        if(new Set(outputIds).size!==outputIds.length)
            throw new TypeError('386DX memory region duplicate driver');
    }
    const inputNets=Uint32Array.from(descriptors.flatMap(b=>b.pins.map(pin=>terminals.get(`${b.id}.${pin}`).net)));
    const outputIds=Uint32Array.from(descriptors.flatMap(b=>Array.from({length:8},(_,i)=>terminals.get(`${b.id}.d${i}`).driver)));
    const {instance}=await WebAssembly.instantiate(wasmBytes,{}),e=instance.exports;
    if(e.memory_kernel_version?.()!==1||e.owned_kernel_version?.()!==1)throw new TypeError('rebuild native memory circuit: ABI version mismatch');
    assertOwnedMemoryPreviewABI(e);
    assertOwnedMemoryAdmissionABI(e);
    assertIncrementalKernelABI(e,incrementalGraph);
    if(e.incremental_work_counters_version?.()!==3)throw new TypeError('rebuild native work counters: ABI version mismatch');
    assertProducerCounterABI(e);
    if(stageAttribution&&(e.stage_attribution_version?.()!==1||typeof e.stage_attribution_counters_ptr!=='function'||
        typeof e.reset_stage_attribution_counters!=='function'))throw new TypeError('rebuild native stage attribution: ABI mismatch');
    const start=e.arena_ptr(),capacity=e.arena_capacity(),p={},count=descriptors.length;let end=start;
    const reserve=(name,size)=>{end=Math.ceil(end/4)*4;p[name]=end;end+=size;};
    for(const [name,array] of [['offsets',image.netOffsets],['ids',image.netDriverIds],['ops',image.operations],
        ['dependencyOffsets',image.dependencyOffsets],['dependencies',image.dependencies],['reverseDependencyOffsets',image.reverseDependencyOffsets],
        ['reverseOperations',image.reverseOperations],['inputNets',inputNets],['outputIds',outputIds]])reserve(name,array.byteLength);
    for(const name of ['drivers','staged'])reserve(name,drivers);
    for(const name of ['live','liveConflicts','published','publishedConflicts','previous','changed'])reserve(name,nets);
    reserve('affectedOperations',Math.ceil(image.evaluatorNames.length/32)*4);
    reserve('memory',count*SIZE);reserve('states',count*WORDS*4);reserve('memoryStaged',count*WORDS*4);reserve('protected',count);
    reserve('inputs',count*28);reserve('conflicts',count*28);reserve('drives',count*8);reserve('present',count);reserve('memoryChanged',count);
    reserve('memoryFault',12);reserve('fault',16);reserve('context',35*4);
    phaseBinding?.reserve(reserve);
    busBinding?.reserve(reserve);
    if(dxMapping)reserve('dxMapping',dxMapping.byteLength);
    if(!Number.isSafeInteger(end)||start<0||end-start>capacity||end>e.memory.buffer.byteLength)throw new RangeError('native memory circuit arena capacity');
    const view=new DataView(e.memory.buffer),bytes=(name,length)=>new Uint8Array(e.memory.buffer,p[name],length);
    const put=(name,array)=>array.forEach((v,i)=>view.setUint32(p[name]+4*i,v,true));
    for(const [name,array] of [['offsets',image.netOffsets],['ids',image.netDriverIds],['ops',image.operations],
        ['dependencyOffsets',image.dependencyOffsets],['dependencies',image.dependencies],['reverseDependencyOffsets',image.reverseDependencyOffsets],
        ['reverseOperations',image.reverseOperations],['inputNets',inputNets],['outputIds',outputIds]])put(name,array);
    bytes('drivers',drivers).set(image.driverLevels);bytes('previous',nets).set(image.resolvedLevels);
    bytes('published',nets).set(image.resolvedLevels);bytes('publishedConflicts',nets).set(image.resolvedConflicts);
    descriptors.forEach((b,i)=>{
        const storage=new Uint8Array(e.memory.buffer,p.memory+i*SIZE,SIZE);storage.fill(b.kind==='28c256'?255:0);storage.set(b.contents);
        view.setUint32(p.states+(i*WORDS+2)*4,0xffffffff,true);bytes('protected',count)[i]=Number(b.kind==='28c256'&&b.readOnly);
    });
    put('context',[nets,drivers,p.offsets,p.ids,p.drivers,p.live,p.liveConflicts,image.operations.length/EVALUATOR_STRIDE,p.ops,p.staged,
        p.published,p.publishedConflicts,image.maxDeltas,p.dependencyOffsets,p.dependencies,image.dependencies.length,p.previous,p.changed,
        count,p.memory,p.states,p.memoryStaged,p.protected,p.inputs,p.conflicts,p.drives,p.present,p.memoryChanged,p.memoryFault,p.inputNets,p.outputIds,
        incrementalGraph?4:Number(admittedGraph),p.reverseDependencyOffsets,p.reverseOperations,p.affectedOperations]);
    if(admittedGraph&&(e.admit_owned_memory_context(p.context,p.fault)>>>0)!==0)
        throw new CircuitFault('INVALID_KERNEL_ADMISSION','private graph and memory-map admission failed');
    const inspect=()=>({levels:bytes('published',nets).slice(),conflicts:bytes('publishedConflicts',nets).slice(),driverLevels:bytes('drivers',drivers).slice()});
    const inspectWorkCounters=()=>{
        const values=new Uint32Array(e.memory.buffer,e.incremental_work_counters_ptr(),WORK_COUNTERS.length);
        return Object.freeze(Object.fromEntries(WORK_COUNTERS.map((name,i)=>[name,values[i]])));
    };
    const resetWorkCounters=()=>e.reset_incremental_work_counters();
    const inspectProducerCounters=()=>{
        const values=new Uint32Array(e.memory.buffer,e.producer_work_counters_ptr(),PRODUCER_NAMES.length*2);
        const producers=Object.fromEntries(PRODUCER_NAMES.map((name,i)=>[name,
            Object.freeze({attempts:values[i],changes:values[PRODUCER_NAMES.length+i]})]));
        const memoryValues=new Uint32Array(e.memory.buffer,e.memory_pass_counters_ptr(),MEMORY_PASS_COUNTERS.length);
        const previewValues=new Uint32Array(e.memory.buffer,e.memory_preview_counters_ptr(),MEMORY_PREVIEW_COUNTERS.length);
        return Object.freeze({producers:Object.freeze(producers),memory:Object.freeze(Object.fromEntries([
            ...MEMORY_PASS_COUNTERS.map((name,i)=>[name,memoryValues[i]]),
            ...MEMORY_PREVIEW_COUNTERS.map((name,i)=>[name,previewValues[i]])]))});
    };
    const resetProducerCounters=()=>{e.reset_producer_work_counters();e.reset_memory_pass_counters();e.reset_memory_preview_counters();};
    const inspectMemoryAdmission=()=>{
        const values=new Uint32Array(e.memory.buffer,e.memory_admission_counters_ptr(),MEMORY_ADMISSION_COUNTERS.length);
        return Object.freeze(Object.fromEntries(MEMORY_ADMISSION_COUNTERS.map((name,i)=>[name,values[i]])));
    };
    const inspectMemory=bank=>{
        if(!Number.isInteger(bank)||bank<0||bank>=count)throw new RangeError('bank index');
        const word=w=>view.getUint32(p.states+(bank*WORDS+w)*4,true),out=word(2);
        return {bytes:new Uint8Array(e.memory.buffer,p.memory+bank*SIZE,SIZE).slice(),cycle:['','idle','read','write'][word(0)],
            addr:word(1),out:out===0xffffffff?-1:out,armed:!!word(3),pending:word(4)?{a:word(5),byte:word(6)}:null,
            writes:word(8)*4294967296+word(7)};
    };
    const setDriverLevels=levels=>{
        if(levels!==undefined){
            if(!(levels instanceof Uint8Array)||levels.length!==drivers)throw new TypeError('driver dimensions');
            for(const code of levels)if(code>3)throw new CircuitFault('INVALID_DRIVER_LEVEL','four-state driver code required');
            const current=bytes('drivers',drivers);
            if(incrementalGraph){
                for(let i=0;i<drivers;i++)if(current[i]!==levels[i]){
                    if(e.write_owned_driver(p.context,i,levels[i]))throw new CircuitFault('INVALID_DRIVER_LEVEL','four-state driver code required');
                }
            }else current.set(levels);
        }
    };
    const memoryFault=result=>{
        if(result){
            const code=view.getUint32(p.fault+4,true),bank=view.getUint32(p.fault+8,true),pin=view.getUint32(p.fault+12,true);
            const name=result===1?({1:'INVALID_NET_IMAGE',2:'INVALID_DRIVER_LEVEL',3:'NON_CONVERGENT',4:'INVALID_KERNEL_OPERATION',5:'INVALID_DELTA_LIMIT',6:'INVALID_KERNEL_ADMISSION'}[code]):
                result===2?({1:'FLOATING',2:'UNKNOWN',3:'CONTENTION',4:'MEMORY_POWER',5:'INVALID_DRIVER_LEVEL',6:'INVALID_MEMORY_STATE',7:'MEMORY_COUNTER_OVERFLOW'}[code]):
                result===3?'MEMORY_NON_CONVERGENT':'INVALID_MEMORY_MAPPING';
            const fault=new CircuitFault(name??'NATIVE_MEMORY_CIRCUIT_ERROR','owned native memory settling failed');
            if(result===2){fault.bank=descriptors[bank]?.id;fault.pin=descriptors[bank]?.pins[pin]??null;}throw fault;
        }
    };
    const settleMemories=(levels,maxPasses=8)=>{
        if(!Number.isInteger(maxPasses)||maxPasses<1||maxPasses>1024)throw new RangeError('maxPasses 1..1024');
        setDriverLevels(levels);memoryFault(e.settle_memory_circuit(p.context,maxPasses,p.fault));return inspect();
    };
    let dxMethods;
    if(dxMapping) {
        if(e.dx_region_version?.()!==3)throw new TypeError('386DX memory region ABI mismatch');
        put('dxMapping',dxMapping);
        if(e.dx_region_initialize(p.context,p.dxMapping,Number(dxHasUART)|(Number(dxHasPIT)<<1)))throw new TypeError('invalid native 386DX memory mapping');
        const result=new Uint32Array(e.memory.buffer,e.dx_region_result_ptr(),7);
        const receipt=new Uint32Array(e.memory.buffer,e.dx_bus_receipt_ptr(),6);
        const kinds=[null,'code-read','memory-read','memory-write','io-read','io-write'];
        const writing=id=>id===3||id===5;
        const uartState=dxHasUART?new Uint32Array(e.memory.buffer,e.dx_uart_state_ptr(),6):null;
        const check=(code)=>{
            if(!code)return;
            const slot=result[3];
            if(code===4){
                const name=dxNames[slot],net=dxMapping[slot];
                const state=inspect();
                const level=state.levels[net];
                throw new CircuitFault(state.conflicts[net]?'CONTENTION':level===3?'FLOATING':
                    level===2?'UNKNOWN':'UNSUPPORTED_INPUT',name);
            }
            const codes={2:'NON_CONVERGENT',3:'NATIVE_MEMORY_FAULT',5:'BUS_UNAVAILABLE',
                6:'READY_MISMATCH',7:'UNMAPPED_CYCLE',8:'UNSUPPORTED_PIT_PORT',9:'UNSUPPORTED_PIT_MODE'};
            throw new CircuitFault(codes[code]??'INVALID_MEMORY_MAPPING',`native 386DX memory region (${slot})`);
        };
        const commands=new Uint32Array(e.memory.buffer,e.dx_region_commands_ptr(),1024*4);
        const receipts=new Uint32Array(e.memory.buffer,e.dx_region_receipts_ptr(),1024*6);
        const batch=new Uint32Array(e.memory.buffer,e.dx_region_batch_ptr(),2);
        const commandId=(kind,address,width,value)=>{
            const id=kinds.indexOf(kind);
            const comPort=dxHasUART&&address>=0x3f8&&address<=0x3ff;
            const pitPort=dxHasPIT&&(address===0x40||(id===5&&address===0x43));
            if(id<1||!Number.isInteger(address)||address<0||address>0xffffffff||
                !Number.isInteger(width)||width<1||width+(address&3)>4||
                (id>=4&&(width!==1||(!comPort&&!pitPort)))||
                (writing(id)&&(!Number.isInteger(value)||value<0||value>=2**(8*width))))
                throw new RangeError('aligned-word 386DX memory or admitted byte port transfer required');
            return id;
        };
        const decodeReceipt=(data,offset=0)=>{
            const id=data[offset];
            return {kind:kinds[id],address:data[offset+1],width:data[offset+2],
                waits:data[offset+3],value:writing(id)?undefined:data[offset+5]};
        };
        const events=()=>({
            ...(result[4]?{serialByte:result[4]-1}:{}),
            ...(result[5]?{timerEdges:Array.from({length:result[5]},(_,i)=>(result[6]>>>i)&1)}:{})
        });
        const checkBudget=(budget,holdReady)=>{
            if(!Number.isInteger(budget)||budget<1||budget>8192||typeof holdReady!=='boolean')
                throw new RangeError('386DX memory budget 1..8192 phases and boolean READY hold');
        };
        const batchResult=code=>{
            const completed=[];
            for(let i=0;i<batch[0];i++)completed.push(decodeReceipt(receipts,i*6));
            try {
                check(code);
            } catch(error) {
                error.completedTransfers=completed;
                error.phases=batch[1];
                throw error;
            }
            return {phases:batch[1],transfers:completed,...events(),
                ...(result[5]&&!result[1]?{pendingTransfer:true}:{})};
        };
        const transferResult=()=>({phases:result[0],transfer:result[1]?decodeReceipt(receipt):null,...events()});
        dxMethods=Object.freeze({
            resetMemoryBus(){check(e.dx_region_reset());return result[0];},
            ...(dxHasUART?{
                serialIn(byte,{waitForRoom=false}={}){
                    if(!Number.isInteger(byte)||byte<0||byte>255)throw new RangeError('serial byte must be 0–255');
                    if(waitForRoom&&uartState[0]>=(uartState[5]&1?16:1))return false;
                    e.dx_uart_rx(byte);
                    return true;
                }
            }:{}),
            submitMemory({kind,address,width,value=0}){
                check(e.dx_region_submit(commandId(kind,address,width,value),address,width,value));
            },
            ...(typeof e.dx_region_submit_run==='function'?{
                submitAndRun(transfer,budget,holdReady){
                    checkBudget(budget,holdReady);
                    const {kind,address,width,value=0}=transfer;
                    const id=commandId(kind,address,width,value);
                    check(e.dx_region_submit_run(id,address,width,value,budget,Number(holdReady)));
                    return transferResult();
                }
            }:{}),
            runMemory(budget,{holdReady=false}={}){
                checkBudget(budget,holdReady);
                check(e.dx_region_run(budget,Number(holdReady)));
                return transferResult();
            },
            runIdle(budget){
                checkBudget(budget,false);
                check(e.dx_region_idle(budget));
                return {phases:result[0],...events()};
            },
            ...(typeof e.dx_region_fetch_code==='function'?{
                fetchCodeTail(address,count,trace=false){
                    if(!Number.isInteger(count)||count<2||count>15||
                        !Number.isInteger(address)||address<0||address>0xffffffff-count+1)
                        throw new RangeError('native code tail requires 2..15 consecutive bytes');
                    const code=e.dx_region_fetch_code(address,count);
                    if(code||trace)return batchResult(code);
                    const bytes=[];
                    for(let i=0;i<batch[0];i++)bytes.push(receipts[i*6+5]);
                    return {phases:batch[1],bytes,...events(),
                        ...(result[5]&&!result[1]?{pendingTransfer:true}:{})};
                }
            }:{}),
            runMemoryBatch(transfers){
                if(!Array.isArray(transfers)||!transfers.length||transfers.length>1024)
                    throw new RangeError('386DX batch requires 1..1024 independent transfers');
                for(let i=0;i<transfers.length;i++){
                    const {kind,address,width,value=0}=transfers[i],offset=i*4;
                    commands[offset]=commandId(kind,address,width,value);
                    commands[offset+1]=address;
                    commands[offset+2]=width;
                    commands[offset+3]=value;
                }
                return batchResult(e.dx_region_run_batch(transfers.length));
            }
        });
    }
    const phaseMethods=phaseBinding?.initialize({e,p,put,inspect,setDriverLevels,memoryFault});
    const rawBusMethods=busBinding?.initialize({e,p,put,inspect,inspectMemory,phaseMethods,memoryFault});
    const busMethods=stageAttribution?createAcceptedBusStageAttribution(rawBusMethods):rawBusMethods;
    const inspectStageAttribution=()=>{
        if(!stageAttribution)throw new TypeError('stage attribution disabled');
        const values=new Uint32Array(e.memory.buffer,e.stage_attribution_counters_ptr(),NATIVE_STAGE_COUNTERS.length);
        return Object.freeze({native:Object.freeze(Object.fromEntries(NATIVE_STAGE_COUNTERS.map((name,i)=>[name,values[i]]))),
            js:Object.freeze(busMethods.inspectJSStageAttribution())});
    };
    const resetStageAttribution=()=>{if(!stageAttribution)throw new TypeError('stage attribution disabled');
        e.reset_stage_attribution_counters();busMethods.resetJSStageAttribution();};
    return Object.freeze({capabilities:Object.freeze({experimental:true,netResolution:true,combinationalEvaluation:true,digitalMemoryBanks:true,
        latchedMemoryClocks:!!phaseBinding,nativeMemoryBus:!!busBinding,native386MemoryBus:!!dxMethods,native386COM1:dxHasUART,native386PIT:dxHasPIT,admittedGraph,incrementalGraph,cpu:false,board:false,resumableSnapshot:false}),...(dxMethods??busMethods??phaseMethods??{settleMemories}),
        inspect,inspectMemory,inspectWorkCounters,resetWorkCounters,inspectProducerCounters,resetProducerCounters,
        inspectMemoryAdmission,
        ...(stageAttribution?{inspectStageAttribution,resetStageAttribution}:{})});
}
