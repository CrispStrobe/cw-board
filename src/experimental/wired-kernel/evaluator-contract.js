/** Private admission certificates for owned, pure evaluator implementations. */
import {bitPins,readBits} from '../digital-circuit.js';
import {I80386DX_EXTENDED_BASE, extendedBytesOf} from '../i80386dx-a20.js';
import {WIRED_TEXT_BASE, WIRED_TEXT_PAGE_BYTES} from '../i80386dx-video-rom.js';
const admitted=new WeakSet();
function certifyKernelEvaluator(part,operation) {
    if(typeof part.evaluate!=='function')throw new TypeError('owned evaluator required');
    const certificate=Object.freeze({evaluate:part.evaluate,compileEvaluate:part.compileEvaluate,compileEvaluateWord:part.compileEvaluateWord,operation:Object.freeze({...operation})});
    admitted.add(certificate);return {...part,kernelCertificate:certificate};
}
export function kernelEvaluatorOperation(part) {
    const certificate=part.kernelCertificate;
    if(!certificate||!admitted.has(certificate)||certificate.evaluate!==part.evaluate||certificate.compileEvaluate!==part.compileEvaluate||
        certificate.compileEvaluateWord!==part.compileEvaluateWord)return null;
    return certificate.operation;
}
const A=bitPins('a',24);
const HIGH=Object.freeze({ce_n:1}),LOW=Object.freeze({ce_n:0}),UNKNOWN=Object.freeze({ce_n:'X'});
export function createHarrisMemoryDecoder({id,lane,start,end,romLowAlias=false}) {
    if(![0,1].includes(lane)||!Number.isInteger(start)||!Number.isInteger(end)||start<0||end>0x1000000||start>=end)
        throw new RangeError('memory decoder window/lane');
    const selected=address=>address>=start&&address<end||romLowAlias&&address>=0xf0000&&address<0x100000;
    return certifyKernelEvaluator({id,pins:[...A,'bhe_n','m_io','ce_n'],outputs:['ce_n'],
        evaluate(read) {
            if(read('m_io')===0||(lane===0?read('a0')===1:read('bhe_n')===1))return HIGH;
            const address=readBits(A,read);
            if(address===null||read('m_io')!==1||lane===1&&read('bhe_n')!==0)return UNKNOWN;
            return selected(address)?LOW:HIGH;
        },
        compileEvaluate(bind) {
            const address=bind.vector(A),mio=bind.pin('m_io'),enable=bind.pin(lane===0?'a0':'bhe_n');
            return ()=>{
                if(mio()===0||enable()===1)return HIGH;
                const value=address();
                if(value===null||mio()!==1||lane===1&&enable()!==0)return UNKNOWN;
                return selected(value)?LOW:HIGH;
            };
        }
    },{kind:'memory-decoder',lane,start,end,romLowAlias:!!romLowAlias});
}
export function createHarrisReadyLogic({id='irq_ready'}={}) {
    return certifyKernelEvaluator({id,pins:['external_n','wait','ready_n'],outputs:['ready_n'],evaluate(read) {
        const a=read('external_n'),b=read('wait');return {ready_n:[a,b].every(v=>v===0||v===1)?a|b:'X'};
    }},{kind:'ready-or'});
}
export function createHarrisBusOwner({id='bus_owner',dmaTransfer=false}={}) {
    if(typeof dmaTransfer!=='boolean')throw new TypeError('dmaTransfer');
    const status=['s1_n','s0_n','cod_inta_n','m_io'];
    return certifyKernelEvaluator({id,pins:['hlda',...status,...status.map(p=>`q_${p}`),...(dmaTransfer?status.map(p=>`dma_${p}`):[])],outputs:status.map(p=>`q_${p}`),evaluate(read){
        const held=read('hlda'),passive=!dmaTransfer||read('dma_s0_n')===1&&read('dma_s1_n')===1;
        return Object.fromEntries(status.map(p=>[`q_${p}`,held===0?read(p):held===1?(passive?Number(p==='s1_n'||p==='s0_n'):read(`dma_${p}`)):'X']));
    }},{kind:'bus-owner',dmaTransfer});
}

export function create386DXMemoryDecoder({romLowAlias, sramBytes, textMemory, textBytes = WIRED_TEXT_PAGE_BYTES, extendedMemory = false}) {
    if (![0x10000, 0x20000, 0x40000, 0xa0000].includes(sramBytes) ||
        typeof romLowAlias !== 'boolean' || typeof textMemory !== 'boolean' ||
        ![0x1000, 0x4000].includes(textBytes) ||
        (extendedMemory && sramBytes !== 0xa0000)) {
        throw new RangeError('386DX decoder configuration');
    }
    const extendedEnd = I80386DX_EXTENDED_BASE + extendedBytesOf(extendedMemory);
    const ramChips = Math.ceil(sramBytes / 0x20000) * 4;
    const ramSelect = lane => `ram${lane}_cs_n`;
    const textSelect = lane => `text${lane}_cs_n`;
    const ADDRESS = bitPins('a', 32).slice(2);
    const ENABLE = bitPins('be', 4).map(pin => `${pin}_n`);
    const DECODE_INPUTS = [...ADDRESS, ...ENABLE, 'w_r', 'm_io'];
    const ramSelects = Array.from({length: ramChips}, (_, chip) => ramSelect(chip));
    const textSelects = textMemory ? ENABLE.map((_, lane) => textSelect(lane)) : [];
    const extendedSelects = extendedMemory ? ENABLE.map((_, lane) => `xram${lane}_cs_n`) : [];
    const outputs = ['rom_cs_n', 'ram_oe_n', 'ram_selected', 'post_selected', ...ramSelects, ...textSelects, ...extendedSelects];
    const SELECT_SHIFT = 4;
    const ALL_LANES = (1 << ENABLE.length) - 1;
    const inactiveSelects = (2 ** outputs.length - 1) & ~((1 << SELECT_SHIFT) - 1);
    function decode(word, mode, writeLevel, readLane) {
        const address = word === null ? -1 : word * 4;
        const memory = mode === 1;
        const write = writeLevel === 1;
        const ram = memory && address >= 0 && address < sramBytes;
        const text = textMemory && memory && address >= WIRED_TEXT_BASE && address < WIRED_TEXT_BASE + textBytes;
        const extended = extendedMemory && memory && address >= I80386DX_EXTENDED_BASE &&
            address < extendedEnd;
        const sram = ram || text || extended;
        const rom = memory && !write && (address >= 0xffff0000 ||
            (romLowAlias && address >= 0xf0000 && address < 0x100000));
        const post = address === 0x80 && mode === 0 && write &&
            readLane(0) === 0 && readLane(1) === 1 && readLane(2) === 1 && readLane(3) === 1;
        let levels = inactiveSelects | Number(!rom) | (Number(!sram || write) << 1) |
            (Number(sram) << 2) | (Number(post) << 3);
        if (sram) {
            let lanes = ALL_LANES;
            if (write) {
                lanes = 0;
                for (let lane = 0; lane < ENABLE.length; lane++) {
                    if (readLane(lane) === 0) lanes |= 1 << lane;
                }
            }
            if (ram) levels &= ~(lanes << (SELECT_SHIFT + (address >>> 17) * ENABLE.length));
            if (text) levels &= ~(lanes << (SELECT_SHIFT + ramChips));
            if (extended) levels &= ~(lanes << (SELECT_SHIFT + ramChips + textSelects.length));
        }
        return levels >>> 0;
    }

    return certifyKernelEvaluator({
        id: 'decode', pins: [...DECODE_INPUTS, ...outputs], outputs,
        compiledInputPins: Object.freeze(DECODE_INPUTS),
        evaluate(read) {
            const word = decode(readBits(ADDRESS, read), read('m_io'), read('w_r'), lane => read(ENABLE[lane]));
            const levels = {};
            for (let bit = 0; bit < outputs.length; bit++) levels[outputs[bit]] = (word >>> bit) & 1;
            return levels;
        },
        compileEvaluateWord({pin, vector}) {
            const address = vector(ADDRESS);
            const mode = pin('m_io');
            const write = pin('w_r');
            const lanePins = ENABLE.map(pin);
            const readLane = lane => lanePins[lane]();
            return () => decode(address(), mode(), write(), readLane);
        }
    }, {kind: '386dx-memory-decoder', romLowAlias, sramBytes, textMemory,
        textBase: WIRED_TEXT_BASE, textBytes,
        ...(extendedMemory ? {extendedMemory} : {})});
}
