import {CircuitFault} from '../digital-circuit.js';
import {captureWiredNetImage} from '../wired-net-image.js';
import {kernelEvaluatorOperation} from './evaluator-contract.js';
export const EVALUATOR_STRIDE=32;
export function captureKernelEvaluatorImage({enabled=false,circuit}={}) {
    const image=captureWiredNetImage({enabled,circuit}),terminals=new Map(image.terminals.map(t=>[t.name,t])),operations=[],evaluatorNames=[],dependencies=[],dependencyOffsets=[0];
    for(const [id,part] of circuit.parts)if(part.evaluate) {
        const op=kernelEvaluatorOperation(part);
        if(!op)throw new CircuitFault('UNSUPPORTED_KERNEL_EVALUATOR',id);
        const row=new Uint32Array(EVALUATOR_STRIDE);
        const terminal=pin=>{const t=terminals.get(`${id}.${pin}`);if(!t)throw new CircuitFault('UNSUPPORTED_KERNEL_EVALUATOR',`${id}.${pin}`);return t;};
        const net=pin=>terminal(pin).net,driver=pin=>{const d=terminal(pin).driver;if(d===null)throw new CircuitFault('UNSUPPORTED_KERNEL_EVALUATOR',`${id}.${pin} not an output`);return d;};
        let expected;
        if(op.kind==='memory-decoder') {
            row.set([1,op.lane,op.start,op.end,Number(op.romLowAlias),net('m_io'),net('bhe_n'),driver('ce_n')]);
            for(let i=0;i<24;i++)row[8+i]=net(`a${i}`);expected=['ce_n'];
        }else if(op.kind==='ready-or') {
            row.set([2,net('external_n'),net('wait'),driver('ready_n')]);expected=['ready_n'];
        }else if(op.kind==='bus-owner') {
            const status=['s1_n','s0_n','cod_inta_n','m_io'];row.set([3,net('hlda'),Number(op.dmaTransfer)]);
            for(let i=0;i<4;i++){row[3+i]=net(status[i]);if(op.dmaTransfer)row[7+i]=net(`dma_${status[i]}`);row[11+i]=driver(`q_${status[i]}`);}
            expected=status.map(p=>`q_${p}`);
        }else if(op.kind==='386dx-memory-decoder') {
            const ram=4*Math.ceil(op.sramBytes/0x20000);
            expected=['rom_cs_n','ram_oe_n','ram_selected','post_selected',
                ...Array.from({length:ram},(_,i)=>`ram${i}_cs_n`),
                ...Array.from({length:op.textMemory?4:0},(_,i)=>`text${i}_cs_n`)];
            const first=driver(expected[0]);
            if(expected.some((pin,i)=>driver(pin)!==first+i))
                throw new CircuitFault('UNSUPPORTED_KERNEL_EVALUATOR',`${id}: noncontiguous 386DX drivers`);
            row.set([4,op.sramBytes,Number(op.romLowAlias),Number(op.textMemory),net('m_io'),net('w_r'),
                ...Array.from({length:4},(_,i)=>net(`be${i}_n`)),first,expected.length]);
            for(let i=0;i<30;i+=2) {
                const low=net(`a${i+2}`),high=net(`a${i+3}`);
                if(low>0xffff||high>0xffff)
                    throw new CircuitFault('UNSUPPORTED_KERNEL_EVALUATOR',`${id}: 386DX net index exceeds 16 bits`);
                row[12+i/2]=(high<<16)|low;
            }
            row[27]=op.textBase;row[28]=op.textBytes;
        }else throw new CircuitFault('UNSUPPORTED_KERNEL_EVALUATOR',`${id}: ${op.kind}`);
        if(part.outputs.length!==expected.length||part.outputs.some((p,i)=>p!==expected[i]))throw new CircuitFault('UNSUPPORTED_KERNEL_EVALUATOR',`${id}: changed output contract`);
        operations.push(...row);evaluatorNames.push(id);
        dependencies.push(...new Set(part.pins.map(net)));dependencyOffsets.push(dependencies.length);
    }
    const reverse=Array.from({length:image.resolvedLevels.length},()=>[]);
    for(let operation=0;operation<evaluatorNames.length;operation++)
        for(let p=dependencyOffsets[operation];p<dependencyOffsets[operation+1];p++)reverse[dependencies[p]].push(operation);
    const reverseDependencyOffsets=[0],reverseOperations=[];
    for(const operationsForNet of reverse){reverseOperations.push(...operationsForNet);reverseDependencyOffsets.push(reverseOperations.length);}
    return {...image,capabilities:{...image.capabilities,combinationalEvaluation:true},
        evaluatorSchema:'bw-owned-evaluators-v1',evaluatorStride:EVALUATOR_STRIDE,
        evaluatorNames,operations:new Uint32Array(operations),dependencies:new Uint32Array(dependencies),
        dependencyOffsets:new Uint32Array(dependencyOffsets),reverseDependencyOffsets:new Uint32Array(reverseDependencyOffsets),
        reverseOperations:new Uint32Array(reverseOperations),maxDeltas:circuit.maxDeltas};
}
