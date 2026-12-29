import {getDevice} from '../devices.js';
import {createSRAM1M, createSRAM512K, registerBusMemory} from '../devices/bus-memory.js';
import {I8254} from '../i8254.js';
import {I8259} from '../i8259.js';
import {NS16C550} from '../ns16c550.js';
import {NativeI80386DXPIT} from './wired-kernel/i80386dx-pit.js';
import {NativeI80386DXUART} from './wired-kernel/i80386dx-uart.js';
import {FDC_PORT_BASE, chsToLba, imageSize} from '../upd765.js';
import {
    ATA_CONTROL_REGISTER, ATA_IRQ, ATA_PORT_BASE, ATA_PORT_SPAN, hardDiskGeometry, Wired386DXATA
} from './i80386dx-ata.js';
import {CompiledDigitalCircuit} from './compiled-digital-circuit.js';
import {CircuitFault, DigitalCircuit, bitDrives, bitPins, readBits} from './digital-circuit.js';
import {decodeI80386DXHalt, decodeI80386DXInterruptAcknowledge, I80386DXBus, I80386DX_CONTROL_PINS, I80386DX_IDLE_CONTROL} from './i80386dx-bus.js';
import {NativeI80386DXBus} from './wired-kernel/i80386dx-bus.js';
import {create386DXMemoryDecoder} from './wired-kernel/evaluator-contract.js';
import {createNativeMemoryCircuit} from './wired-kernel/memory-circuit.js';
import {
    A20_PORT_BASE, A20_PORT_REGISTER, createA20Gate, createExtendedBankSelect, extendedBytesOf, extendedOptionOf, I80386DX_EXTENDED_BANK_BYTES, I80386DX_EXTENDED_BASE, I80386DX_EXTENDED_CHIPS, Wired386DXA20Port
} from './i80386dx-a20.js';
import {memoryEnd, Wired386DX8237, Wired386DX8237Cascade} from './i80386dx-8237.js';
import {Wired386DXFloppy} from './i80386dx-fdc.js';
import {
    assembleInt13BootSector, assembleInt13WriteBootSector, assembleWiredFloppyIRQ, assembleWiredInt13, wiredDisketteParameters,
    WIRED_DISKETTE_PARAMETERS, WIRED_INT13_ENTRY
} from './i80386dx-int13-rom.js';
import {assembleWiredDisk, WIRED_DISK_BOOT_ENTRY, WIRED_DISK_SETUP_ENTRY} from './i80386dx-disk-rom.js';
import {I80386DXBootCPU} from './i80386dx-boot-cpu.js';
import {createDecodedInstructions, STAMP_LINES, stampOf} from './i80386dx-direct-instructions.js';
import {createFetchedInstructions} from './i80386dx-general-path.js';
import {
    assembleWiredClock, assembleWiredTimerIRQ, BIOS_MIDNIGHT, BIOS_TICKS, WIRED_CLOCK_ENTRY, WIRED_RTC_ENTRY,
    WIRED_TIMER_HOOK_ENTRY, WIRED_TIMER_IRQ_ENTRY
} from './i80386dx-clock-rom.js';
import {
    assembleWiredKeyboard, assembleWiredKeyboardIRQ, WIRED_KEYBOARD_BUFFER_END, WIRED_KEYBOARD_BUFFER_START,
    WIRED_KEYBOARD_ENTRY, WIRED_KEYBOARD_IRQ_ENTRY
} from './i80386dx-keyboard-rom.js';
import {assembleWiredSerialInit, WIRED_SERIAL_INIT_ENTRY} from './i80386dx-serial-rom.js';
import {
    assembleWiredVideo, assembleWiredVideoData, CP437_GLYPHS, TEXT_COLUMNS, TEXT_ROWS, WIRED_TEXT_BASE,
    WIRED_TEXT_PAGE_BYTES, WIRED_VIDEO_ENTRY
} from './i80386dx-video-rom.js';
import {I80386DXPGA, I80386DX_PGA132, I80386DX_PGA_IDLE_INPUTS, i80386DXPackagePin} from './i80386dx-pga.js';
import {assembleWiredPICSetup, WIRED_PIC_SETUP_ENTRY} from './i80386dx-pic-rom.js';
import {
    assembleWiredExtendedServices, assembleWiredSystemServices, assembleWiredSystemVideo, WIRED_BIOS_DATE,
    WIRED_BIOS_DATE_ADDRESS, WIRED_EXTENDED_ENTRY, WIRED_MODEL, WIRED_MODEL_ADDRESS, WIRED_RESTART_ENTRY,
    WIRED_SYSTEM_CLOCK_ENTRY, WIRED_SYSTEM_ENTRY, WIRED_SYSTEM_KEYBOARD_ENTRY, WIRED_SYSTEM_VIDEO_ENTRY
} from './i80386dx-system-rom.js';
import {NPX_DATA_PORT, NPX_OPCODE_PORT, Wired386DXNPX} from './i80386dx-npx.js';
import {NPX_BUSY_N, NPX_ERROR_N, NPX_PEREQ} from './i80386dx-npx-cpu.js';
import {NPX_PORT_BASE, NPX_PORT_IRQ, Wired386DXNPXPort} from './i80386dx-npx-port.js';
import {RESET_PORT_BASE, Wired386DXResetPort} from './i80386dx-reset-port.js';
import {Wired386DXKeyboardPort} from './i80386dx-keyboard-port.js';
import {CGA_MEMORY_BYTES, CGA_PORT_BASE, CGA_PORT_COUNT, Wired386DXCGA} from './i80386dx-cga.js';
import {VGA_PORT_BASE, VGA_PORT_COUNT, Wired386DXVGA} from './i80386dx-vga.js';
import {assembleWiredVGA, createWiredVGAFonts, WIRED_VGA_SETUP_ENTRY} from './i80386dx-vga-rom.js';
import {assembleCGARings, assembleWiredCGA, createWiredCGAFont, WIRED_CGA_FONT, WIRED_CGA_SETUP_ENTRY} from './i80386dx-cga-rom.js';
import {assembleWiredMouse, WIRED_MOUSE_SETUP_ENTRY} from './i80386dx-mouse-rom.js';
import {assembleWiredScan, WIRED_SCAN_SETUP_ENTRY} from './i80386dx-scan-rom.js';
import {ADLIB_PORT_BASE, ADLIB_PORT_COUNT, Wired386DXAdLib} from './i80386dx-adlib.js';
import {isSoundBlasterRegister, SOUND_BLASTER_DMA, SOUND_BLASTER_PORT_SPAN, soundBlasterSettings, Wired386DXSoundBlaster} from './i80386dx-sound-blaster.js';
import {NETWORK_PORT_SPAN, Wired386DXNetwork, networkSettings} from './i80386dx-network.js';
import {PRINTER_CONTROL, PRINTER_DATA, PRINTER_IRQ, PRINTER_PORT_BASE, PRINTER_STATUS, Wired386DXPrinterPort, WiredPrinter} from './i80386dx-printer-port.js';
import {WIRED_PRINTER_SETUP_ENTRY, assembleWiredPrinter} from './i80386dx-printer-rom.js';
import {RTC_BASE, Wired386DXRTC} from './i80386dx-rtc.js';
import {joinNets, recoverMemoryMap} from './i80386dx-wiring.js';
import {createMaskedBusMemorySettlement, DigitalBusMemoryAdapter, settleBusMemories} from './latched-memory-components.js';

// Hosts look optional features up on this module.
export {createI80386DXCircuitBoard} from './i80386dx-circuit.js';

const ADDRESS = bitPins('a', 32).slice(2);
const CHIP_ADDRESS = bitPins('a', 14);
const DATA = bitPins('d', 32);
const ENABLE = bitPins('be', 4).map(pin => `${pin}_n`);
const DECODE_INPUTS = [...ADDRESS, ...ENABLE, 'w_r', 'm_io'];
const ROM_SIZE = 0x10000;
let instructionsRehearsed = false;
const SRAM_BANK_BYTES = 0x20000;
export const I80386DX_SRAM_BYTES = Object.freeze([0x10000, 0x20000, 0x40000, 0xa0000]);
const WIRED_MEMORY_SIZE_ENTRY = 0x220;
const WIRED_EQUIPMENT_ENTRY = 0x230;
const WIRED_LONG_BOOTSTRAP = 0x3a00;
const BIOS_EQUIPMENT_WORD = 0x410;
const BIOS_CONVENTIONAL_MEMORY_KIB = 0x413;
const COM1_BASE = 0x3f8;
const COM1_9600_8N1 = [
    0xba, 0xfb, 0x03, 0xb0, 0x80, 0xee, // LCR: enable divisor latch
    0xba, 0xf8, 0x03, 0xb0, 0x0c, 0xee, // DLL: divisor 12
    0xba, 0xf9, 0x03, 0xb0, 0x00, 0xee, // DLM: divisor high byte
    0xba, 0xfb, 0x03, 0xb0, 0x03, 0xee  // LCR: 8 data bits, one stop bit, no parity
];
const POST_PORT = 0x80;
const PIC_BASE = 0x20;
const PIC_IRQ = bitPins('ir', 8);
const SECONDARY_PIC_BASE = 0xa0;
// The secondary PIC answers to the cascade address of the input it drives.
const SECONDARY_PIC_LEVEL = 2;
const CASCADE_ADDRESS = bitPins('cas', 3);
const PIT_BASE = 0x40;
const PORT_B_BASE = 0x60;
const PIT_CLOCK_HALF_PERIOD = 4;
const MEMORY_CYCLE_PHASES = 4;
const FLOPPY_BYTE_PHASES = 8;
const SHARED_FLOPPY_BYTE_PHASES = 10;
const ISA_BUS_YIELD_PHASES = 3;
// One DMA cycle and the release of the bus.
const ISA_BYTE_PHASES = 6;
// A cycle without an early address takes one wait state on the pipelined board.
const PIPELINE_START_PHASES = 6;
const PIPELINE_OUTPUTS = ['na_n', 'latch_enable'];
const LATCHED = [...ADDRESS, ...ENABLE, 'w_r', 'm_io', 'd_c'];
const IO_SELECT_PINS = [...ADDRESS, ...ENABLE, 'm_io'];
const BYTE_IO_PINS = [...IO_SELECT_PINS, 'w_r', ...DATA];
const BYTE_ENABLE_LANES = [0b1110, 0b1101, 0b1011, 0b0111];
const LOW_WORD_ENABLE = 0b1100;
const INTA_INPUTS = [...ADDRESS, ...ENABLE, 'm_io', 'd_c', 'lock_n'];
const NPX_STATUS = ['busy_n', 'error_n', 'pereq'];
const NPX_PORT_INPUTS = NPX_STATUS.map(pin => `npx_${pin}`);
const NPX_PORT_OUTPUTS = [...NPX_STATUS, 'irq13'];
const HALT_INPUTS = [...ADDRESS, ...ENABLE, 'm_io', 'd_c'];
const RELEASED_DATA = Object.fromEntries(DATA.map(pin => [pin, 'Z']));
const wire = (from, fromTerminal, to, toTerminal = fromTerminal) => ({from, fromTerminal, to, toTerminal});
const ramSelect = lane => `ram${lane}_cs_n`;
const textSelect = lane => `text${lane}_cs_n`;
const EXTENDED_BANK_SHIFT = Math.log2(I80386DX_EXTENDED_BANK_BYTES);
const extendedSelect = lane => `xram${lane}_cs_n`;
const A20 = 0x100000;

export function createI80386DXBootROM() {
    const rom = new Uint8Array(ROM_SIZE).fill(0xff);
    rom.set([0xea, 0x00, 0x01, 0x00, 0xf0], 0xfff0); // JMP FAR F000:0100
    rom.set([
        0x66, 0xb8, 0x5a, 0xc3, 0x96, 0x17, // MOV EAX,0x1796c35a
        0x66, 0xa3, 0x03, 0x05,             // MOV [0x0503],EAX
        0x66, 0xb8, 0x00, 0x00, 0x00, 0x00, // MOV EAX,0
        0x66, 0xa1, 0x03, 0x05,             // MOV EAX,[0x0503]
        0xe6, 0x80,                         // OUT 0x80,AL
        0xf4                                // HLT
    ], 0x100);
    return rom;
}

function dmaModeBits(mode) {
    switch (mode) {
    case 'demand': return 0x00;
    case 'single': return 0x40;
    case 'block': return 0x80;
    default: throw new RangeError('DMA mode must be demand, single or block');
    }
}

export function createI80386DX8237ROM({cascade = false, mode = 'single', autoInit = false} = {}) {
    const rom = createI80386DXBootROM();
    rom.set([
        ...(cascade ? [
            0xb0, 0xc0, 0xe6, 0xd6, // Put AT channel 4 in cascade mode
            0xb0, 0x00, 0xe6, 0xd4  // Unmask AT channel 4
        ] : []),
        0xb0, 0x00, 0xe6, 0x81,             // Channel 2 page 0
        0xe6, 0x0c,                         // Clear the first/last flip-flop
        0xb0, 0x03, 0xe6, 0x04,             // DMA address low
        0xb0, 0x05, 0xe6, 0x04,             // DMA address high
        0xb0, 0x03, 0xe6, 0x05,             // Four bytes, count low
        0xb0, 0x00, 0xe6, 0x05,             // Count high
        0xb0, dmaModeBits(mode) | (autoInit ? 0x16 : 0x06), 0xe6, 0x0b, // Channel 2 write to memory
        0xb0, 0x02, 0xe6, 0x0a,             // Unmask channel 2
        0xe4, 0x08, 0xa8, 0x04, 0x74, 0xfa, // Poll terminal count on channel 2
        0x66, 0xa1, 0x03, 0x05,             // MOV EAX,[0503h]
        0xe6, 0x80, 0xf4                    // Report the byte and halt
    ], 0x100);
    return rom;
}

function programWordDMA(channel, page, address, mode = 'single', autoInit = false) {
    const pagePort = {5: 0x8b, 6: 0x89, 7: 0x8a}[channel];
    if (pagePort === undefined) throw new RangeError('expected AT DMA word channel 5, 6 or 7');
    const localChannel = channel - 4;
    const addressPort = 0xc0 + localChannel * 4;
    const countPort = addressPort + 2;
    return [
        0xb0, page, 0xe6, pagePort,
        0xe6, 0xd8,                                     // Clear the first/last flip-flop
        0xb0, address & 0xff, 0xe6, addressPort,          // Word address low
        0xb0, address >>> 8, 0xe6, addressPort,
        0xb0, 0x01, 0xe6, countPort,                     // Two words
        0xb0, 0x00, 0xe6, countPort,
        0xb0, dmaModeBits(mode) | (autoInit ? 0x14 : 4) | localChannel, 0xe6, 0xd6, // Write to memory
        0xb0, localChannel, 0xe6, 0xd4,                 // Unmask the word channel
        0xe4, 0xd0, 0xa8, 1 << localChannel, 0x74, 0xfa // Poll terminal count
    ];
}

export function createI80386DX8237WordROM({channel = 5, mode = 'single', autoInit = false} = {}) {
    const rom = createI80386DXBootROM();
    rom.set([
        ...programWordDMA(channel, 0, 0x281, mode, autoInit),
        0x66, 0xa1, 0x02, 0x05, // MOV EAX,[0502h]
        0xe6, 0x80, 0xf4
    ], 0x100);
    return rom;
}

export function createI80386DX8237WordWrapROM({channel = 6} = {}) {
    const rom = createI80386DXBootROM();
    rom.set([
        ...programWordDMA(channel, 3, 0xffff), // Bit zero of the page latch is ignored
        0xb8, 0x00, 0x30, 0x8e, 0xd8,        // DS = 3000h
        0xa1, 0xfe, 0xff, 0xe6, 0x80,        // Read and report the word at 3FFFEh
        0xb8, 0x00, 0x20, 0x8e, 0xd8,        // DS = 2000h
        0xa1, 0x00, 0x00, 0xe6, 0x80, 0xf4   // Read and report the word at 20000h
    ], 0x100);
    return rom;
}

export function createI80386DXFloppyDemoImage() {
    return {
        floppyImage: Uint8Array.from({length: 512}, (_, index) => (0x5a + index * 37 + (index >>> 8)) & 0xff),
        floppyGeometry: {cylinders: 1, heads: 1, sectors: 1, bytesPerSector: 512}
    };
}

function floppyTransferProgram({
    count, destination, cascade, pic, interrupts = false, initialize = true, sector = 1, resultsAt = 0x510,
    write = false, irqAddress = 0x200, atPIC = false
}) {
    const resetReplies = Array.from({length: 4}, () => [0xb0, 0x08, 0xee, 0xec, 0xec]).flat();
    const dataCommand = [write ? 0x45 : 0x46, 0x00, 0x00, 0x00, sector, 0x02, sector, 0x1b, 0xff];
    const results = Array.from({length: 7}, (_, index) => {
        const address = resultsAt + index;
        return [0xec, 0xa2, address & 0xff, address >>> 8];
    }).flat();
    return [
        ...(initialize && interrupts ? [
            0xbc, 0x00, 0x80,                                  // Stack at 0000:8000
            0x66, 0xb8, irqAddress & 0xff, irqAddress >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x38, 0x00                           // Install IRQ6 vector
        ] : []),
        ...(initialize && cascade ? [0xb0, 0xc0, 0xe6, 0xd6, 0xb0, 0x00, 0xe6, 0xd4] : []),
        0xb0, 0x00, 0xe6, 0x81,                               // DMA channel 2 page 0
        0xe6, 0x0c,                                           // Reset the first/last flip-flop
        0xb0, destination & 0xff, 0xe6, 0x04,                 // Destination address
        0xb0, destination >>> 8, 0xe6, 0x04,
        0xb0, (count - 1) & 0xff, 0xe6, 0x05,
        0xb0, (count - 1) >>> 8, 0xe6, 0x05,
        0xb0, write ? 0x4a : 0x46, 0xe6, 0x0b,                // Single transfer in the requested direction
        0xb0, 0x02, 0xe6, 0x0a,                               // Unmask channel 2
        ...(initialize ? [
            0xba, 0xf2, 0x03, 0xb0, 0x1c, 0xee,              // DOR: motor A, DMA and reset release
            0xba, 0xf5, 0x03, ...resetReplies,                // Drain four reset results
            ...(atPIC ? [
                0x9a, WIRED_PIC_SETUP_ENTRY & 0xff, WIRED_PIC_SETUP_ENTRY >>> 8, 0x00, 0xf0
            ] : pic ? [
                0xb0, 0x13, 0xe6, 0x20, 0xb0, 0x08, 0xe6, 0x21,
                0xb0, 0x01, 0xe6, 0x21, 0xb0, 0xbf, 0xe6, 0x21
            ] : []),
            0xb0, 0x03, 0xee, 0xb0, 0xdf, 0xee, 0xb0, 0x02, 0xee // SPECIFY: DMA enabled
        ] : [0xba, 0xf5, 0x03]),
        ...dataCommand.flatMap(byte => [0xb0, byte, 0xee]),
        ...(interrupts ? [
            0xfb, 0xf4, 0xfa                                  // Enable IRQ6, wait, then clear IF for handoff
        ] : [
            0xba, 0xf4, 0x03, 0xec, 0xa8, 0x40, 0x74, 0xfb   // Wait for FDC result direction
        ]),
        ...(pic && !interrupts ? [
            0xb0, 0x0c, 0xe6, 0x20, 0xe4, 0x20, 0xa2, 0x18, 0x05,
            0xb0, 0x20, 0xe6, 0x20
        ] : []),
        0xba, 0xf5, 0x03, ...results,
        0xa0, resultsAt & 0xff, resultsAt >>> 8, 0xa8, 0xc0, 0x74, 0x03,
        0xe6, 0x80, 0xf4                                     // Report failed ST0 at POST
    ];
}

function floppyBootHandoff(destination, {unsigned = [0xb0, 0xe1, 0xe6, 0x80, 0xf4], interrupts = false} = {}) {
    const signature = destination + 0x1fe;
    return [
        0xe4, 0x08, 0xa8, 0x04, 0x75, 0x05,                      // Require DMA terminal count
        0xb0, 0xe2, 0xe6, 0x80, 0xf4,                            // Report incomplete DMA
        0xa1, signature & 0xff, signature >>> 8,
        0x3d, 0x55, 0xaa, 0x75, interrupts ? 0x09 : 0x08,        // Require the 55h AAh signature
        0xba, 0x00, 0x00,                                        // Drive A in DL
        ...(interrupts ? [0xfb] : []),
        0xea, destination & 0xff, destination >>> 8, 0x00, 0x00, // Far jump to the loaded sector
        ...unsigned                                              // Report an invalid boot signature
    ];
}

export function createI80386DXFloppyROM({count = 512, cascade = true, pic = false} = {}) {
    if (!Number.isInteger(count) || count < 4 || count > 512) throw new RangeError('floppy read must cover 4–512 bytes');
    const rom = createI80386DXBootROM();
    rom.set([
        ...floppyTransferProgram({count, destination: 0x600, cascade, pic}),
        0x66, 0xa1, 0x00, 0x06, 0xe6, 0x80, 0xf4
    ], 0x100);
    return rom;
}

export function createI80386DXFloppyBootImage() {
    const {floppyImage, floppyGeometry} = createI80386DXFloppyDemoImage();
    floppyImage.fill(0);
    floppyImage.set([
        0x66, 0xa1, 0x00, 0x7d, // Read a marker from within the disk-loaded sector
        0x66, 0xa3, 0x00, 0x05, // Copy it to SRAM below the boot sector
        0xe6, 0x80, 0xf4        // Report the low byte and halt
    ]);
    floppyImage.set([0xb7, 0x42, 0x57, 0x33], 0x100);
    floppyImage.set([0x55, 0xaa], 0x1fe);
    return {floppyImage, floppyGeometry};
}

function biosDataWordInterrupt(address) {
    return [
        0x1e, 0xb8, 0x00, 0x00, 0x8e, 0xd8, // Save DS and select the BIOS data area.
        0xa1, address & 0xff, address >>> 8, 0x1f, 0xcf
    ];
}

export function createI80386DXFloppyBootROM({cascade = true, int13 = false, floppyGeometry, serialTeletype = false, sramBytes = 0x10000, pit = false, refreshTimer = false, rtc = false, atPIC = false, npx = false, npxPort = npx && atPIC, systemServices = false, resetPort = false, keyboardIRQ = false, keyboard = false, mouse = false, cga = false, vga = false, extendedMemory = false, printer = false, hardDisk = null} = {}) {
    if (!I80386DX_SRAM_BYTES.includes(sramBytes)) throw new RangeError('SRAM must be 64, 128, 256 or 640 KiB');
    const rom = createI80386DXBootROM();
    const diskette = int13 ? wiredDisketteParameters(floppyGeometry) : null;
    const memoryKiB = sramBytes >>> 10;
    // One floppy drive and optionally a coprocessor and one UART.
    const equipment = 0x0001 | (npx ? 0x0002 : 0) | (serialTeletype ? 0x0200 : 0);
    const clockEntry = rtc ? WIRED_RTC_ENTRY : WIRED_CLOCK_ENTRY;
    // With the system services, these entries first turn away functions the ROM lacks.
    const videoVector = systemServices ? WIRED_SYSTEM_VIDEO_ENTRY : WIRED_VIDEO_ENTRY;
    const keyboardVector = systemServices ? WIRED_SYSTEM_KEYBOARD_ENTRY : WIRED_KEYBOARD_ENTRY;
    const clockVector = systemServices ? WIRED_SYSTEM_CLOCK_ENTRY : clockEntry;
    const systemVector = extendedMemory ? WIRED_EXTENDED_ENTRY : WIRED_SYSTEM_ENTRY;
    const startHardDisk = [0xea, WIRED_DISK_BOOT_ENTRY & 0xff, WIRED_DISK_BOOT_ENTRY >>> 8, 0x00, 0xf0];
    const program = [
        ...(extendedMemory ? [0xb0, 0x00, 0xe6, 0x92] : []), // Close the A20 gate, as real-mode programs expect
        ...(extendedMemory && resetPort ? [0xb0, 0xd1, 0xe6, 0x64, 0xb0, 0xdd, 0xe6, 0x60] : []), // The keyboard controller's line too
        ...(npx ? [0xdb, 0xe3] : []), // FNINIT ends the error which an 80387 shows after RESET
        ...(serialTeletype ? [
            0x66, 0xb8, videoVector & 0xff, videoVector >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x40, 0x00, // Vector 10h points to the serial text service
            0x66, 0xb8, WIRED_SERIAL_INIT_ENTRY & 0xff, WIRED_SERIAL_INIT_ENTRY >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x50, 0x00, // Vector 14h points to the serial initialization service
            0x66, 0xb8, keyboardVector & 0xff, keyboardVector >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x58, 0x00, // Vector 16h points to the serial keyboard service
            0xb8, WIRED_KEYBOARD_BUFFER_START, 0x00,
            0xa3, 0x1a, 0x04, // BDA keyboard head
            0xa3, 0x1c, 0x04, // BDA keyboard tail
            0xa3, 0x80, 0x04, // BDA keyboard buffer start
            0xb8, WIRED_KEYBOARD_BUFFER_END, 0x00,
            0xa3, 0x82, 0x04, // BDA keyboard buffer end
            0xb8, COM1_BASE & 0xff, COM1_BASE >>> 8, 0xa3, 0x00, 0x04, // BDA COM1 base port
            ...assembleWiredVideoData(),
            ...COM1_9600_8N1
        ] : []),
        ...(int13 ? [
            0x66, 0xb8, WIRED_EQUIPMENT_ENTRY & 0xff, WIRED_EQUIPMENT_ENTRY >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x44, 0x00,                          // INT 11h equipment query
            0xb8, equipment & 0xff, equipment >>> 8,
            0xa3, BIOS_EQUIPMENT_WORD & 0xff, BIOS_EQUIPMENT_WORD >>> 8,
            0x66, 0xb8, WIRED_MEMORY_SIZE_ENTRY & 0xff, WIRED_MEMORY_SIZE_ENTRY >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x48, 0x00,                          // INT 12h reports the BIOS data area value
            0xb8, memoryKiB & 0xff, memoryKiB >>> 8,
            0xa3, BIOS_CONVENTIONAL_MEMORY_KIB & 0xff, BIOS_CONVENTIONAL_MEMORY_KIB >>> 8,
            0x66, 0xb8, WIRED_INT13_ENTRY & 0xff, WIRED_INT13_ENTRY >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x4c, 0x00,                          // Vector 13h points to the disk service
            ...(systemServices ? [
                0x66, 0xb8, systemVector & 0xff, systemVector >>> 8, 0x00, 0xf0,
                0x66, 0xa3, 0x54, 0x00                     // INT 15h system services
            ] : []),
            0x66, 0xb8, clockVector & 0xff, clockVector >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x68, 0x00,                          // INT 1Ah BIOS clock services
            0x66, 0xb8, WIRED_TIMER_HOOK_ENTRY & 0xff, WIRED_TIMER_HOOK_ENTRY >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x70, 0x00,                          // INT 1Ch guest clock hook
            0x66, 0xb8, 0x00, 0x00, 0x00, 0x00,
            0x66, 0xa3, BIOS_TICKS & 0xff, BIOS_TICKS >>> 8,
            0xa2, BIOS_MIDNIGHT & 0xff, BIOS_MIDNIGHT >>> 8,
            0xb0, 0x00, 0xa2, 0x41, 0x04,                   // Clear BIOS diskette status on boot
            ...(diskette ? [
                0x66, 0xb8, WIRED_DISKETTE_PARAMETERS & 0xff, WIRED_DISKETTE_PARAMETERS >>> 8, 0x00, 0xf0,
                0x66, 0xa3, 0x78, 0x00                     // Vector 1Eh points to the parameter table
            ] : [])
        ] : []),
        ...(int13 && pit ? [
            0x66, 0xb8, WIRED_TIMER_IRQ_ENTRY & 0xff, WIRED_TIMER_IRQ_ENTRY >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x20, 0x00,                          // Install IRQ0 before initializing the PIC
            0xb0, 0x36, 0xe6, 0x43,                          // PIT channel 0, mode 3, low/high bytes
            0xb0, 0x00, 0xe6, 0x40, 0xe6, 0x40,             // Divisor 65,536
            ...(refreshTimer ? [
                0xb0, 0x54, 0xe6, 0x43,                      // Counter 1, mode 2, low byte
                0xb0, 0x12, 0xe6, 0x41                       // Divisor 18, a pulse every 15 µs
            ] : [])
        ] : []),
        ...floppyTransferProgram({count: 512, destination: 0x7c00, cascade, pic: true, interrupts: true, atPIC}),
        ...(keyboardIRQ ? [
            0x66, 0xb8, WIRED_KEYBOARD_IRQ_ENTRY & 0xff, WIRED_KEYBOARD_IRQ_ENTRY >>> 8, 0x00, 0xf0,
            0x66, 0xa3, 0x30, 0x00,                          // Vector 0Ch points to the receive interrupt
            0xba, 0xfc, 0x03, 0xb0, 0x0b, 0xee,             // MCR: DTR, RTS and OUT2, which gates IRQ4
            0xba, 0xf9, 0x03, 0xb0, 0x00, 0xee,             // IER: off and on, for a new edge after a restart
            0xb0, 0x01, 0xee                                 // Received data
        ] : []),
        ...(keyboard ? [0x9a, WIRED_SCAN_SETUP_ENTRY & 0xff, WIRED_SCAN_SETUP_ENTRY >>> 8, 0x00, 0xf0] : []),
        ...(cga ? [0x9a, WIRED_CGA_SETUP_ENTRY & 0xff, WIRED_CGA_SETUP_ENTRY >>> 8, 0x00, 0xf0] : []),
        ...(vga ? [0x9a, WIRED_VGA_SETUP_ENTRY & 0xff, WIRED_VGA_SETUP_ENTRY >>> 8, 0x00, 0xf0] : []),
        ...(printer ? [0x9a, WIRED_PRINTER_SETUP_ENTRY & 0xff, WIRED_PRINTER_SETUP_ENTRY >>> 8, 0x00, 0xf0] : []),
        ...(mouse ? [0x9a, WIRED_MOUSE_SETUP_ENTRY & 0xff, WIRED_MOUSE_SETUP_ENTRY >>> 8, 0x00, 0xf0] : []),
        // Keep IRQ0, IRQ1 and IRQ4 masked while the bootstrap waits on the floppy IRQ.
        ...(int13 && (pit || keyboardIRQ || keyboard) ? [
            0xb0, (atPIC ? 0xbb : 0xbf) & (pit ? 0xfe : 0xff) & (keyboardIRQ ? 0xef : 0xff) & (keyboard ? 0xfd : 0xff), 0xe6, 0x21
        ] : []),
        ...(hardDisk ? [
            0x9a, WIRED_DISK_SETUP_ENTRY & 0xff, WIRED_DISK_SETUP_ENTRY >>> 8, 0x00, 0xf0,
            ...(hardDisk.boot ? startHardDisk : floppyBootHandoff(0x7c00, {unsigned: startHardDisk, interrupts: keyboard}))
        ] : floppyBootHandoff(0x7c00, {interrupts: keyboard}))
    ];
    // A PC with every option needs more than the room below the keyboard service.
    const bootstrap = !int13 && !serialTeletype ? 0x100 : 0x800 + program.length <= WIRED_KEYBOARD_ENTRY ? 0x800 : WIRED_LONG_BOOTSTRAP;
    if (bootstrap !== 0x100) {
        const displacement = (systemServices ? WIRED_RESTART_ENTRY : bootstrap) - 0x103;
        rom.set([0xe9, displacement & 0xff, displacement >>> 8], 0x100);
    }
    rom.set(program, bootstrap);
    if (int13) {
        rom.set(assembleWiredFloppyIRQ(0x200, {biosData: systemServices}), 0x200);
        rom.set(biosDataWordInterrupt(BIOS_CONVENTIONAL_MEMORY_KIB), WIRED_MEMORY_SIZE_ENTRY);
        rom.set(biosDataWordInterrupt(BIOS_EQUIPMENT_WORD), WIRED_EQUIPMENT_ENTRY);
        rom.set(assembleWiredClock({rtc, alarm: atPIC}), clockEntry);
        rom[WIRED_TIMER_HOOK_ENTRY] = 0xcf; // Default INT 1Ch handler returns immediately.
        if (pit) rom.set(assembleWiredTimerIRQ(), WIRED_TIMER_IRQ_ENTRY);
        const diskBIOS = assembleWiredInt13(diskette, sramBytes, {biosData: systemServices});
        if (WIRED_INT13_ENTRY + diskBIOS.length > 0x800) {
            throw new RangeError('disk BIOS overlaps the floppy bootstrap');
        }
        rom.set(diskBIOS, WIRED_INT13_ENTRY);
        if (systemServices) rom.set(assembleWiredSystemServices({clockEntry, clockFunctions: atPIC ? 8 : 6, pit, bootstrap, at: rtc && atPIC, keyboard}), WIRED_SYSTEM_ENTRY);
        if (systemServices && rtc && atPIC) {
            rom[WIRED_MODEL_ADDRESS] = WIRED_MODEL;
            rom.set([...WIRED_BIOS_DATE].map(char => char.charCodeAt(0)), WIRED_BIOS_DATE_ADDRESS);
        }
        if (printer) rom.set(assembleWiredPrinter(), WIRED_PRINTER_SETUP_ENTRY);
        if (hardDisk) rom.set(assembleWiredDisk(hardDisk), WIRED_DISK_SETUP_ENTRY);
        if (systemServices && extendedMemory) rom.set(assembleWiredExtendedServices(extendedBytesOf(extendedMemory), {keyboard: resetPort}), WIRED_EXTENDED_ENTRY);
    } else {
        rom.set([0xb0, 0x20, 0xe6, 0x20, 0xcf], 0x200); // IRQ6 handler: PIC EOI and IRET
    }
    if (atPIC) rom.set(assembleWiredPICSetup({rtc, npx: npxPort}), WIRED_PIC_SETUP_ENTRY);
    if (serialTeletype) {
        rom.set(assembleWiredVideo(COM1_BASE), WIRED_VIDEO_ENTRY);
        if (systemServices) rom.set(assembleWiredSystemVideo(), WIRED_SYSTEM_VIDEO_ENTRY);
        rom.set(assembleWiredKeyboard({irq: keyboardIRQ, scanCodes: keyboard}), WIRED_KEYBOARD_ENTRY);
        rom.set(assembleWiredSerialInit(COM1_BASE, {keyboardIRQ}), WIRED_SERIAL_INIT_ENTRY);
        if (keyboardIRQ) rom.set(assembleWiredKeyboardIRQ(), WIRED_KEYBOARD_IRQ_ENTRY);
        if (keyboard) rom.set(assembleWiredScan({systemServices}), WIRED_SCAN_SETUP_ENTRY);
        if (cga) {
            const {low, high, highBase} = createWiredCGAFont();
            rom.set(assembleWiredCGA(videoVector), WIRED_CGA_SETUP_ENTRY);
            rom.set(low, WIRED_CGA_FONT);
            rom.set(high, highBase);
        }
        if (vga) {
            rom.set(assembleWiredVGA(videoVector), WIRED_VGA_SETUP_ENTRY);
            for (const [place, glyphs] of createWiredVGAFonts()) rom.set(glyphs, place);
        }
        if (mouse) rom.set(assembleWiredMouse(extendedMemory ? WIRED_EXTENDED_ENTRY : WIRED_SYSTEM_ENTRY), WIRED_MOUSE_SETUP_ENTRY);
    }
    return rom;
}

export function createI80386DXFloppyStage2Image({int13 = false, trackRead = false, seekRead = false} = {}) {
    const count = trackRead || seekRead ? 2 : 1;
    const cylinder = seekRead ? 1 : 0;
    const head = seekRead ? 1 : 0;
    const floppyGeometry = {cylinders: 1 + cylinder, heads: 1 + head, sectors: 1 + count, bytesPerSector: 512};
    const payloadOffset = chsToLba(floppyGeometry, cylinder, head, 2) * 512;
    const floppyImage = new Uint8Array(imageSize(floppyGeometry));
    const bootRequest = seekRead ? {count, cylinder, head, segment: 0x800, offset: 0} : {count};
    floppyImage.set(int13 || trackRead || seekRead ? assembleInt13BootSector(bootRequest) : [
        0xb0, 0xb7, 0xe6, 0x80, // First-sector POST
        ...floppyTransferProgram({count: 512, destination: 0x8000, interrupts: true, initialize: false,
            sector: 2, resultsAt: 0x520}),
        ...floppyBootHandoff(0x8000)
    ]);
    floppyImage.set([0x55, 0xaa], 0x1fe);
    floppyImage.set([
        0xba, 0xfb, 0x03, 0xb0, 0x03, 0xee,             // COM1 line control: 8 data bits
        0xba, 0xf8, 0x03,
        ...[...'Stage 2\r\n'].flatMap(char => [0xb0, char.charCodeAt(0), 0xee]),
        0x66, 0xa1, 0x00, count === 2 ? 0x83 : 0x81,      // Marker from the last loaded sector
        0x66, 0xa3, 0x00, 0x05, 0xe6, 0x80, 0xf4
    ], payloadOffset);
    if (count === 2) {
        floppyImage.set(Uint8Array.from({length: 512}, (_, index) => (index * 29 + 7) & 0xff), payloadOffset + 512);
    }
    floppyImage.set([0xd2, 0x42, 0x57, 0x33], payloadOffset + (count - 1) * 512 + 0x100);
    floppyImage.set([0x55, 0xaa], payloadOffset + 0x1fe);
    return {floppyImage, floppyGeometry};
}

export function createI80386DXFloppyWriteROM({count = 512, cascade = true} = {}) {
    if (!Number.isInteger(count) || count < 4 || count > 512) throw new RangeError('floppy write must cover 4–512 bytes');
    const rom = createI80386DXBootROM();
    const settings = {cascade, pic: true, interrupts: true, irqAddress: 0x300};
    rom.set([
        ...floppyTransferProgram({...settings, count: 512, destination: 0x600}),
        0x66, 0xb8, 0xd6, 0x6b, 0x34, 0x21, 0x66, 0xa3, 0x00, 0x06,
        0x66, 0xb8, 0xfe, 0xdc, 0xba, 0x98, 0x66, 0xa3, 0xfc, 0x07,
        ...floppyTransferProgram({...settings, count, destination: 0x600, initialize: false, write: true,
            sector: 2, resultsAt: 0x520}),
        ...floppyTransferProgram({...settings, count: 512, destination: 0x800, initialize: false,
            sector: 2, resultsAt: 0x530}),
        0x66, 0xa1, 0x00, 0x08, 0xe6, 0x80, 0xf4
    ], 0x100);
    rom.set([0xb0, 0x20, 0xe6, 0x20, 0xcf], 0x300); // IRQ6 handler: PIC EOI and IRET
    return rom;
}

export function createI80386DXFloppyWriteImage() {
    const {floppyImage: source, floppyGeometry} = createI80386DXFloppyDemoImage();
    const floppyImage = new Uint8Array(1024).fill(0xe5);
    floppyImage.set(source);
    return {floppyImage, floppyGeometry: {...floppyGeometry, sectors: 2}};
}

export function createI80386DXFloppyBIOSWriteImage() {
    const media = createI80386DXFloppyWriteImage();
    media.floppyImage.set(assembleInt13WriteBootSector());
    media.floppyImage.set([0x55, 0xaa], 0x1fe);
    return media;
}

export function createI80386DXCOM1EchoROM() {
    const rom = createI80386DXBootROM();
    rom.set([
        ...COM1_9600_8N1,
        0xba, 0xfa, 0x03, 0xb0, 0x01, 0xee, // FCR: enable FIFO
        0xba, 0xfd, 0x03,                   // poll: MOV DX, COM1 + 5
        0xec,                               // check: IN AL, DX
        0xa8, 0x01,                         // TEST AL, 1
        0x74, 0xfb,                         // JZ check
        0xba, 0xf8, 0x03,                   // MOV DX, COM1
        0xec,                               // IN AL, DX
        0xee,                               // OUT DX, AL
        0xeb, 0xf1                          // JMP poll
    ], 0x100);
    return rom;
}

export function createI80386DXTimerPollROM() {
    const rom = createI80386DXBootROM();
    rom.set([
        0xb0, 0x13, 0xe6, 0x20, // PIC ICW1: single, edge-triggered, ICW4 follows
        0xb0, 0x08, 0xe6, 0x21, // PIC ICW2: vector base
        0xb0, 0x01, 0xe6, 0x21, // PIC ICW4: 8086 mode and explicit EOI
        0xb0, 0x10, 0xe6, 0x43, // PIT counter 0: mode 0, low-byte access
        0xb0, 0x10, 0xe6, 0x40, // Wait sixteen timer clocks
        0xb0, 0x0c, 0xe6, 0x20, // poll: arm the PIC poll read
        0xe4, 0x20,             // IN AL,20h
        0xa8, 0x80,             // TEST AL,80h
        0x74, 0xf6,             // JZ poll
        0xe6, 0x80,             // Send the IRQ poll word to the POST latch
        0xb0, 0x20, 0xe6, 0x20, // PIC nonspecific EOI
        0xf4                    // HLT
    ], 0x100);
    return rom;
}

export function createI80386DXCOM1InterruptROM() {
    const rom = createI80386DXBootROM();
    rom.set([
        0xbc, 0x00, 0x80,                   // MOV SP,8000h
        0x66, 0xb8, 0x00, 0x02, 0x00, 0xf0, // MOV EAX,F0000200h
        0x66, 0xa3, 0x30, 0x00,             // Set vector 0Ch to F000:0200
        0xb0, 0x13, 0xe6, 0x20,             // PIC ICW1: single, edge-triggered
        0xb0, 0x08, 0xe6, 0x21,             // PIC ICW2: vector base 8
        0xb0, 0x01, 0xe6, 0x21,             // PIC ICW4: explicit EOI
        0xb0, 0xef, 0xe6, 0x21,             // Unmask IRQ4 only
        ...COM1_9600_8N1,
        0xba, 0xfa, 0x03, 0xb0, 0x01, 0xee, // FCR: enable FIFO, trigger at one byte
        0xba, 0xfc, 0x03, 0xb0, 0x08, 0xee, // MCR: OUT2 gates the board's IRQ line
        0xba, 0xf9, 0x03, 0xb0, 0x01, 0xee, // IER: enable receive-data IRQ
        0xfb, 0xf4, 0xeb, 0xfd              // STI; wait: HLT; JMP wait
    ], 0x100);
    rom.set([
        0xba, 0xfd, 0x03, 0xec,       // drain: Read LSR
        0xa8, 0x01, 0x74, 0x07,       // Finish when LSR says the FIFO is empty
        0xba, 0xf8, 0x03, 0xec, 0xee, // Read RBR and echo the byte
        0xeb, 0xf1,                   // JMP drain
        0xb0, 0x20, 0xe6, 0x20,       // PIC nonspecific EOI
        0xcf                          // IRET
    ], 0x200);
    return rom;
}

export function createI80386DXNMIROM() {
    const rom = createI80386DXBootROM();
    rom.set([
        0xbc, 0x00, 0x80,                   // MOV SP,8000h
        0x66, 0xb8, 0x00, 0x02, 0x00, 0xf0, // MOV EAX,F0000200h
        0x66, 0xa3, 0x08, 0x00,             // Set vector 2 to F000:0200
        0xfa, 0xf4, 0xeb, 0xfd              // CLI; wait: HLT; JMP wait
    ], 0x100);
    rom.set([0xb0, 0x02, 0xe6, 0x80, 0xcf], 0x200); // Report vector 2, then IRET
    return rom;
}

export function createI80386DXTimerInterruptROM() {
    const rom = createI80386DXBootROM();
    rom.set([
        0xbc, 0x00, 0x80,                   // MOV SP,8000h
        0x66, 0xb8, 0x00, 0x02, 0x00, 0xf0, // MOV EAX,F0000200h
        0x66, 0xa3, 0x20, 0x00,             // Set vector 8 to F000:0200
        0xb0, 0x13, 0xe6, 0x20,             // PIC ICW1: single, edge-triggered
        0xb0, 0x08, 0xe6, 0x21,             // PIC ICW2: vector base 8
        0xb0, 0x01, 0xe6, 0x21,             // PIC ICW4: 8086 and explicit EOI
        0xb0, 0x10, 0xe6, 0x43,             // PIT counter 0, mode 0, low byte
        0xb0, 0x10, 0xe6, 0x40,             // Wait sixteen timer clocks
        0xfb, 0xf4,                         // STI; HLT until the timer fires
        0xfa,                               // CLI after returning from handler
        0xa0, 0x00, 0x06,                   // Read the handler's RAM marker
        0xe6, 0x80, 0xf4                    // Report the marker and halt
    ], 0x100);
    rom.set([
        0xb0, 0x86, 0xa2, 0x00, 0x06, // Set the RAM marker
        0xb0, 0x20, 0xe6, 0x20,       // PIC nonspecific EOI
        0xcf                          // IRET
    ], 0x200);
    return rom;
}

/** Draws rings on the `cga` card of a board without a BIOS. */
export function createI80386DXCGARingsROM() {
    const rom = createI80386DXBootROM();
    rom.set(assembleCGARings(0x100), 0x100);
    return rom;
}

const isATAPort = address => (address & ~7) === ATA_PORT_BASE || address === ATA_PORT_BASE + ATA_CONTROL_REGISTER;

function byteIOAddress(read) {
    if (read('m_io') !== 0) return null;
    const address = readBits(ADDRESS, read);
    return address === null ? null : address * 4;
}

/** Bit 3 of a control word means nothing in modes 2 and 3, so 6 and 7 are other names for them. */
class Wired8254 extends I8254 {
    write(register, value) {
        const aliases = register === 3 && (value & 0xc0) !== 0xc0 && (value & 0x30) && (value & 0x0c) === 0x0c;
        super.write(register, aliases ? value & ~8 : value);
    }
}

function validateTimerAccess(register, write, value, {speaker, refreshTimer, native, openBus}) {
    // The timer leaves the bus alone when its control register is read.
    if (register === 3 && !write && openBus) return;
    // The read-back command names its counters in bits 1 to 3; bit 0 is reserved.
    if (register === 3 && write && !native && (value & 0xc0) === 0xc0 && !(value & (refreshTimer ? 1 : speaker ? 5 : 13))) return;
    const counter = register === 3 ? write ? value >> 6 : 3 : register;
    if (counter !== 0 && !(speaker && counter === 2) && !(refreshTimer && counter === 1)) {
        throw new CircuitFault('UNSUPPORTED_PIT_PORT',
            `wired PIT supports counter 0${speaker ? ', counter 2' : ''} and ${speaker ? 'their control words' : 'its control word'}`);
    }
    const mode = (value >> 1) & 7;
    if (register === 3 && (value & 0x30) && native && ((value & 1) || ![0, 2, 3].includes(mode))) {
        throw new CircuitFault('UNSUPPORTED_PIT_MODE', 'wired PIT supports binary modes 0, 2 and 3');
    }
}

/** System port B at 61h: the counter 2 gate, the speaker enable, the OUT2 level and the refresh toggle. */
class Wired386DXPortB {
    constructor() { this.reset(); }
    reset() { this.latch = 0; }
    write(_register, value) { this.latch = value & 0x0f; }
    // Reading has no side effect, and the board supplies the value from the nets.
    read() {}
}

const PIC_SPECIAL_NESTING = 0x10;
// Buffered mode makes SP#/EN# an output, and ICW4 then names the role which that pin gave.
const PIC_BUFFERED = 0x08;
const PIC_BUFFERED_PRIMARY = 0x04;

/** ICW1 also restores fixed priority with IR7 lowest, and clears special mask mode. */
class Wired8259 extends I8259 {
    #slaves;

    constructor(hooks, slaves = 0) {
        super(hooks);
        this.#slaves = slaves;
    }

    // Under special full nesting a slave in service blocks lower levels, but may itself ask again.
    _serviceable() {
        const nested = this.icw4 & PIC_SPECIAL_NESTING ? this.isr & this.#slaves : 0;
        if (!nested) return super._serviceable();
        const blocked = super._serviceable();
        this.isr &= ~nested;
        const level = super._serviceable();
        this.isr |= nested;
        return level >= 0 && (nested & (1 << level)) ? level : blocked;
    }

    _startInit(icw1) {
        this.lowestPriority = 7;
        this.rotateOnAutoEOI = this.pollPending = this.specialMask = false;
        super._startInit(icw1);
    }
}

function picInitialized(controller) {
    return controller.initPhase === 0 && (controller.icw4 & 0xe1) === 1;
}

/** `cascade` is ICW3 of a PIC on the two-PIC board: the primary's slave inputs or the secondary's address. */
function validatePICAccess(controller, register, write, value, {cascade = null, secondary = false} = {}) {
    if (write && register === 0 && (value & 0x10)) {
        if (value !== (cascade === null ? 0x13 : 0x11)) {
            throw new CircuitFault('UNSUPPORTED_PIC_MODE',
                `ICW1 must select ${cascade === null ? 'single' : 'cascaded'} edge-triggered PIC with ICW4`);
        }
        return;
    }
    if (write && register === 1 && controller.initPhase === 1) return;
    if (write && register === 1 && controller.initPhase === 2) {
        if (value !== cascade) throw new CircuitFault('UNSUPPORTED_PIC_MODE', 'ICW3 must match the cascade on IR2');
        return;
    }
    if (write && register === 1 && controller.initPhase === 3) {
        // The datasheet reserves automatic EOI for the primary.
        if (secondary && (value & 2)) throw new CircuitFault('UNSUPPORTED_PIC_MODE', 'the secondary PIC has no automatic EOI');
        // Special full nesting is for a primary with a slave.
        const optional = 2 | PIC_BUFFERED | PIC_BUFFERED_PRIMARY | (cascade === null || secondary ? 0 : PIC_SPECIAL_NESTING);
        if ((value & ~optional) !== 1) {
            throw new CircuitFault('UNSUPPORTED_PIC_MODE',
                `ICW4 must select 8086 mode${optional & PIC_SPECIAL_NESTING ? '' : ' without special full nesting'}`);
        }
        if (cascade !== null && (value & PIC_BUFFERED) && Boolean(value & PIC_BUFFERED_PRIMARY) === secondary) {
            throw new CircuitFault('UNSUPPORTED_PIC_MODE',
                `buffered ICW4 must name the ${secondary ? 'secondary' : 'primary'} PIC as it is wired`);
        }
        return;
    }
    if (!picInitialized(controller)) {
        throw new CircuitFault('PIC_NOT_INITIALIZED', 'complete the ICW sequence before accessing operational registers');
    }
    if (write && register === 0 && (value & 0x88) === 0x88) {
        throw new CircuitFault('UNSUPPORTED_PIC_COMMAND', 'OCW3 must leave bit 7 clear');
    }
}


export function createI80386DXMemoryBoard({
    enabled = false,
    rom,
    romLowAlias = true,
    sramBytes = 0x10000,
    netBackend = 'reference',
    cpuPackage = 'signals',
    com1 = false,
    pit = false,
    speaker = false,
    refreshTimer = false,
    onSpeaker,
    rtc = false,
    rtcSeconds,
    pic = false,
    interrupts = false,
    atPIC = false,
    nmi = false,
    atDMA = false,
    floppy = false,
    floppyBIOS = false,
    floppyImage,
    floppyGeometry,
    floppyWritable = false,
    isa8237 = atDMA || floppy,
    dma = isa8237,
    hold = dma,
    pipelining = false,
    haltCycle = false,
    npx = false,
    npxPort = npx && atPIC,
    systemServices = false,
    keyboardIRQ = false,
    resetPort = false,
    keyboard = false,
    mouse = false,
    cga = false,
    vga = false,
    extendedMemory = false,
    openBus = false,
    printer = false,
    network = false,
    adlib = false,
    onAdLib,
    soundBlaster = false,
    onSoundBlaster,
    hardDisk = null,
    editWires = wires => wires,
    checkpoint,
    nativeBusModule,
    nativeUARTModule,
    nativePITModule
} = {}) {
    if (!['signals', 'pga132'].includes(cpuPackage)) throw new RangeError('cpuPackage');
    const pga = cpuPackage === 'pga132';
    const compiled = netBackend === 'compiled';
    if (typeof interrupts !== 'boolean') throw new TypeError('interrupts');
    if (interrupts && !pic) throw new RangeError('interrupts requires the wired PIC');
    if (typeof atPIC !== 'boolean') throw new TypeError('atPIC');
    if (atPIC && !interrupts) throw new RangeError('atPIC requires CPU interrupts');
    if (typeof nmi !== 'boolean') throw new TypeError('nmi');
    if (typeof hold !== 'boolean' || typeof dma !== 'boolean') throw new TypeError('hold and dma must be boolean');
    if (typeof pipelining !== 'boolean') throw new TypeError('pipelining');
    if (pipelining && nativeBusModule !== undefined) throw new RangeError('pipelining requires the JavaScript bus');
    if (typeof haltCycle !== 'boolean') throw new TypeError('haltCycle');
    if (haltCycle && nativeBusModule !== undefined) throw new RangeError('haltCycle requires the JavaScript bus');
    if (typeof npx !== 'boolean') throw new TypeError('npx');
    if (typeof npxPort !== 'boolean') throw new TypeError('npxPort');
    if (npxPort && !(npx && atPIC)) throw new RangeError('npxPort requires npx and atPIC');
    if (npx && nativeBusModule !== undefined) throw new RangeError('npx requires the JavaScript bus');
    if (typeof resetPort !== 'boolean') throw new TypeError('resetPort');
    if (resetPort && nativeBusModule !== undefined) throw new RangeError('resetPort requires the JavaScript bus');
    if (typeof keyboard !== 'boolean') throw new TypeError('keyboard');
    if (keyboard && !(resetPort && pic)) throw new RangeError('keyboard requires resetPort and the wired PIC');
    if (typeof mouse !== 'boolean') throw new TypeError('mouse');
    if (mouse && !(keyboard && atPIC)) throw new RangeError('mouse requires keyboard and atPIC');
    if (mouse && floppyBIOS && !systemServices) throw new RangeError('mouse with floppyBIOS requires systemServices');
    if (typeof cga !== 'boolean') throw new TypeError('cga');
    if (cga && nativeBusModule !== undefined) throw new RangeError('cga requires the JavaScript bus');
    if (cga && floppyBIOS && !systemServices) throw new RangeError('cga with floppyBIOS requires systemServices');
    if (typeof vga !== 'boolean') throw new TypeError('vga');
    if (vga && cga) throw new RangeError('vga and cga answer to the same ports');
    if (vga && floppyBIOS && !systemServices) throw new RangeError('vga with floppyBIOS requires systemServices');
    if (vga && nativeBusModule !== undefined) throw new RangeError('vga requires the JavaScript bus');
    if (typeof openBus !== 'boolean') throw new TypeError('openBus');
    if (openBus && nativeBusModule !== undefined) throw new RangeError('openBus requires the JavaScript bus');
    if (typeof printer !== 'boolean') throw new TypeError('printer');
    if (printer && floppyBIOS && !systemServices) throw new RangeError('printer with floppyBIOS requires systemServices');
    if (printer && nativeBusModule !== undefined) throw new RangeError('printer requires the JavaScript bus');
    const networkCard = network === false ? null : networkSettings(network);
    if (networkCard && nativeBusModule !== undefined) throw new RangeError('network requires the JavaScript bus');
    if (networkCard?.irq > 7 && !atPIC) throw new RangeError(`network.irq ${networkCard.irq} requires atPIC`);
    if (typeof adlib !== 'boolean') throw new TypeError('adlib');
    if (adlib && nativeBusModule !== undefined) throw new RangeError('adlib requires the JavaScript bus');
    const soundCard = soundBlaster === false ? null : soundBlasterSettings(soundBlaster);
    if (soundCard && !(adlib && interrupts && isa8237)) throw new RangeError('soundBlaster requires adlib, interrupts and the wired 8237');
    if (soundCard && (soundCard.irq === networkCard?.irq || (printer && soundCard.irq === PRINTER_IRQ))) {
        throw new RangeError(`soundBlaster.irq ${soundCard.irq} is taken`);
    }
    if (onSoundBlaster !== undefined && (!soundCard || typeof onSoundBlaster !== 'function')) {
        throw new TypeError('onSoundBlaster requires the card and a function');
    }
    if (onAdLib !== undefined && (!adlib || typeof onAdLib !== 'function')) {
        throw new TypeError('onAdLib requires the adlib card and a function');
    }
    const extendedBytes = extendedBytesOf(extendedMemory);
    if (extendedMemory && sramBytes !== 0xa0000) throw new RangeError('extendedMemory requires 640 KiB of SRAM');
    if (extendedMemory && nativeBusModule !== undefined) throw new RangeError('extendedMemory requires the JavaScript bus');
    if (typeof isa8237 !== 'boolean' || typeof atDMA !== 'boolean') throw new TypeError('isa8237 and atDMA must be boolean');
    if (typeof floppy !== 'boolean' || typeof floppyWritable !== 'boolean') {
        throw new TypeError('floppy and floppyWritable must be boolean');
    }
    if (typeof floppyBIOS !== 'boolean') throw new TypeError('floppyBIOS must be boolean');
    if (floppy && !isa8237) throw new RangeError('floppy requires wired DMA channel 2');
    if (!floppy && (floppyImage !== undefined || floppyGeometry !== undefined || floppyWritable)) throw new RangeError('floppy media requires a floppy controller');
    if (atDMA && !isa8237) throw new RangeError('AT DMA cascade requires the primary 8237');
    if (dma && !hold) throw new RangeError('DMA requires HOLD/HLDA');
    if (isa8237 && !dma) throw new RangeError('8237 requires the wired DMA master');
    if (floppyBIOS && (!floppy || floppyImage === undefined || !pic || !interrupts || !romLowAlias)) {
        throw new RangeError('floppyBIOS requires mounted media, the wired PIC and interrupts, and the low ROM alias');
    }
    if (typeof systemServices !== 'boolean') throw new TypeError('systemServices');
    if (systemServices && !floppyBIOS) throw new RangeError('systemServices requires floppyBIOS');
    if (typeof keyboardIRQ !== 'boolean') throw new TypeError('keyboardIRQ');
    if (keyboardIRQ && !(floppyBIOS && com1 === true)) throw new RangeError('keyboardIRQ requires floppyBIOS and COM1');
    if (floppyBIOS && rom !== undefined) throw new RangeError('floppyBIOS supplies the ROM');
    if (typeof rtc !== 'boolean') throw new TypeError('rtc');
    if (!rtc && rtcSeconds !== undefined) throw new RangeError('rtcSeconds requires the wired clock');
    const diskGeometry = hardDisk === null ? null : hardDiskGeometry(hardDisk);
    if (hardDisk && !atPIC) throw new RangeError('hardDisk requires atPIC');
    if (hardDisk && nativeBusModule !== undefined) throw new RangeError('hardDisk requires the JavaScript bus');
    if (hardDisk && floppyBIOS && !systemServices) throw new RangeError('hardDisk with floppyBIOS requires systemServices');
    if (diskGeometry?.boot && !floppyBIOS) throw new RangeError('hardDisk.boot requires floppyBIOS');
    const serialTeletype = floppyBIOS && com1 === true;
    if (keyboard && floppyBIOS && !serialTeletype) throw new RangeError('keyboard with floppyBIOS requires COM1 for its text service');
    if (vga && floppyBIOS && !serialTeletype) throw new RangeError('vga with floppyBIOS requires COM1 for its text service');
    if (cga && floppyBIOS && !serialTeletype) throw new RangeError('cga with floppyBIOS requires COM1 for its text service');
    const diskette = floppy ? new Wired386DXFloppy(floppyImage, floppyGeometry, floppyWritable, {recalibratesFully: systemServices}) : null;
    if (rom === undefined) {
        rom = floppyBIOS
            ? createI80386DXFloppyBootROM({cascade: atDMA, int13: true, floppyGeometry: diskette.geometry, serialTeletype, sramBytes, pit, refreshTimer, rtc, atPIC, npx, npxPort, systemServices, resetPort, keyboardIRQ, keyboard, mouse, cga, vga, extendedMemory, hardDisk: diskGeometry, printer})
            : createI80386DXBootROM();
    }
    const cpuOptions = {enabled, interrupts, nmi, hold, serialTeletype, floppyBIOS, atPIC, pipelining, haltCycle, npx, npxPort, systemServices, wordPort: hardDisk ? ATA_PORT_BASE : null, nativeBusModule};
    const cpu = pga ? new I80386DXPGA(cpuOptions) : new I80386DXBootCPU(cpuOptions);
    if (!(rom instanceof Uint8Array) || rom.length !== ROM_SIZE) throw new RangeError('ROM must be a 64 KiB Uint8Array');
    if (typeof com1 !== 'boolean') throw new TypeError('com1');
    if (typeof pit !== 'boolean') throw new TypeError('pit');
    if (typeof speaker !== 'boolean') throw new TypeError('speaker');
    if (speaker && (!pit || nativePITModule)) throw new RangeError('speaker requires the wired JavaScript timer');
    if (typeof refreshTimer !== 'boolean') throw new TypeError('refreshTimer');
    if (refreshTimer && !speaker) throw new RangeError('refreshTimer requires the speaker with its port B');
    if (onSpeaker !== undefined && (!speaker || typeof onSpeaker !== 'function')) {
        throw new TypeError('onSpeaker requires the speaker and a function');
    }
    if (typeof pic !== 'boolean') throw new TypeError('pic');
    if (typeof romLowAlias !== 'boolean') throw new TypeError('romLowAlias');
    if (!['reference', 'compiled'].includes(netBackend)) throw new RangeError('netBackend');
    if (!I80386DX_SRAM_BYTES.includes(sramBytes)) throw new RangeError('SRAM must be 64, 128, 256 or 640 KiB');
    const checkpointROM = rom.slice();
    const checkpointMedia = floppyImage?.slice() ?? null;
    const ramChips = Math.ceil(sramBytes / SRAM_BANK_BYTES) * ENABLE.length;
    if (!getDevice('62256') || !getDevice('28c256')) registerBusMemory();

    const memories = new Map();
    const serialOutput = [];
    if (nativeUARTModule && !com1) throw new RangeError('native UART requires wired COM1');
    const captureTx = byte => serialOutput.push(byte);
    const uart = !com1 ? null : nativeUARTModule ?
        new NativeI80386DXUART(nativeUARTModule, captureTx) : new NS16C550({onTx: captureTx});
    // Preview read-to-clear registers before retiring the CPU transfer.
    let pitOutput = 0, pitClock = 0, pitTicks = 0, timerLevel = 0, timerPhases = 0;
    if (nativePITModule && !pit) throw new RangeError('native PIT requires the wired timer');
    // Counter 2 shares the divider and sounds the speaker through port B.
    let toneOutput = 0, toneClock = 0, speakerLevel = 0, speakerEdges = 0;
    // Each pulse of counter 1 turns the flip-flop which port B shows as bit 4. A PC refreshes its memory with them.
    let refreshOutput = 0, refreshPulses = 0, refreshClock = 0, refreshInput = 0, refreshToggle = 0;
    // Levels of counters 1 and 2 which a batch has not put on their nets.
    let timerLevelsDeferred = false;
    // Timer ticks of this batch which its counters have already had.
    let countedTicks = 0;
    const capturePIT = (channel, level) => {
        if (channel === 0) pitOutput = level;
        else if (channel === 2) toneOutput = level;
        else if (refreshTimer) {
            refreshOutput = level;
            refreshPulses += level;
        }
    };
    const timer = !pit ? null : nativePITModule ?
        new NativeI80386DXPIT(nativePITModule, capturePIT) : new Wired8254({holdMode2Low: true, onOutput: capturePIT});
    const setPITGate = !timer ? null : nativePITModule ? level => timer.setGate(level) :
        level => timer.counters[0].setGate(level);
    const tickPIT = !timer ? null : nativePITModule ? () => timer.tick() : () => timer.counters[0].advance(1);
    const tone = speaker ? timer.counters[2] : null;
    const refresh = refreshTimer ? timer.counters[1] : null;
    const portB = speaker ? new Wired386DXPortB() : null;
    const dateClock = !rtc ? null : new Wired386DXRTC({
        seconds: rtcSeconds, interrupts: atPIC, memoryKiB: sramBytes >>> 10, extendedKiB: extendedBytes >>> 10,
        disketteType: floppyBIOS ? wiredDisketteParameters(diskette.geometry).type : 0,
        equipment: (diskette ? 0x01 : 0) | (npx ? 0x02 : 0) | (cga ? 0x20 : 0), hardDisks: !hardDisk ? 0 : diskGeometry.second ? 2 : 1
    });
    const coprocessor = npx ? new Wired386DXNPX() : null;
    const coprocessorPort = npxPort ? new Wired386DXNPXPort() : null;
    const restart = resetPort ? new (keyboard ? Wired386DXKeyboardPort : Wired386DXResetPort)({gate: extendedBytes > 0, mouse}) : null;
    const a20Port = extendedMemory ? new Wired386DXA20Port() : null;
    const keyboardA20 = Boolean(restart && a20Port);
    const isA20Open = () => a20Port.open || (keyboardA20 && restart.open);
    const ata = hardDisk ? new Wired386DXATA(hardDisk) : null;
    const printerPort = printer ? new Wired386DXPrinterPort() : null;
    const paperPrinter = printer ? new WiredPrinter() : null;
    const lan = networkCard ? new Wired386DXNetwork(networkCard, () => phases) : null;
    const music = adlib ? new Wired386DXAdLib(onAdLib) : null;
    const dsp = soundCard ? new Wired386DXSoundBlaster(music, () => phases, onSoundBlaster) : null;
    let picOutputDirty = true;
    const slaves = atPIC ? 1 << SECONDARY_PIC_LEVEL : 0;
    const controller = pic ? new Wired8259({onInterrupt: () => { picOutputDirty = true; }}, slaves) : null;
    let secondaryOutputDirty = true;
    const secondary = atPIC ? new Wired8259({onInterrupt: () => { secondaryOutputDirty = true; }}) : null;
    const clockIRQ = Boolean(dateClock && secondary);
    const display = cga ? new Wired386DXCGA() : null;
    const picture = vga ? new Wired386DXVGA() : null;
    // A VGA brings its own memory for the text.
    const textMemory = (serialTeletype || cga) && !vga;
    const textBytes = cga ? CGA_MEMORY_BYTES : WIRED_TEXT_PAGE_BYTES;
    const byteDevices = [];
    if (display) byteDevices.push({id: 'cga', base: CGA_PORT_BASE, size: CGA_PORT_COUNT, core: display, peek: register => display.peek(register),
        validate: () => display.sync(phases)});
    if (picture) byteDevices.push({id: 'vga', base: VGA_PORT_BASE, size: VGA_PORT_COUNT, core: picture, peek: register => picture.peek(register),
        validate: () => picture.sync(phases)});
    if (uart) byteDevices.push({id: 'com1', base: COM1_BASE, size: 8, core: uart, peek: register => uart.peek(register)});
    if (timer) byteDevices.push({id: 'pit', base: PIT_BASE, size: 4, core: timer,
        ...(nativePITModule ? {peek: () => timer.peek()} : {preview: new I8254()}),
        validate: (register, write, value) => validateTimerAccess(register, write, value, {speaker, refreshTimer, native: !!nativePITModule, openBus}),
        silent: register => register === 3});
    if (portB) byteDevices.push({id: 'port_b', base: PORT_B_BASE, size: 4, core: portB,
        peek: () => portB.latch | (readPortTone() << 5) | (refresh ? readPortRefresh() << 4 : 0), matches: register => register === 1});
    if (restart) byteDevices.push({id: 'reset_port', base: RESET_PORT_BASE, size: 8, core: restart, peek: register => restart.peek(register),
        validate: (...args) => {
            if (keyboard) restart.sync(phases);
            restart.validate(...args);
        }, matches: register => restart.matches(register)});
    if (a20Port) byteDevices.push({id: 'a20_port', base: A20_PORT_BASE, size: 4, core: a20Port, peek: () => a20Port.peek(),
        validate: (...args) => a20Port.validate(...args), matches: register => register === A20_PORT_REGISTER});
    if (dateClock) byteDevices.push({id: 'rtc', base: RTC_BASE, size: 2, core: dateClock, peek: register => dateClock.peek(register),
        validate: (...args) => {
            dateClock.sync(phases);
            dateClock.validate(...args);
        }});
    if (controller) byteDevices.push({id: 'pic', base: PIC_BASE, size: 2, core: controller, preview: new Wired8259({}, slaves),
        validate: (register, write, value) => validatePICAccess(controller, register, write, value,
            secondary ? {cascade: 1 << SECONDARY_PIC_LEVEL} : {})});
    if (secondary) byteDevices.push({id: 'pic_secondary', base: SECONDARY_PIC_BASE, size: 2, core: secondary, preview: new Wired8259(),
        validate: (register, write, value) => validatePICAccess(secondary, register, write, value,
            {cascade: SECONDARY_PIC_LEVEL, secondary: true})});
    if (coprocessorPort) byteDevices.push({id: 'npx_port', base: NPX_PORT_BASE, size: 4, core: coprocessorPort,
        peek: () => coprocessorPort.peek(), matches: register => register <= 1});
    if (diskette) byteDevices.push({id: 'fdc', base: FDC_PORT_BASE, size: 8, core: diskette,
        peek: register => diskette.peek(register), validate: (...args) => diskette.validate(...args),
        matches: register => register === 2 || register === 4 || register === 5 || register === 7});
    if (ata) byteDevices.push({id: 'ide', base: ATA_PORT_BASE, size: ATA_PORT_SPAN, core: ata, peek: register => ata.peek(register),
        validate: (register, write, value, bytes) => {
            if (register === 0 && bytes !== 2) throw new CircuitFault('UNSUPPORTED_ATA_ACCESS', 'port 1F0h only takes words');
            ata.sync(phases);
        }, matches: register => register <= 7 || register === ATA_CONTROL_REGISTER});
    if (printer) byteDevices.push({id: 'lpt', base: PRINTER_PORT_BASE, size: 4, core: printerPort,
        peek: register => printerPort.peek(register, printerPins.status), matches: register => printerPort.matches(register)});
    if (lan) byteDevices.push({id: 'lan', base: networkCard.port, size: NETWORK_PORT_SPAN, core: lan, peek: register => lan.peek(register)});
    if (music) byteDevices.push({id: 'adlib', base: ADLIB_PORT_BASE, size: ADLIB_PORT_COUNT, peek: register => music.peek(register, phases),
        core: {read() {}, write: (register, value) => music.write(register, value, phases)}});
    if (dsp) byteDevices.push({id: 'sound_blaster', base: soundCard.port, size: SOUND_BLASTER_PORT_SPAN, core: dsp,
        peek: register => dsp.peek(register, phases), matches: isSoundBlasterRegister});
    const isaDMA = isa8237 ? new Wired386DX8237({sramBytes, extendedBytes, attached: diskette, connected: dsp ? [SOUND_BLASTER_DMA, 2] : [2]}) : null;
    const soundDMA = dsp ? new Wired386DX8237({core: isaDMA.core, channel: SOUND_BLASTER_DMA, sramBytes, extendedBytes, attached: dsp}) : null;
    if (isaDMA) {
        byteDevices.push({id: 'isa_dma', base: 0, size: 16, core: isaDMA.core, preview: isaDMA.preview,
            validate: isaDMA.validate});
        byteDevices.push({id: 'isa_dma_page', base: 0x80, size: 4, core: isaDMA.page,
            preview: isaDMA.pagePreview, validate: isaDMA.validatePage, matches: register => register !== 0});
    }
    const cascade = atDMA ? new Wired386DX8237Cascade(sramBytes, extendedBytes) : null;
    if (cascade) {
        byteDevices.push({id: 'dma_secondary', base: 0xc0, size: 32, core: cascade.port,
            preview: cascade.preview, validate: cascade.validate});
        byteDevices.push({id: 'dma_secondary_page', base: 0x88, size: 4, core: cascade.page,
            preview: cascade.pagePreview, validate: cascade.validatePage, matches: register => register !== 0});
    }
    const streams = new Map();
    if (isaDMA) streams.set(2, {model: isaDMA, controller: 'isa_dma', part: diskette ? 'fdc_dma' : 'dma_peripheral', request: 'dreq2',
        ack: 'dack2_n', tc: 'tc', handshake: {dack2_n: 1, tc: 0}});
    if (dsp) streams.set(SOUND_BLASTER_DMA, {model: soundDMA, controller: 'isa_dma', part: 'sound_blaster_dma', request: 'dreq1',
        ack: 'dack1_n', tc: 'tc1', handshake: {dack1_n: 1, tc1: 0}});
    const wordInputs = [];
    const wordOutputs = [];
    for (const [channel, model] of cascade?.words ?? []) {
        const request = `dreq${channel}`, ack = `dack${channel}_n`, tc = `tc${channel}`;
        const part = channel === 5 ? 'dma_word_peripheral' : `dma_word_peripheral_${channel}`;
        streams.set(channel, {model, controller: 'dma_secondary', part, request, ack, tc,
            handshake: {[ack]: 1, [tc]: 0}});
        wordInputs.push(request);
        wordOutputs.push(ack, tc);
    }
    let previousIRQ = 0, picLevel = 0, previousSecondaryIRQ = 0;
    // The keyboard controller's reset line joins the board's own at the CPU and the 387.
    const cpuReset = part => restart ? wire('reset_port', 'cpu_reset', part, 'reset') : wire('inputs', 'reset', part);
    const packageInputs = pga ? {...I80386DX_PGA_IDLE_INPUTS, clk2: 1} : {};
    if (interrupts) delete packageInputs.intr;
    if (nmi) delete packageInputs.nmi;
    if (hold) delete packageInputs.hold;
    if (pipelining) delete packageInputs.na_n;
    if (npx) for (const pin of NPX_STATUS) delete packageInputs[pin];
    const inputPins = ['reset', 'bs16_n', 'vcc', 'gnd', ...Object.keys(packageInputs)];
    const parts = [
        cpu.part(), create386DXMemoryDecoder({romLowAlias, sramBytes, textMemory, textBytes, extendedMemory}),
        {id: 'control', pins: ['ads_n', 'w_r', 'ram_selected', 'post_selected', 'ready_n', 'ram_we_n',
            ...(interrupts ? [...INTA_INPUTS, 'inta_n'] : haltCycle ? HALT_INPUTS : []), ...(haltCycle ? ['halt_n'] : []),
            ...(pipelining ? PIPELINE_OUTPUTS : [])],
        outputs: ['ready_n', 'ram_we_n', ...(interrupts ? ['inta_n'] : []), ...(haltCycle ? ['halt_n'] : []), ...(pipelining ? PIPELINE_OUTPUTS : [])]},
        {id: 'post', pins: DATA.slice(0, 8)},
        {id: 'inputs', pins: inputPins, outputs: inputPins}
    ];
    const wires = [
        ...DECODE_INPUTS.map(pin => extendedMemory && pin === 'a20' ? wire('a20_gate', 'a20_gated', 'decode', pin) : wire('cpu', pin, 'decode')),
        ...['ads_n', 'w_r'].map(pin => wire('cpu', pin, 'control')),
        ...['ram_selected', 'post_selected'].map(pin => wire('decode', pin, 'control')),
        wire('control', 'ready_n', 'cpu'),
        cpuReset('cpu'), wire('inputs', 'bs16_n', 'cpu'),
        ...DATA.slice(0, 8).map(pin => wire('cpu', pin, 'post'))
    ];
    if (a20Port) {
        parts.push(createA20Gate({keyboard: keyboardA20}));
        if (keyboardA20) wires.push(wire('reset_port', 'a20_keyboard', 'a20_gate'));
        wires.push(wire('cpu', 'a20', 'a20_gate'), wire('a20_port', 'a20_open', 'a20_gate'), cpuReset('a20_port'));
    }
    if (openBus) {
        parts.push({id: 'data_pullups', pins: ['common', ...DATA]});
        wires.push(wire('inputs', 'vcc', 'data_pullups', 'common'), ...DATA.map(pin => wire('cpu', pin, 'data_pullups')));
    }
    if (haltCycle) {
        parts.push({id: 'halt_probe', pins: ['in']});
        wires.push(wire('control', 'halt_n', 'halt_probe', 'in'));
        if (!interrupts) wires.push(...HALT_INPUTS.map(pin => wire('cpu', pin, 'control')));
    }
    if (nmi) {
        parts.push({id: 'nmi_switch', pins: ['out'], outputs: ['out']});
        // With a clock, bit 7 of port 70h gates the switch.
        wires.push(...(dateClock ? [wire('nmi_switch', 'out', 'rtc', 'nmi_in'), wire('rtc', 'nmi', 'cpu')] :
            [wire('nmi_switch', 'out', 'cpu', 'nmi')]));
    }
    if (npx) {
        parts.push({id: 'npx', pins: ['nps1_n', 'nps2', 'cmd0_n', 'sten', 'w_r', 'reset', ...NPX_STATUS, ...DATA],
            outputs: [...NPX_STATUS, ...DATA]});
        wires.push(wire('cpu', 'm_io', 'npx', 'nps1_n'), wire('cpu', 'a31', 'npx', 'nps2'), wire('cpu', 'a2', 'npx', 'cmd0_n'),
            wire('inputs', 'vcc', 'npx', 'sten'), wire('cpu', 'w_r', 'npx'), npxPort ? wire('npx_port', 'npx_reset', 'npx', 'reset') : cpuReset('npx'),
            ...NPX_STATUS.flatMap(pin => npxPort ?
                [wire('npx', pin, 'npx_port', `npx_${pin}`), wire('npx_port', pin, 'cpu')] : [wire('npx', pin, 'cpu')]),
            ...(npxPort ? [cpuReset('npx_port')] : []), ...DATA.map(pin => wire('cpu', pin, 'npx')));
    }
    const Bus = nativeBusModule === undefined ? I80386DXBus : NativeI80386DXBus;
    const dmaBus = dma ? new Bus({enabled, module: nativeBusModule}) : null;
    const dmaPins = dmaBus?.part().outputs.filter(pin => pin !== 'hlda') ?? [];
    const idleDMA = Object.fromEntries(dmaPins.map(pin => [pin, 'Z']));
    if (hold) {
        parts.push({id: 'hlda_probe', pins: ['in']});
        wires.push(wire('cpu', 'hlda', 'hlda_probe', 'in'));
        if (dma) {
            const grants = cascade ? ['cascade_ack_n', 'word_grant'] : ['hlda'];
            parts.push({id: 'dma', pins: [...dmaPins, 'hold_out', ...grants, 'reset', 'bs16_n', 'ready_n'],
                outputs: [...dmaPins, 'hold_out']});
            wires.push(wire('inputs', 'reset', 'dma'), wire('inputs', 'bs16_n', 'dma'),
                wire('control', 'ready_n', 'dma'), ...dmaPins.map(pin => wire('dma', pin, 'cpu')));
            if (cascade) {
                wires.push(wire('dma', 'hold_out', 'dma_secondary', 'dreq4'),
                    wire('dma_secondary', 'hold_out', 'cpu', 'hold'), wire('cpu', 'hlda', 'dma_secondary'),
                    wire('dma_secondary', 'dack4_n', 'dma', 'cascade_ack_n'),
                    wire('dma_secondary', 'word_grant', 'dma'));
            } else wires.push(wire('dma', 'hold_out', 'cpu', 'hold'), wire('cpu', 'hlda', 'dma'));
        } else {
            parts.push({id: 'hold_switch', pins: ['out'], outputs: ['out']});
            wires.push(wire('hold_switch', 'out', 'cpu', 'hold'));
        }
    }
    for (const {part, controller, request, ack, tc} of streams.values()) {
        parts.push({id: part, pins: ['dreq', ack, tc, ...DATA], outputs: ['dreq', ...DATA]});
        wires.push(wire(part, 'dreq', controller, request), wire(controller, ack, part),
            wire(controller, tc, part), ...DATA.map(pin => wire(part, pin, 'cpu')));
    }
    const eopInputs = new Map();
    if (isaDMA) eopInputs.set('primary', {part: 'dma_primary_eop', controller: 'isa_dma', asserted: false});
    if (cascade) eopInputs.set('secondary', {part: 'dma_secondary_eop', controller: 'dma_secondary', asserted: false});
    for (const {part, controller: device} of eopInputs.values()) {
        parts.push({id: part, pins: ['out_n'], outputs: ['out_n']});
        wires.push(wire(part, 'out_n', device, 'eop_n'));
    }
    const uartIRQ = Boolean(uart && controller);
    const floppyIRQ = Boolean(diskette && controller);
    const secondaryOutputs = ['hold_out', 'dack4_n', 'word_grant', ...wordOutputs];
    // A card on the AT bus sees A20 behind the gate.
    const pictureA20 = Boolean(picture && extendedMemory);
    const devicePins = {adlib: ['reset'], sound_blaster: ['reset', 'sound_irq'], vga: pictureA20 ? ['la20'] : [], dma_secondary: ['dreq4', 'hlda', 'eop_n', ...wordInputs, ...secondaryOutputs], isa_dma: ['dreq2', 'dack2_n', 'tc', 'eop_n', ...(dsp ? ['dreq1', 'dack1_n', 'tc1'] : [])], com1: uartIRQ ? ['irq'] : [], fdc: floppyIRQ ? ['irq6'] : [], pit: ['clk0', 'gate0', 'reset', 'out0', ...(speaker ? ['clk2', 'gate2', 'out2'] : []), ...(refresh ? ['clk1', 'gate1', 'out1'] : [])], port_b: ['gate2', 'speaker_data', 'out2', ...(refresh ? ['refresh'] : [])], pic: ['reset', ...PIC_IRQ, 'int', ...(interrupts ? ['inta_n'] : []), ...(secondary ? CASCADE_ADDRESS : [])],
        rtc: [...(clockIRQ ? ['irq'] : []), ...(nmi ? ['nmi_in', 'nmi'] : [])], npx_port: ['reset', ...NPX_PORT_INPUTS, ...NPX_PORT_OUTPUTS, 'npx_reset'], reset_port: ['reset', 'cpu_reset', ...(keyboard ? ['irq1'] : []), ...(mouse ? ['irq12'] : []), ...(keyboardA20 ? ['a20_keyboard'] : [])], a20_port: ['reset', 'a20_open'], ide: ['reset', 'irq14'], lpt: ['reset', ...PRINTER_DATA, ...PRINTER_CONTROL, ...PRINTER_STATUS, 'irq7'], lan: ['reset', 'lan_irq'], pic_secondary: ['reset', ...PIC_IRQ, 'int', 'inta_n', ...CASCADE_ADDRESS]};
    const deviceOutputs = {dma_secondary: secondaryOutputs, isa_dma: ['dack2_n', 'tc', ...(dsp ? ['dack1_n', 'tc1'] : [])], sound_blaster: ['sound_irq'], com1: devicePins.com1, fdc: devicePins.fdc, pit: ['out0', ...(speaker ? ['out2'] : []), ...(refresh ? ['out1'] : [])], port_b: ['gate2', 'speaker_data'], pic: ['int', ...(secondary ? CASCADE_ADDRESS : [])],
        rtc: devicePins.rtc.filter(pin => pin !== 'nmi_in'), npx_port: [...NPX_PORT_OUTPUTS, 'npx_reset'], reset_port: ['cpu_reset', ...(keyboard ? ['irq1'] : []), ...(mouse ? ['irq12'] : []), ...(keyboardA20 ? ['a20_keyboard'] : [])], a20_port: ['a20_open'], ide: ['irq14'], lpt: [...PRINTER_DATA, ...PRINTER_CONTROL, 'irq7'], lan: ['lan_irq'], pic_secondary: ['int']};
    for (const {id} of byteDevices) {
        parts.push({id, pins: [...BYTE_IO_PINS, ...(devicePins[id] ?? [])],
            outputs: [...DATA, ...(deviceOutputs[id] ?? [])]});
        wires.push(...BYTE_IO_PINS.map(pin => wire('cpu', pin, id)));
    }
    if (restart) wires.push(wire('inputs', 'reset', 'reset_port'));
    if (pictureA20) wires.push(wire('a20_gate', 'a20_gated', 'vga', 'la20'));
    if (ata) wires.push(wire('inputs', 'reset', 'ide'));
    if (lan) wires.push(wire('inputs', 'reset', 'lan'));
    if (music) wires.push(wire('inputs', 'reset', 'adlib'));
    if (dsp) wires.push(wire('inputs', 'reset', 'sound_blaster'));
    if (printer) {
        parts.push({id: 'printer', pins: [...PRINTER_DATA, ...PRINTER_CONTROL, ...PRINTER_STATUS], outputs: PRINTER_STATUS});
        wires.push(wire('inputs', 'reset', 'lpt'), ...[...PRINTER_DATA, ...PRINTER_CONTROL].map(pin => wire('lpt', pin, 'printer')),
            ...PRINTER_STATUS.map(pin => wire('printer', pin, 'lpt')));
    }
    if (timer) {
        parts.push({id: 'pit_clock', pins: ['clk'], outputs: ['clk']}, {id: 'pit_probe', pins: ['in']});
        wires.push(wire('pit_clock', 'clk', 'pit', 'clk0'), wire('inputs', 'reset', 'pit'),
            wire('inputs', 'vcc', 'pit', 'gate0'), wire('pit', 'out0', 'pit_probe', 'in'));
    }
    if (speaker) {
        parts.push({id: 'speaker', pins: ['tone', 'speaker_data']});
        wires.push(wire('pit_clock', 'clk', 'pit', 'clk2'), wire('port_b', 'gate2', 'pit'), wire('pit', 'out2', 'port_b'),
            wire('pit', 'out2', 'speaker', 'tone'), wire('port_b', 'speaker_data', 'speaker'));
    }
    if (refresh) {
        parts.push({id: 'refresh_toggle', pins: ['clk', 'q'], outputs: ['q']});
        wires.push(wire('pit_clock', 'clk', 'pit', 'clk1'), wire('inputs', 'vcc', 'pit', 'gate1'),
            wire('pit', 'out1', 'refresh_toggle', 'clk'), wire('refresh_toggle', 'q', 'port_b', 'refresh'));
    }
    if (controller) {
        parts.push({id: 'pic_probe', pins: ['in']});
        if (interrupts) wires.push(...INTA_INPUTS.map(pin => wire('cpu', pin, 'control')),
            wire('control', 'inta_n', 'pic'), wire('pic', 'int', 'cpu', 'intr'));
        wires.push(wire('inputs', 'reset', 'pic'), wire('pic', 'int', 'pic_probe', 'in'));
        for (const pin of PIC_IRQ) {
            if (pin === 'ir0' && timer) wires.push(wire('pit', 'out0', 'pic', pin));
            else if (pin === 'ir1' && keyboard) wires.push(wire('reset_port', 'irq1', 'pic', pin));
            else if (pin === 'ir6' && floppyIRQ) wires.push(wire('fdc', 'irq6', 'pic', pin));
            else if (pin === `ir${PRINTER_IRQ}` && printer) wires.push(wire('lpt', 'irq7', 'pic', pin));
            else if (pin === `ir${networkCard?.irq}`) wires.push(wire('lan', 'lan_irq', 'pic', pin));
            else if (pin === `ir${soundCard?.irq}`) wires.push(wire('sound_blaster', 'sound_irq', 'pic', pin));
            else if (pin === 'ir4' && uartIRQ) wires.push(wire('com1', 'irq', 'pic', pin));
            else if (pin === `ir${SECONDARY_PIC_LEVEL}` && secondary) wires.push(wire('pic_secondary', 'int', 'pic', pin));
            else wires.push(wire('inputs', 'gnd', 'pic', pin));
        }
        if (secondary) {
            wires.push(wire('inputs', 'reset', 'pic_secondary'), wire('control', 'inta_n', 'pic_secondary'),
                ...CASCADE_ADDRESS.map(pin => wire('pic', pin, 'pic_secondary')),
                ...PIC_IRQ.map(pin => pin === 'ir0' && clockIRQ ? wire('rtc', 'irq', 'pic_secondary', pin) :
                    pin === `ir${NPX_PORT_IRQ}` && npxPort ? wire('npx_port', 'irq13', 'pic_secondary', pin) :
                    pin === 'ir4' && mouse ? wire('reset_port', 'irq12', 'pic_secondary', pin) :
                    pin === `ir${ATA_IRQ - 8}` && ata ? wire('ide', 'irq14', 'pic_secondary', pin) :
                    pin === `ir${networkCard?.irq - 8}` ? wire('lan', 'lan_irq', 'pic_secondary', pin) :
                    wire('inputs', 'gnd', 'pic_secondary', pin)));
        }
    }
    const textChipOffset = (WIRED_TEXT_BASE & 0xffff) / ENABLE.length;
    const memoryBanks = [['ram', '62256', ramChips], ['rom', '28c256', ENABLE.length]];
    if (textMemory) memoryBanks.push(['text', '62256', ENABLE.length]);
    // One bank is on the decoder. Two go through the part which looks at A22.
    const extendedBankBytes = Math.min(extendedBytes, I80386DX_EXTENDED_BANK_BYTES);
    const extendedBanks = extendedMemory ? extendedBytes / extendedBankBytes : 0;
    const extendedChips = extendedBanks * ENABLE.length;
    const extendedSource = extendedBanks > 1 ? 'xram_bank' : 'decode';
    if (extendedMemory) memoryBanks.push(['xram', I80386DX_EXTENDED_CHIPS.get(extendedBytes), extendedChips]);
    if (extendedBanks > 1) {
        parts.push(createExtendedBankSelect());
        wires.push(wire('cpu', 'a22', 'xram_bank'),
            ...ENABLE.map((_, lane) => wire('decode', extendedSelect(lane), 'xram_bank', `lane${lane}_n`)));
    }
    const extendedAddressBits = Math.log2(extendedBankBytes / ENABLE.length);
    const extendedModel = extendedMemory ? extendedAddressBits === 20 ? createSRAM1M() : createSRAM512K() : null;
    for (const [prefix, kind, count] of memoryBanks) {
        const isROM = prefix === 'rom';
        const isText = prefix === 'text';
        const isExtended = prefix === 'xram';
        for (let chipIndex = 0; chipIndex < count; chipIndex++) {
            const lane = chipIndex & 3;
            const id = `${prefix}${chipIndex}`;
            const contents = isROM ? rom.filter((_, offset) => (offset & 3) === lane) :
                new Uint8Array(isText ? textChipOffset + textBytes / ENABLE.length : 0);
            if (isText) contents.fill(lane & 1 ? 0x07 : 0x20, textChipOffset);
            const chip = new DigitalBusMemoryAdapter({
                enabled, id, kind, model: isExtended ? extendedModel : getDevice(kind), readOnly: isROM, writeJournal: compiled, contents
            });
            memories.set(id, chip);
            parts.push(chip.part());
            wires.push(wire(isExtended ? extendedSource : 'decode', isROM ? 'rom_cs_n' : isText ? textSelect(lane) :
                isExtended ? extendedSelect(chipIndex) : ramSelect(chipIndex), id, chip.select));
            wires.push(wire('decode', isROM ? 'rom_cs_n' : 'ram_oe_n', id, 'oeb'));
            wires.push(isROM ? wire('inputs', 'vcc', id, 'web') : wire('control', 'ram_we_n', id, 'web'));
            for (const pin of ['vcc', 'gnd']) wires.push(wire('inputs', pin, id));
            if (isExtended) {
                for (let pin = 14; pin < 18; pin++) wires.push(wire('cpu', ADDRESS[pin], id, `a${pin}`));
                wires.push(wire('a20_gate', 'a20_gated', id, 'a18'));
                if (extendedAddressBits === 20) wires.push(wire('cpu', 'a21', id, 'a19'));
            } else wires.push(isROM || isText || sramBytes === 0x10000 ?
                wire('inputs', 'gnd', id, 'a14') : wire('cpu', 'a16', id, 'a14'));
            for (const [i, pin] of CHIP_ADDRESS.entries()) wires.push(wire('cpu', ADDRESS[i], id, pin));
            for (const [i, pin] of bitPins('d', 8).entries()) wires.push(wire('cpu', DATA[lane * 8 + i], id, pin));
        }
    }

    if (pipelining) {
        // The next address may be out before a cycle ends, so everything which
        // decodes one takes it from a transparent latch.
        for (const link of wires) {
            if (link.from !== 'cpu' || !LATCHED.includes(link.fromTerminal)) continue;
            link.from = 'latch';
            link.fromTerminal += '_q';
        }
        const latched = LATCHED.map(pin => `${pin}_q`);
        parts.push({id: 'latch', pins: [...LATCHED, 'le', ...latched], outputs: latched});
        wires.push(...LATCHED.map(pin => wire('cpu', pin, 'latch')),
            wire('control', 'latch_enable', 'latch', 'le'), wire('control', 'na_n', 'cpu'));
    }

    const Circuit = compiled ? CompiledDigitalCircuit : DigitalCircuit;
    const cpuTerminal = pga ? i80386DXPackagePin : signal => signal;
    const pinWires = wires.map(({from, fromTerminal, to, toTerminal}) => wire(
        from, from === 'cpu' ? cpuTerminal(fromTerminal) : fromTerminal,
        to, to === 'cpu' ? cpuTerminal(toTerminal) : toTerminal
    ));
    if (pga) {
        for (const [pin, signal] of Object.entries(I80386DX_PGA132)) {
            if (signal === 'vcc' || signal === 'vss') {
                pinWires.push(wire('inputs', signal === 'vcc' ? 'vcc' : 'gnd', 'cpu', pin));
            } else if (Object.hasOwn(packageInputs, signal)) {
                pinWires.push(wire('inputs', signal, 'cpu', pin));
            }
        }
    }
    const describeParts = () => parts.map(({id, pins}) => ({
        id,
        terminals: pins.filter(pin => !pga || id !== 'cpu' || I80386DX_PGA132[pin] !== null)
    }));
    const stockNets = compiled ? joinNets(parts, pinWires) : null;
    const authoredWires = editWires(pinWires, describeParts());
    if (!Array.isArray(authoredWires)) throw new TypeError('editWires must return an array');
    const editedWires = authoredWires.map(({from, fromTerminal, to, toTerminal}) =>
        wire(from, fromTerminal, to, toTerminal));
    if (pga) {
        for (const {from, fromTerminal, to, toTerminal} of editedWires) {
            for (const [part, pin] of [[from, fromTerminal], [to, toTerminal]]) {
                if (part === 'cpu' && I80386DX_PGA132[String(pin).toUpperCase()] === null) {
                    throw new CircuitFault('PGA_NO_CONNECT', `leave pin ${pin} unconnected`);
                }
            }
        }
    }
    if (printer) {
        // Resistors at both ends of the cable hold the lines of an open one high.
        parts.find(({id}) => id === 'lpt').pullups = PRINTER_STATUS;
        parts.find(({id}) => id === 'printer').pullups = [...PRINTER_DATA, ...PRINTER_CONTROL];
    }
    if (openBus) {
        // The resistors pull nothing up unless their common pin has the supply.
        const nets = joinNets(parts, editedWires);
        if (nets.get('data_pullups.common') === nets.get('inputs.vcc')) {
            parts.find(({id}) => id === 'data_pullups').pullups = DATA;
        }
    }
    const circuit = new Circuit({enabled, parts, wires: editedWires, compileEvaluators: compiled});
    const bindInput = (part, pin) => compiled ? circuit.bind(part).pinReader(pin) :
        () => circuit.require(part, pin);
    // The compiled board exclusively owns these output groups. Other
    // drivers can still change their shared nets while the group holds.
    const bindBusOutput = (binding, pins) => {
        if (!binding) return null;
        const drive = binding.vectorDriver(pins);
        const allPins = 2 ** pins.length - 1;
        let lastValue, lastRelease;
        return (value, release = 0) => {
            const changed = lastValue === undefined ? allPins :
                (((value ^ lastValue) & ~(release | lastRelease)) | (release ^ lastRelease)) >>> 0;
            if (changed) drive(value, release, 0, changed);
            lastValue = value;
            lastRelease = release;
            return Boolean(changed);
        };
    };
    const bindOutput = (part, pin) => {
        if (!compiled) return value => {
            circuit.drive(part, {[pin]: value});
            return true;
        };
        const drive = circuit.bind(part).pinDriver(pin);
        let lastValue;
        return value => {
            if (value === lastValue) return false;
            drive(value);
            lastValue = value;
            return true;
        };
    };
    /** Drives a part's pins when one of their levels has changed. */
    const bindLevels = (part, pins) => {
        const last = pins.map(() => undefined);
        const drivers = pins.map(pin => bindOutput(part, pin));
        return levels => {
            let changed = false;
            for (let i = 0; i < pins.length; i++) {
                if (levels[i] === last[i]) continue;
                last[i] = levels[i];
                changed = drivers[i](levels[i]) || changed;
            }
            return changed;
        };
    };
    /** Reads the memory cycle on the pins of the VGA: address, lowest lane and width, or null. */
    const bindPictureCycle = () => {
        const level = bindInput('vga', 'm_io'), gated = pictureA20 ? bindInput('vga', 'la20') : null;
        const pins = compiled ? circuit.bind('vga') : null;
        const readPin = pin => circuit.read('vga', pin);
        const address = pins ? pins.tryVectorReader(ADDRESS) : () => readBits(ADDRESS, readPin);
        const enable = pins ? pins.tryVectorReader(ENABLE) : () => readBits(ENABLE, readPin);
        return () => {
            if (level() !== 1) return null;
            const word = address(), lanes = enable();
            if (word === null || lanes === null || lanes === 15) return null;
            const lane = 31 - Math.clz32(~lanes & lanes + 1), width = 32 - Math.clz32(~lanes & 15) - lane;
            const seen = word * 4 + lane;
            return {lane, width, address: gated === null ? seen : gated() === 1 ? (seen | A20) >>> 0 : (seen & ~A20) >>> 0};
        };
    };
    const bindLevel = (part, pin) => compiled ? circuit.bind(part).levelReader(pin) :
        () => circuit.read(part, pin);
    for (const input of eopInputs.values()) input.drive = bindOutput(input.part, 'out_n');
    for (const device of byteDevices) {
        const {id} = device;
        if (compiled) {
            const pins = circuit.bind(id);
            const mode = pins.levelReader('m_io');
            const address = pins.tryVectorReader(ADDRESS);
            const enable = pins.tryVectorReader(ENABLE);
            device.readAddress = () => {
                if (mode() !== 0) return null;
                const word = address();
                return word === null ? null : word * 4;
            };
            device.readLane = () => BYTE_ENABLE_LANES.indexOf(enable());
            device.readWordEnable = () => enable() === LOW_WORD_ENABLE;
        } else {
            const readPin = pin => circuit.read(id, pin);
            device.readAddress = () => byteIOAddress(readPin);
            device.readLane = () => BYTE_ENABLE_LANES.indexOf(readBits(ENABLE, readPin));
            device.readWordEnable = () => readBits(ENABLE, readPin) === LOW_WORD_ENABLE;
        }
    }
    const readPictureCycle = picture ? bindPictureCycle() : null;
    // Authored wiring can put a device's select pins on different nets.
    // Share decoding only when the physical inputs really are identical.
    const firstByteDevice = byteDevices[0];
    const wordDevice = byteDevices.find(({core}) => core === ata);
    const shareIOSelect = compiled && byteDevices.length > 1 && byteDevices.every(({id}) =>
        IO_SELECT_PINS.every(pin => circuit.root(`${id}.${pin}`) === circuit.root(`${firstByteDevice.id}.${pin}`)));
    // Standard wiring puts every byte peripheral on the same address
    // and lane nets. Predecode its fixed register ranges once. If a
    // range overlaps, retain the ordered runtime checks for that port.
    const sharedPorts = shareIOSelect ? new Map() : null;
    if (sharedPorts) {
        for (const device of byteDevices) {
            const {base, size, matches} = device;
            for (let address = Math.ceil(base / 4) * 4; address < base + size; address += 4) {
                let lanes = sharedPorts.get(address);
                if (!lanes) sharedPorts.set(address, lanes = []);
                for (let lane = 0; lane < 4; lane++) {
                    const register = address - base + lane;
                    if (!matches || matches(register)) {
                        lanes[lane] = lanes[lane] === undefined ? {device, register, lane} : null;
                    }
                }
            }
        }
    }
    // With the standard wiring the pull-ups answer every other port below 64 KiB.
    const claimedPorts = new Set(byteDevices.flatMap(({base, size, matches}) =>
        Array.from({length: size}, (_, register) => register).filter(register => !matches || matches(register)).map(register => base + register)));
    const isNetworkPort = address => address >= networkCard.port && address < networkCard.port + NETWORK_PORT_SPAN;
    const isSoundPort = address => address >= soundCard.port && address < soundCard.port + SOUND_BLASTER_PORT_SPAN &&
        isSoundBlasterRegister(address - soundCard.port);
    const isOpenPort = address => openBus && address < 0x10000 && !claimedPorts.has(address);
    for (const stream of streams.values()) {
        const {controller: id, part, ack, tc, request} = stream;
        stream.readRequest = bindInput(id, request);
        stream.driveRequest = bindOutput(part, 'dreq');
        const drive = compiled ? bindBusOutput(circuit.bind(id), [ack, tc]) : null;
        const binding = compiled ? circuit.bind(part) : null;
        const changed = binding?.watch([ack, tc]);
        const read = binding?.read ?? (pin => circuit.read(part, pin));
        stream.driveHandshake = drive ? (ackLevel, tcLevel) => drive(ackLevel | (tcLevel << 1)) :
            (ackLevel, tcLevel) => {
                circuit.drive(id, {[ack]: ackLevel, [tc]: tcLevel});
                return true;
            };
        stream.sampleHandshake = () => {
            if (!changed || changed()) stream.handshake = {[ack]: read(ack), [tc]: read(tc)};
        };
    }
    const chips = [...memories.values()];
    // The board uses each bank's data drivers only through settlement after
    // startup or checkpoint replay. Other parts still drive the shared nets.
    const settleMemory = compiled ? createMaskedBusMemorySettlement(circuit, chips, {exclusiveDataDrivers: true}) :
        () => settleBusMemories(circuit, chips);
    const cpuPins = compiled ? circuit.bind('cpu') : null;
    // The board drives each vector before opening another phase on that bus.
    const cpuVector = {};
    const dmaVector = {};
    if (pga && cpuPins) cpu.bindPackageInputs(cpuPins, cpuPins.pinReader);
    const driveAddress = bindBusOutput(cpuPins, ADDRESS.map(cpuTerminal));
    const cpuDataPins = DATA.map(cpuTerminal);
    const driveData = bindBusOutput(cpuPins, cpuDataPins);
    const readCPUData = cpuPins?.vectorReader(cpuDataPins);
    const driveCPUControl = bindBusOutput(cpuPins, I80386DX_CONTROL_PINS.map(cpuTerminal));
    const readCPUTerminal = cpuPins?.require ?? (pin => circuit.require('cpu', pin));
    const readHLDA = hold ? bindInput('cpu', cpuTerminal('hlda')) : null;
    const hasSoleDriver = (input, driver, topology = compiled ? circuit : null) => {
        if (!topology) return false;
        const net = topology.root(input);
        return topology.root(driver) === net &&
            [...topology.outputs].every(pin => pin === driver || topology.root(pin) !== net);
    };
    const hasOnlyTerminals = (driver, allowed) => {
        const net = circuit.root(driver);
        return [...circuit.parent.keys()].every(pin => circuit.root(pin) !== net || allowed.includes(pin));
    };
    // The bus master still reads READY# on clock edges that sample it.
    // The board's extra check is needed when wiring can change the level
    // driven by the controller.
    const cpuReadyPin = cpuTerminal('ready_n');
    const readCPUReady = hasSoleDriver(`cpu.${cpuReadyPin.toLowerCase()}`, 'control.ready_n') ?
        null : bindInput('cpu', cpuReadyPin);
    const readCPUSize = bindInput('cpu', cpuTerminal('bs16_n'));
    const readDMAReady = dma && !hasSoleDriver('dma.ready_n', 'control.ready_n') ?
        bindInput('dma', 'ready_n') : null;
    // On the stock net only the bus masters consume READY#, at closing
    // edges after memory settlement. An extra wired consumer can observe
    // the release earlier, so retain the original settle for that net.
    const deferReadyRelease = !readCPUReady && !readDMAReady && hasOnlyTerminals('control.ready_n', [
        'control.ready_n', `cpu.${cpuReadyPin.toLowerCase()}`, ...(dma ? ['dma.ready_n'] : [])
    ]);
    const readDMASize = dma ? bindInput('dma', 'bs16_n') : null;
    const readWrite = bindInput('control', 'w_r');
    const readPOSTSelect = bindInput('control', 'post_selected');
    const readRAMSelect = bindInput('control', 'ram_selected');
    const readAddressStrobe = bindInput('control', 'ads_n');
    const readCascadeRequest = cascade ? bindInput('dma_secondary', 'dreq4') : null;
    // Nothing between primary arbitration and secondary HOLD can drive
    // this net when the only driver is the primary HOLD output.
    const reuseCascadeRequest = cascade && hasSoleDriver('dma_secondary.dreq4', 'dma.hold_out');
    // When no other pin sees primary HOLD, arbitration can publish its
    // final value without first driving the value from the previous job.
    const deferPrimaryHold = reuseCascadeRequest &&
        hasOnlyTerminals('dma.hold_out', ['dma.hold_out', 'dma_secondary.dreq4']);
    const readCascadeGrant = cascade ? bindInput('dma_secondary', 'hlda') : null;
    const readTimerReset = timer ? bindInput('pit', 'reset') : null;
    // The local divider sets CLK0 before its first sample, including after
    // checkpoint replay. With a sole driver the published level cannot differ.
    const readTimerClock = timer && !hasSoleDriver('pit.clk0', 'pit_clock.clk') ?
        bindInput('pit', 'clk0') : null;
    // A dedicated CLK0 net has no consumer other than the timer using
    // the divider level below. Publish it with the next circuit settle.
    const deferTimerClock = compiled && timer && !readTimerClock &&
        hasOnlyTerminals('pit_clock.clk', ['pit_clock.clk', 'pit.clk0', ...(speaker ? ['pit.clk2'] : []), ...(refresh ? ['pit.clk1'] : [])]);
    const readToneClock = speaker && !hasSoleDriver('pit.clk2', 'pit_clock.clk') ? bindInput('pit', 'clk2') : null;
    const readToneGate = speaker ? bindInput('pit', 'gate2') : null;
    const readPortTone = speaker ? bindInput('port_b', 'out2') : null;
    const readRefreshInput = refresh && !hasSoleDriver('pit.clk1', 'pit_clock.clk') ? bindInput('pit', 'clk1') : null;
    const readRefreshGate = refresh ? bindInput('pit', 'gate1') : null;
    const readRefreshClock = refresh ? bindInput('refresh_toggle', 'clk') : null;
    const readPortRefresh = refresh ? bindInput('port_b', 'refresh') : null;
    const readSpeakerTone = speaker ? bindLevel('speaker', 'tone') : null;
    const readSpeakerData = speaker ? bindLevel('speaker', 'speaker_data') : null;
    const readTimerGate = timer ? bindInput('pit', 'gate0') : null;
    const fixedTimerGate = timer && hasSoleDriver('pit.gate0', 'inputs.vcc');
    const sharedPeripheralReset = timer && controller &&
        hasSoleDriver('pit.reset', 'inputs.reset') && hasSoleDriver('pic.reset', 'inputs.reset');
    const readPICReset = controller && !sharedPeripheralReset ? bindInput('pic', 'reset') : null;
    const sharedHoldProbe = hold && compiled &&
        circuit.root(`cpu.${cpuTerminal('hlda').toLowerCase()}`) === circuit.root('hlda_probe.in');
    const readHoldProbe = hold && !sharedHoldProbe ? bindLevel('hlda_probe', 'in') : null;
    const readTimerProbe = timer ? bindLevel('pit_probe', 'in') : null;
    const readPICProbe = controller ? bindLevel('pic_probe', 'in') : null;
    const readCascadeAcknowledge = cascade && !hasSoleDriver('dma.cascade_ack_n', 'dma_secondary.dack4_n') ?
        bindLevel('dma', 'cascade_ack_n') : null;
    const dmaBinding = compiled && dma ? circuit.bind('dma') : null;
    const driveDMAAddress = bindBusOutput(dmaBinding, ADDRESS);
    const driveDMAData = bindBusOutput(dmaBinding, DATA);
    const readDMAData = dmaBinding?.vectorReader(DATA);
    const dmaControlPins = I80386DX_CONTROL_PINS.filter(pin => pin !== 'hlda');
    const driveDMAControl = bindBusOutput(dmaBinding, dmaControlPins);
    const dmaControlReleaseMask = (1 << dmaControlPins.length) - 1;
    const readDMA = dmaBinding?.require ?? (pin => circuit.require('dma', pin));
    const driveReady = bindOutput('control', 'ready_n');
    const driveNextAddress = pipelining ? bindOutput('control', 'na_n') : null;
    const driveLatchEnable = pipelining ? bindOutput('control', 'latch_enable') : null;
    // The strobe of the next cycle came while this one was still open.
    let addressIssued = false, pipelinedCycle = false;
    let releaseReady = true;
    const driveWriteEnable = bindOutput('control', 'ram_we_n');
    let writeEnableInitialized = false;
    // Every other cycle has a high or unresolved level on one of these pins
    // at the controller, which rules out INTA before the full decode.
    const readINTAControls = interrupts && compiled ?
        circuit.bind('control').tryVectorReader(['ads_n', 'lock_n', 'm_io', 'd_c', 'w_r']) : null;
    const readControl = pin => circuit.read('control', pin);
    const driveHalt = haltCycle ? bindOutput('control', 'halt_n') : null;
    const readHaltProbe = haltCycle ? bindLevel('halt_probe', 'in') : null;
    const requireControl = pin => circuit.require('control', pin);
    const driveINTA = interrupts ? bindOutput('control', 'inta_n') : null;
    const driveTimerClock = timer ? bindOutput('pit_clock', 'clk') : null;
    let drivenTimerClock;
    const driveCounterOutput = timer ? bindOutput('pit', 'out0') : null;
    const driveToneOutput = speaker ? bindOutput('pit', 'out2') : null;
    const driveRefreshOutput = refresh ? bindOutput('pit', 'out1') : null;
    const driveRefreshToggle = refresh ? bindOutput('refresh_toggle', 'q') : null;
    const driveTimerOutput = speaker ? () => {
        let changed = driveCounterOutput(pitOutput);
        if (refresh) changed = driveRefreshOutput(refreshOutput) || changed;
        return driveToneOutput(toneOutput) || changed;
    } : driveCounterOutput;
    const driveToneGate = speaker ? bindOutput('port_b', 'gate2') : null;
    const driveSpeakerData = speaker ? bindOutput('port_b', 'speaker_data') : null;
    const drivePICInterrupt = controller ? bindOutput('pic', 'int') : null;
    const driveSecondaryInterrupt = secondary ? bindOutput('pic_secondary', 'int') : null;
    const cascadeAddressPins = compiled && secondary ? bindBusOutput(circuit.bind('pic'), CASCADE_ADDRESS) : null;
    const driveCascadeAddress = cascadeAddressPins ?? (level => {
        circuit.drive('pic', bitDrives(CASCADE_ADDRESS, level));
        return true;
    });
    const readSecondaryReset = secondary ? bindInput('pic_secondary', 'reset') : null;
    const printerPins = !printer ? null : {
        reset: bindInput('lpt', 'reset'), strobe: bindInput('printer', 'strobe_n'), init: bindInput('printer', 'init_n'),
        data: PRINTER_DATA.map(pin => bindInput('printer', pin)), status: PRINTER_STATUS.map(pin => bindInput('lpt', pin)),
        ack: bindInput('lpt', 'ack_n'),
        driveData: bindLevels('lpt', PRINTER_DATA), driveControl: bindLevels('lpt', PRINTER_CONTROL),
        driveStatus: bindLevels('printer', PRINTER_STATUS), driveIRQ: bindLevels('lpt', ['irq7'])
    };
    const driveClockIRQ = clockIRQ ? bindOutput('rtc', 'irq') : null;
    const coprocessorPins = !npx ? null : {
        ...Object.fromEntries(['nps1_n', 'nps2', 'cmd0_n', 'sten', 'w_r', 'reset'].map(pin => [pin, bindInput('npx', pin)])),
        drive: Object.fromEntries(NPX_STATUS.map(pin => [pin, bindOutput('npx', pin)]))
    };
    const driveKeyboardIRQ = keyboard ? bindOutput('reset_port', 'irq1') : null;
    const driveMouseIRQ = mouse ? bindOutput('reset_port', 'irq12') : null;
    const readRestartReset = restart ? bindInput('reset_port', 'reset') : null;
    const readCPUReset = restart ? bindInput('cpu', cpuTerminal('reset')) : null;
    const driveCPUReset = restart ? bindOutput('reset_port', 'cpu_reset') : null;
    const readA20Reset = a20Port ? bindInput('a20_port', 'reset') : null;
    const driveA20Open = a20Port ? bindOutput('a20_port', 'a20_open') : null;
    const driveKeyboardA20 = keyboardA20 ? bindOutput('reset_port', 'a20_keyboard') : null;
    const readATAReset = ata ? bindInput('ide', 'reset') : null;
    const readAdLibReset = music ? bindInput('adlib', 'reset') : null;
    const readSoundReset = dsp ? bindInput('sound_blaster', 'reset') : null;
    const driveSoundIRQ = dsp ? bindOutput('sound_blaster', 'sound_irq') : null;
    const readNetworkReset = lan ? bindInput('lan', 'reset') : null;
    const driveNetworkIRQ = lan ? bindOutput('lan', 'lan_irq') : null;
    const driveATAIRQ = ata ? bindOutput('ide', 'irq14') : null;
    const coprocessorPortPins = !npxPort ? null : {
        reset: bindInput('npx_port', 'reset'),
        read: Object.fromEntries(NPX_PORT_INPUTS.map(pin => [pin, bindInput('npx_port', pin)])),
        drive: Object.fromEntries(NPX_PORT_OUTPUTS.map(pin => [pin, bindOutput('npx_port', pin)])),
        driveReset: bindOutput('npx_port', 'npx_reset')
    };
    const coprocessorPortChanged = compiled && npxPort ? circuit.bind('npx_port').watch(['reset', ...NPX_PORT_INPUTS]) : () => true;
    let resampleCoprocessorPort = true;
    const driveDMAHold = dma ? bindOutput('dma', 'hold_out') : null;
    const driveExternalHold = hold && !dma ? bindOutput('hold_switch', 'out') : null;
    const driveNMI = nmi ? bindOutput('nmi_switch', 'out') : null;
    const nmiGate = nmi && dateClock ? {read: bindInput('rtc', 'nmi_in'), drive: bindOutput('rtc', 'nmi')} : null;
    const driveCascadeHold = cascade ? bindOutput('dma_secondary', 'hold_out') : null;
    const cascadeGrantPins = compiled && cascade ?
        bindBusOutput(circuit.bind('dma_secondary'), ['dack4_n', 'word_grant']) : null;
    const driveCascadeGrant = cascadeGrantPins ? (ack, word) => cascadeGrantPins(ack | (word << 1)) :
        (ack, word) => {
            circuit.drive('dma_secondary', {dack4_n: ack, word_grant: word});
            return true;
        };
    const driveFloppyIRQ = floppyIRQ ? bindOutput('fdc', 'irq6') : null;
    const driveUARTIRQ = uartIRQ ? bindOutput('com1', 'irq') : null;
    const picInputsChanged = compiled && controller ? circuit.bind('pic').watch(PIC_IRQ) : () => true;
    const secondaryInputsChanged = compiled && secondary ? circuit.bind('pic_secondary').watch(PIC_IRQ) : () => true;
    let sampleAfterPICReset = true, sampleAfterSecondaryReset = true;
    // The secondary PIC which holds the vector for the second INTA beat, if any.
    let cascadeAddress = 0, secondaryVector = false;
    let dmaJob = null, dmaResult = null, busHeld = false, isaBusYield = 0, isaTransferGranted = false;
    let burstChannel = null;
    // Release every device data bus once, then only drivers used in the previous phase.
    const dataDriversToRelease = new Set([...byteDevices.map(({id}) => id), ...[...streams.values()].map(({part}) => part),
        ...(npx ? ['npx'] : [])]);
    const deviceDataOutputs = compiled ? new Map([...dataDriversToRelease].map(id =>
        [id, bindBusOutput(circuit.bind(id), DATA)])) : null;
    let releaseDMAPins = true;
    let drivenReset = null;
    let busPhase = 0, phases = 0, fault = null;
    let postByte = null, postWrites = 0, haltCycles = 0, haltLevel = 1;
    let intaBeat = null, wiredVector = null, holdAcknowledge = 0;
    let cascadeLines = {dreq4: 0, hold: 0, dack4_n: 1};
    let posting = false, writingRam = false;
    const dmaStreams = [...streams.values()];
    const requestsChanged = compiled && dmaStreams.length ? circuit.watchPins(dmaStreams.map(
        ({controller, request}) => [controller, request])) : () => true;
    let resampleDMARequests = true;
    const handshakesChanged = compiled && dmaStreams.length ? circuit.watchPins(dmaStreams.flatMap(
        ({part, ack, tc}) => [[part, ack], [part, tc]])) : () => true;
    // Once idle levels have been driven and sampled, a sole controller
    // cannot change them until an actual grant. Edited nets still poll.
    const pollIdleHandshakes = dmaStreams.some(({part, controller, ack, tc}) =>
        !hasSoleDriver(`${part}.${ack}`, `${controller}.${ack}`) ||
        !hasSoleDriver(`${part}.${tc}`, `${controller}.${tc}`));
    let lastHandshakeStream = null, lastTerminal = false;
    const eopSwitches = [...eopInputs.values()];
    let peripheralOutputsDirty = true;
    // The 387 can publish its own pending levels between batches. Other
    // devices still need a full phase, e.g. STROBE# -> ACK# -> PIC IR7.
    let coprocessorOutputsDirty = false;
    let sampledPITGate, sampledToneGate, sampledRefreshGate;

    // The driver transistor passes OUT2 while port B enables it.
    function sampleSpeaker() {
        const level = Number(readSpeakerTone() === 1 && readSpeakerData() === 1);
        if (level !== speakerLevel) moveSpeaker(level, phases + 1);
    }

    function moveSpeaker(level, phase) {
        speakerLevel = level;
        speakerEdges++;
        onSpeaker?.(level, phase);
    }

    function sampleRefresh() {
        const level = readRefreshClock();
        if (level === refreshClock) return;
        refreshClock = level;
        if (!level) return;
        refreshToggle ^= 1;
        if (driveRefreshToggle(refreshToggle)) circuit.settle();
    }

    /** Batches run only on the stock wires, where nothing but port B sees these levels. */
    function advanceRefresh(ticks) {
        refreshPulses = 0;
        // Whole periods of mode 2 end where they started.
        const {reload, ce, mode, bcd, gate, nullCount} = refresh;
        if (mode === 2 && ticks >= reload && reload > 2 && ce <= reload && !bcd && gate && !nullCount) {
            refreshPulses = Math.floor(ticks / reload);
            ticks %= reload;
        }
        refresh.advance(ticks);
        refreshToggle ^= refreshPulses & 1;
        refreshClock = refreshOutput;
        timerLevelsDeferred = true;
    }

    /** Take counter 2 from edge to edge. A silent program may leave it far above the range of hearing. */
    function advanceTone(ticks) {
        // The first of these ticks ends the clock which the batch or the last count left open.
        const firstTick = phases - timerPhases + (countedTicks + 1) * 2 * PIT_CLOCK_HALF_PERIOD;
        for (let done = 0; done < ticks;) {
            const before = Math.min(ticks - done, tone.ticksToEdge() - 1);
            if (before) tone.advance(before);
            done += before;
            if (done === ticks) return;
            const level = toneOutput;
            tone.advance(1);
            if (toneOutput !== level) {
                timerLevelsDeferred = true;
                if (portB.latch & 2) moveSpeaker(toneOutput, firstTick + done * 2 * PIT_CLOCK_HALF_PERIOD);
            }
            done++;
        }
    }

    /** Put the levels which a batch left on their nets. */
    function publishTimerLevels() {
        timerLevelsDeferred = false;
        const changed = driveToneOutput(toneOutput);
        if (!refresh) return changed;
        const refreshed = driveRefreshOutput(refreshOutput);
        return driveRefreshToggle(refreshToggle) || refreshed || changed;
    }

    const coprocessorLevels = () => (coprocessor.busy ? 0 : NPX_BUSY_N) | (coprocessor.error ? 0 : NPX_ERROR_N) |
        (coprocessor.requesting ? NPX_PEREQ : 0);

    function driveCoprocessor(levels) {
        const {drive} = coprocessorPins;
        let changed = drive.busy_n(Number((levels & NPX_BUSY_N) !== 0));
        changed = drive.error_n(Number((levels & NPX_ERROR_N) !== 0)) || changed;
        return drive.pereq(Number((levels & NPX_PEREQ) !== 0)) || changed;
    }

    function drivePeripheralOutputs(reset) {
        let changed = false;
        if (floppyIRQ) changed = driveFloppyIRQ(Number(diskette.irq));
        if (uartIRQ) changed = driveUARTInterrupt() || changed;
        if (clockIRQ) changed = driveClockIRQ(dateClock.interruptLevel) || changed;
        if (npx) changed = driveCoprocessor(coprocessorLevels()) || changed;
        if (portB) {
            changed = driveToneGate(portB.latch & 1) || changed;
            changed = driveSpeakerData((portB.latch >> 1) & 1) || changed;
            if (refresh) changed = driveRefreshToggle(refreshToggle) || changed;
        }
        if (a20Port) changed = driveA20Open(Number(a20Port.open)) || changed;
        if (keyboardA20) changed = driveKeyboardA20(Number(restart.open)) || changed;
        if (keyboard) changed = driveKeyboardIRQ(restart.interruptLevel) || changed;
        if (mouse) changed = driveMouseIRQ(restart.mouseInterruptLevel) || changed;
        if (ata) changed = driveATAIRQ(ata.interruptLevel) || changed;
        if (lan) {
            changed = driveNetworkIRQ(lan.interruptLevel) || changed;
            lan.lowered = false;
        }
        if (dsp) changed = driveSoundIRQ(dsp.interruptLevel) || changed;
        for (const {model, driveRequest} of dmaStreams) changed = driveRequest(Number(model.requesting)) || changed;
        for (const input of eopSwitches) {
            if (reset) input.asserted = false;
            changed = input.drive(Number(!input.asserted)) || changed;
        }
        peripheralOutputsDirty = false;
        coprocessorOutputsDirty = false;
        return changed;
    }

    /** The printer follows the port in the same phase, and IRQ7 follows the printer. */
    function settlePrinter() {
        const {reset, strobe, init, data, ack, driveData, driveControl, driveStatus, driveIRQ} = printerPins;
        if (reset() === 1) printerPort.reset();
        const byte = printerPort.data;
        const dataChanged = driveData(PRINTER_DATA.map((_, bit) => (byte >> bit) & 1));
        if (driveControl(printerPort.controlLevels) || dataChanged) circuit.settle();
        paperPrinter.sample(strobe(), init(), () => data.reduce((value, read, bit) => value | (read() === 0 ? 0 : 1 << bit), 0), phases);
        if (driveStatus(paperPrinter.statusLevels)) circuit.settle();
        if (driveIRQ([printerPort.interruptLevel(ack())])) circuit.settle();
    }

    /** The AT logic follows the 387 in the same phase, so BUSY# stays low without a gap. */
    function settleCoprocessorPort() {
        if (!coprocessorPortChanged() && !resampleCoprocessorPort) return;
        resampleCoprocessorPort = false;
        const {reset, read, drive} = coprocessorPortPins;
        if (reset() === 1) coprocessorPort.reset();
        coprocessorPort.sample(Object.fromEntries(NPX_PORT_INPUTS.map(pin => [pin, read[pin]()])));
        const {outputs} = coprocessorPort;
        let changed = false;
        for (const pin of NPX_PORT_OUTPUTS) changed = drive[pin](outputs[pin]) || changed;
        if (changed) circuit.settle();
    }

    /** The data port, which takes D0 to D15 at once. */
    function selectWordDevice() {
        if (wordDevice.readAddress() !== wordDevice.base || !wordDevice.readWordEnable()) return null;
        if (posting || writingRam) throw new CircuitFault('IO_SELECT_OVERLAP', `${wordDevice.id} and another bus target both selected`);
        return {register: 0, lane: 0, bytes: 2, device: wordDevice};
    }

    function selectByteDevice() {
        if (sharedPorts) {
            const address = firstByteDevice.readAddress();
            if (address === null) return null;
            const lanes = sharedPorts.get(address);
            if (!lanes) return null;
            const selection = lanes[firstByteDevice.readLane()];
            if (selection !== null && !posting && !writingRam) return selection ?? null;
        }
        let selected = null;
        for (const device of byteDevices) {
            const {id, base, size} = device;
            const address = device.readAddress();
            if (address === null) continue;
            const offset = address - base;
            if (offset < 0 || offset >= size) continue;
            const lane = device.readLane();
            const register = offset + lane;
            if (lane < 0 || (device.matches && !device.matches(register))) continue;
            if (selected || posting || writingRam) {
                throw new CircuitFault('IO_SELECT_OVERLAP', `${id} and another bus target both selected`);
            }
            selected = {register, lane, device};
        }
        return selected;
    }

    /** The byte lanes from the lowest on which the VGA answers in a memory cycle, or null. */
    function selectPicture() {
        const cycle = readPictureCycle();
        if (!cycle || !picture.decodes(cycle.address)) return null;
        if (posting || writingRam) throw new CircuitFault('IO_SELECT_OVERLAP', 'vga and another bus target both selected');
        return cycle;
    }

    /** The register which this cycle addresses in the 387, or null. It takes no part in byte lanes. */
    function selectCoprocessor() {
        const {nps1_n: port, nps2, sten, cmd0_n: command} = coprocessorPins;
        if (port() !== 0 || nps2() !== 1 || sten() !== 1) return null;
        return command() === 0 ? NPX_OPCODE_PORT : NPX_DATA_PORT;
    }

    function driveDeviceData(id, levels) {
        circuit.drive(id, levels);
        dataDriversToRelease.add(id);
    }

    function driveDeviceWord(id, word, release = 0) {
        deviceDataOutputs.get(id)(word, release);
        dataDriversToRelease.add(id);
    }

    function driveUARTInterrupt() {
        // The PC adapter gates IRQ with OUT2. Internal loopback leaves the
        // physical OUT2 pin inactive even when the MCR shadow bit is set.
        return driveUARTIRQ(Number(uart.irqAsserted && (uart.mcr & 0x18) === 0x08));
    }

    function publishPICInterrupt() {
        picOutputDirty = false;
        if (drivePICInterrupt(Number(controller.intActive))) circuit.settle();
    }

    function samplePIC() {
        if (secondary) sampleSecondaryPIC();
        samplePrimaryPIC();
    }

    function samplePrimaryPIC() {
        const changed = picInputsChanged();
        // Reset clears the saved pin levels, even if a physical input stays high.
        if (!changed && !sampleAfterPICReset) return;
        sampleAfterPICReset = false;
        const irq = readBits(PIC_IRQ, pin => circuit.require('pic', pin));
        const rising = irq & ~previousIRQ;
        if (picInitialized(controller) && rising) {
            for (const index of PIC_IRQ.keys()) {
                if (rising & (1 << index)) controller.setIRQ(index, 1);
            }
        }
        previousIRQ = irq;
    }

    function sampleSecondaryPIC() {
        if (secondaryInputsChanged() || sampleAfterSecondaryReset) {
            sampleAfterSecondaryReset = false;
            const irq = readBits(PIC_IRQ, pin => circuit.require('pic_secondary', pin));
            const rising = irq & ~previousSecondaryIRQ;
            if (picInitialized(secondary) && rising) {
                for (const index of PIC_IRQ.keys()) {
                    if (rising & (1 << index)) secondary.setIRQ(index, 1);
                }
            }
            previousSecondaryIRQ = irq;
        }
        if (secondaryOutputDirty) publishSecondaryInterrupt();
    }

    function publishSecondaryInterrupt() {
        secondaryOutputDirty = false;
        if (driveSecondaryInterrupt(Number(secondary.intActive))) circuit.settle();
    }

    /** An acknowledged PIC drops INT, so a further request makes a new edge. */
    function dropSecondaryInterrupt() {
        if (driveSecondaryInterrupt(0)) circuit.settle();
        samplePrimaryPIC();
        secondaryOutputDirty = true;
    }

    const secondarySelected = () => circuit.require('pic_secondary', 'inta_n') === 0 &&
        readBits(CASCADE_ADDRESS, pin => circuit.require('pic_secondary', pin)) === SECONDARY_PIC_LEVEL;

    /** The end of the first INTA beat, where the primary puts out the cascade address. */
    function acknowledgeInterrupt() {
        const cascaded = secondary !== null && controller._serviceable() === SECONDARY_PIC_LEVEL;
        const vector = controller.acknowledge();
        if (!cascaded) return vector;
        cascadeAddress = SECONDARY_PIC_LEVEL;
        if (driveCascadeAddress(cascadeAddress)) circuit.settle();
        secondaryVector = secondarySelected() && picInitialized(secondary);
        if (!secondaryVector) return vector;
        const own = secondary.acknowledge();
        dropSecondaryInterrupt();
        return own;
    }

    function driveInterruptVector() {
        // The primary leaves the bus to the PIC it has addressed.
        if (cascadeAddress && !(secondaryVector && secondarySelected())) return;
        const id = cascadeAddress ? 'pic_secondary' : 'pic';
        if (deviceDataOutputs) driveDeviceWord(id, wiredVector, 0xffffff00);
        else driveDeviceData(id, bitDrives(DATA.slice(0, 8), wiredVector));
    }

    function beginDMA(held, reset) {
        if (!dmaBus) return false;
        if (reset) {
            dmaBus.beginPhase(readDMA);
            dmaBus.endPhase(readDMA);
            return false;
        }
        if (!dmaJob) return false;
        const granted = !cascade ? readDMA('hlda') === 1 : dmaJob.channel >= 5 ?
            readDMA('word_grant') === 1 : readDMA('cascade_ack_n') === 0;
        if (!granted) return false;
        if (!held) throw new CircuitFault('DMA_GRANT_MISMATCH', 'DMA sees a grant while the CPU still owns the bus');
        if (isaDMA) isaTransferGranted = true;
        if (dmaJob.kind === 'verify') {
            // Verify drives the address and DACK# but leaves memory and I/O controls idle.
            if (dmaBinding) driveDMAAddress(dmaJob.address >>> 2, 0);
            else circuit.drive('dma', bitDrives(ADDRESS, dmaJob.address >>> 2));
            releaseDMAPins = true;
            return 'verify';
        }
        if (dmaBus.canSubmit) {
            const address = dmaJob.address + dmaJob.completed;
            const width = Math.min(dmaJob.width - dmaJob.completed, 4 - (address & 3));
            const value = (dmaJob.value >>> (8 * dmaJob.completed)) % 2 ** (8 * width);
            dmaBus.submit({kind: dmaJob.kind, address, width, value});
        }
        let dataDrive;
        if (dmaBinding) {
            const {address, data, controlValue, controlZ} = dmaBus.beginPhase(readDMA, 'vector', dmaVector);
            driveDMAAddress(address ?? 0, address === null ? 0x3fffffff : 0);
            driveDMAData(isaDMA ? 0 : data ?? 0, isaDMA || data === null ? 0xffffffff : 0);
            driveDMAControl(controlValue, controlZ);
            // ISA peripherals drive the write lanes under their own DACK#.
            dataDrive = data;
        } else {
            const {hlda: _unused, ...levels} = dmaBus.beginPhase(readDMA);
            circuit.drive('dma', isaDMA ? {...levels, ...RELEASED_DATA} : levels);
            dataDrive = levels;
        }
        releaseDMAPins = true;
        circuit.settle();
        return dataDrive;
    }

    function driveISAHandshake(dmaDrive, active, acknowledge) {
        const selected = active ? streams.get(dmaJob.channel) : undefined;
        const terminal = Boolean(selected && acknowledge && selected.model.terminalUnit);
        // Keep monitoring the peripheral ends even when these drivers are
        // unchanged: edited wiring can connect them to another output.
        let changed = false;
        if (lastHandshakeStream === null || selected !== lastHandshakeStream || terminal !== lastTerminal) {
            for (const stream of dmaStreams) {
                const granted = stream === selected;
                changed = stream.driveHandshake(Number(!granted), Number(granted && terminal)) || changed;
            }
            lastHandshakeStream = selected;
            lastTerminal = terminal;
        }
        if (changed) circuit.settle();
        if (handshakesChanged()) for (const stream of dmaStreams) stream.sampleHandshake();
        if (!selected) return;

        const {part, controller, ack, handshake} = selected;
        // An external pulse is sampled on the active cycle. Keep it pending
        // while READY# delays that cycle, then terminate after its bus receipt.
        if (circuit.require(controller, 'eop_n') === 0) dmaJob.endOfProcess = true;
        if (acknowledge && circuit.require(part, ack) !== 0) {
            throw new CircuitFault('DMA_DACK_NOT_ASSERTED', `the peripheral did not receive ${ack}`);
        }
        if (handshake[ack] === 0 && dmaJob.kind === 'memory-write') {
            const lane = (dmaJob.address & 3) * 8;
            const width = dmaJob.width * 8;
            if (deviceDataOutputs) {
                const word = selected.model.attached ? (selected.model.writeUnit << lane) >>> 0 : dmaDrive;
                const release = word === null ? 0xffffffff : ~((2 ** width - 1) << lane) >>> 0;
                driveDeviceWord(part, word ?? 0, release);
            } else {
                const pins = DATA.slice(lane, lane + width);
                const drive = selected.model.attached ? bitDrives(pins, selected.model.writeUnit) :
                    Object.fromEntries(pins.map(pin => [pin, dmaDrive[pin]]));
                driveDeviceData(part, drive);
            }
            circuit.settle();
        }
    }

    function yieldISABus() {
        // Leave a full bus state for the CPU after HLDA falls.
        isaBusYield = ISA_BUS_YIELD_PHASES;
        isaTransferGranted = false;
        burstChannel = null;
    }

    /** An open latch follows its inputs; a closed one keeps its outputs. */
    function settleAddressLatch() {
        if (circuit.require('latch', 'le') !== 1) return;
        circuit.drive('latch', Object.fromEntries(LATCHED.map(pin => [`${pin}_q`, circuit.read('latch', pin)])));
        circuit.settle();
    }

    function finishDMA(transfer) {
        const channel = dmaJob.channel;
        if (transfer.kind === 'memory-read') dmaJob.readValue += transfer.value * 256 ** dmaJob.completed;
        dmaJob.completed += transfer.width;
        if (dmaJob.completed === dmaJob.width) {
            const stream = streams.get(channel);
            if (stream) {
                const lane = (transfer.address & 3) * 8;
                const readValue = transfer.kind === 'memory-read' ?
                    readBits(DATA.slice(lane, lane + transfer.width * 8),
                        pin => circuit.require(stream.part, pin)) : undefined;
                const burst = stream.model.acknowledge(transfer, {
                    readValue, terminalCount: stream.handshake[stream.tc] === 1, endOfProcess: dmaJob.endOfProcess
                });
                peripheralOutputsDirty = true;
                if (burst) burstChannel = channel;
                else yieldISABus();
            }
            dmaResult = {...dmaJob, status: 'complete'};
            dmaJob = null;
        }
        return {...transfer, master: 'dma', ...(channel ? {channel} : {})};
    }

    function stepPhase({reset = false, holdReady = false, nmiLevel = false, holdLevel = false} = {}) {
        if (fault) throw new CircuitFault('BOARD_FAULTED', 'reconstruct the memory board after a circuit fault');
        if (typeof reset !== 'boolean' || typeof holdReady !== 'boolean' || typeof nmiLevel !== 'boolean' || typeof holdLevel !== 'boolean') {
            throw new TypeError('phase inputs must be boolean');
        }
        if (nmiLevel && !nmi) throw new RangeError('NMI input requires the wired NMI switch');
        if (holdLevel && !hold) throw new RangeError('HOLD input requires the wired HOLD switch');
        try {
            let inputsChanged = false;
            if (drivenReset !== reset) {
                circuit.drive('inputs', {...packageInputs, reset: Number(reset), bs16_n: 1, vcc: 1, gnd: 0});
                drivenReset = reset;
                if (fixedTimerGate) sampledPITGate = undefined;
                inputsChanged = true;
            }
            // READY# stays high between acknowledgements. On the first
            // phase (including after replay), re-establish the idle level.
            if (releaseReady) {
                inputsChanged = (driveReady(1) && !deferReadyRelease) || inputsChanged;
                releaseReady = false;
            }
            // A completed write pulse releases WE# before leaving this
            // phase. Initialise it once, including after checkpoint replay.
            if (!writeEnableInitialized) {
                inputsChanged = driveWriteEnable(1) || inputsChanged;
                writeEnableInitialized = true;
            }
            if (pipelining) {
                inputsChanged = driveLatchEnable(Number(reset || busPhase < 2)) || inputsChanged;
                inputsChanged = driveNextAddress(1) || inputsChanged;
            }
            if (nmi) inputsChanged = driveNMI(Number(nmiLevel && !reset)) || inputsChanged;
            if (dma) {
                if (reset) {
                    dmaResult = dmaJob ? {...dmaJob, status: 'cancelled'} : null;
                    dmaJob = null;
                    isaDMA?.reset();
                    soundDMA?.resetStream();
                    cascade?.reset();
                    resampleDMARequests = true;
                    isaBusYield = 0;
                    isaTransferGranted = false;
                    burstChannel = null;
                }
                const primaryRequestsBus = !cascade ? dmaJob || burstChannel : [1, 2].includes(dmaJob?.channel ?? burstChannel);
                if (releaseDMAPins) {
                    if (dmaBinding) {
                        driveDMAAddress(0, 0x3fffffff);
                        driveDMAData(0, 0xffffffff);
                        driveDMAControl(0, dmaControlReleaseMask);
                    } else circuit.drive('dma', idleDMA);
                    releaseDMAPins = false;
                    inputsChanged = true;
                }
                if (!deferPrimaryHold || reset || isaTransferGranted || burstChannel !== null) {
                    inputsChanged = driveDMAHold(Number(holdLevel || Boolean(primaryRequestsBus))) || inputsChanged;
                }
            } else if (hold) inputsChanged = driveExternalHold(Number(holdLevel)) || inputsChanged;
            if (uart && reset) uart.reset();
            if (diskette && reset) diskette.reset();
            if (portB && reset) portB.reset();
            if (dateClock && reset) dateClock.reset(phases);
            if (display && reset) display.reset(phases);
            if (picture && reset) picture.reset(phases);
            if (clockIRQ && dateClock.wakeAt <= phases) {
                dateClock.sync(phases);
                peripheralOutputsDirty = true;
            }
            if (npx && coprocessor.wakeAt <= phases) {
                coprocessor.sync(phases);
                coprocessorOutputsDirty = true;
            }
            if (keyboard && restart.wakeAt <= phases) {
                restart.sync(phases);
                peripheralOutputsDirty = true;
            }
            if (ata && ata.wakeAt <= phases) {
                ata.sync(phases);
                peripheralOutputsDirty = true;
            }
            if (lan && lan.wakeAt <= phases) {
                lan.sync(phases);
                peripheralOutputsDirty = true;
            }
            if (dsp && dsp.wakeAt <= phases) {
                dsp.sync(phases);
                peripheralOutputsDirty = true;
            }
            if (dataDriversToRelease.size) {
                for (const id of dataDriversToRelease) {
                    if (deviceDataOutputs) deviceDataOutputs.get(id)(0, 0xffffffff);
                    else circuit.drive(id, RELEASED_DATA);
                }
                dataDriversToRelease.clear();
                inputsChanged = true;
            }
            // Timer output edges are already driven before a phase ends.
            if (timerLevelsDeferred) inputsChanged = publishTimerLevels() || inputsChanged;
            if (timer && phases === 0) inputsChanged = driveTimerOutput(pitOutput) || inputsChanged;
            if (reset || peripheralOutputsDirty || coprocessorOutputsDirty) inputsChanged = drivePeripheralOutputs(reset) || inputsChanged;
            if (inputsChanged) circuit.settle();
            if (nmiGate && nmiGate.drive(Number(nmiGate.read() === 1 && !dateClock.nmiMasked))) circuit.settle();
            if (restart) {
                if (reset) restart.reset();
                if (reset && keyboard && driveKeyboardIRQ(0)) circuit.settle();
                if (reset && mouse && driveMouseIRQ(0)) circuit.settle();
                if (keyboardA20 && driveKeyboardA20(Number(restart.open))) circuit.settle();
                if (driveCPUReset(restart.advance(readRestartReset()))) circuit.settle();
            }
            if (a20Port && readA20Reset() === 1) {
                a20Port.reset();
                if (driveA20Open(1)) circuit.settle();
            }
            if (ata && readATAReset() === 1) {
                ata.reset(phases);
                if (driveATAIRQ(0)) circuit.settle();
            }
            if (lan && readNetworkReset() === 1) {
                lan.reset();
                if (driveNetworkIRQ(0)) circuit.settle();
            }
            if (music && readAdLibReset() === 1) music.reset(phases);
            if (dsp && readSoundReset() === 1) {
                dsp.reset(phases);
                if (drivePeripheralOutputs(reset)) circuit.settle();
            }
            if (printer) settlePrinter();
            // A CPU in reset has dropped its bus cycle.
            const cpuInReset = restart ? readCPUReset() === 1 : reset;
            if (npxPort) {
                const {reset: readReset, driveReset} = coprocessorPortPins;
                if (driveReset(coprocessorPort.advanceReset(readReset()))) circuit.settle();
            }
            if (npx && coprocessorPins.reset() === 1) {
                coprocessor.reset();
                if (drivePeripheralOutputs(reset)) circuit.settle();
            }
            if (npxPort) settleCoprocessorPort();
            // The nets are settled here. Each of the following device
            // transitions can skip a settle if it leaves its output latched.
            let sampledDreq4, primaryEligible;
            if (burstChannel !== null) {
                const {model, readRequest} = streams.get(burstChannel);
                const requestLevel = readRequest();
                model.sampleRequest(requestLevel);
                if (model.continuesGrant(requestLevel)) {
                    const transfer = model.nextTransfer({granted: true});
                    dmaJob = {...transfer, channel: burstChannel, completed: 0, readValue: 0};
                    burstChannel = null;
                } else {
                    yieldISABus();
                    if (driveDMAHold(Number(holdLevel))) circuit.settle();
                }
            } else if (isaDMA && !reset && !isaTransferGranted) {
                if (requestsChanged() || resampleDMARequests) {
                    for (const {model, readRequest} of dmaStreams) model.sampleRequest(readRequest());
                    resampleDMARequests = false;
                }
                if (!busHeld && isaBusYield) isaBusYield--;
                // Sampling, programming and terminal count maintain HRQ.
                const byteDMA = dsp && isaDMA.core.pendingChannel()?.n === SOUND_BLASTER_DMA ? soundDMA : isaDMA;
                const primary = isaBusYield === 0 && isaDMA.core.hrq ? byteDMA.nextTransfer() : null;
                if (driveDMAHold(Number(holdLevel || Boolean(primary)))) circuit.settle();
                if (cascade) {
                    sampledDreq4 = readCascadeRequest();
                    primaryEligible = cascade.request(sampledDreq4);
                }
                // AT channel 4 has priority over the secondary's own channel 5.
                const next = (!cascade || primaryEligible) && primary;
                const wordChannel = !next && isaBusYield === 0 ? cascade?.pendingWord : undefined;
                const transfer = next || wordChannel?.nextTransfer();
                dmaJob = transfer ? {...transfer, channel: next ? byteDMA.channel : wordChannel.systemChannel, completed: 0, readValue: 0} : null;
            }
            let timerReset;
            if (timer) {
                timerReset = readTimerReset();
                timerPhases = timerReset ? 0 : (timerPhases + 1) % (2 * PIT_CLOCK_HALF_PERIOD);
                const clockLevel = Number(timerPhases >= PIT_CLOCK_HALF_PERIOD);
                if (clockLevel !== drivenTimerClock) {
                    if (driveTimerClock(clockLevel) && !deferTimerClock) circuit.settle();
                    drivenTimerClock = clockLevel;
                }
                const clock = readTimerClock ? readTimerClock() : clockLevel;
                const nextRefreshInput = !refresh ? 0 : readRefreshInput ? readRefreshInput() : clockLevel;
                const nextToneClock = !speaker ? 0 : readToneClock ? readToneClock() : clockLevel;
                if (timerReset) {
                    timer.reset();
                    sampledPITGate = undefined;
                    sampledToneGate = sampledRefreshGate = undefined;
                    pitOutput = toneOutput = refreshOutput = 0;
                    pitTicks = 0;
                } else {
                    const gate = fixedTimerGate && sampledPITGate !== undefined ? sampledPITGate : readTimerGate();
                    if (gate !== sampledPITGate) {
                        setPITGate(gate);
                        sampledPITGate = gate;
                    }
                    if (pitClock === 1 && clock === 0) {
                        tickPIT();
                        pitTicks++;
                    }
                    if (speaker) {
                        const toneGate = readToneGate();
                        if (toneGate !== sampledToneGate) {
                            tone.setGate(toneGate);
                            sampledToneGate = toneGate;
                        }
                        if (toneClock === 1 && nextToneClock === 0) tone.advance(1);
                    }
                    if (refresh) {
                        const refreshGate = readRefreshGate();
                        if (refreshGate !== sampledRefreshGate) {
                            refresh.setGate(refreshGate);
                            sampledRefreshGate = refreshGate;
                        }
                        if (refreshInput === 1 && nextRefreshInput === 0) refresh.advance(1);
                    }
                }
                pitClock = clock;
                toneClock = nextToneClock;
                refreshInput = nextRefreshInput;
            }
            if (controller) {
                if (timer && driveTimerOutput(pitOutput)) circuit.settle();
                if (secondary) {
                    if (driveCascadeAddress(cascadeAddress)) circuit.settle();
                    if (readSecondaryReset()) {
                        secondary.reset();
                        previousSecondaryIRQ = 0;
                        sampleAfterSecondaryReset = true;
                        publishSecondaryInterrupt();
                    } else sampleSecondaryPIC();
                }
                if (readPICReset ? readPICReset() : timerReset) {
                    // Reset bypasses the PIC's normal INT change callback.
                    picOutputDirty ||= controller.intActive;
                    controller.reset();
                    previousIRQ = 0;
                    sampleAfterPICReset = true;
                } else samplePrimaryPIC();
                if (interrupts && picOutputDirty) publishPICInterrupt();
            }
            if (cascade) {
                const reuse = reuseCascadeRequest && sampledDreq4 !== undefined;
                const dreq4 = reuse ? sampledDreq4 : reset ? 0 : readCascadeRequest();
                cascadeLines.dreq4 = dreq4;
                const primaryHold = reuse ? primaryEligible : cascade.request(dreq4);
                cascadeLines.hold = Number(dmaJob?.channel >= 5 || primaryHold);
                if (driveCascadeHold(cascadeLines.hold)) circuit.settle();
            }
            if (cpuPins) {
                // Capture the previous levels before beginPhase reuses the
                // vector. Only changed groups need a pin-driver update.
                const {address: previousAddress, data: previousData,
                    controlValue: previousControl, controlZ: previousRelease} = cpuVector;
                const {address, data, controlValue, controlZ} = cpu.beginPhase(readCPUTerminal, 'vector', cpuVector);
                const addressChanged = address !== previousAddress &&
                    driveAddress(address ?? 0, address === null ? 0x3fffffff : 0);
                const dataChanged = data !== previousData &&
                    driveData(data ?? 0, data === null ? 0xffffffff : 0);
                const controlChanged = (controlValue !== previousControl || controlZ !== previousRelease) &&
                    driveCPUControl(controlValue, controlZ);
                if (addressChanged || dataChanged || controlChanged) circuit.settle();
            } else {
                circuit.drive('cpu', cpu.beginPhase(readCPUTerminal));
                circuit.settle();
            }
            if (cascade) {
                const granted = cascadeLines.hold && readCascadeGrant();
                const grantWord = granted && dmaJob?.channel >= 5;
                const ack = Number(!granted || grantWord);
                if (driveCascadeGrant(ack, Number(grantWord))) circuit.settle();
                cascadeLines.dack4_n = readCascadeAcknowledge ? readCascadeAcknowledge() : ack;
            }

            const held = hold && readHLDA() === 1;
            busHeld = held;
            if (hold) holdAcknowledge = readHoldProbe ? readHoldProbe() : Number(held);
            const dmaDrive = dmaBus && (dmaJob || reset) ? beginDMA(held, reset) : false;
            if (pipelining) settleAddressLatch();
            const verifyActive = dmaDrive === 'verify';
            // An active cycle can carry zero data or leave the lanes at Z.
            const dmaActive = dmaDrive !== false && !verifyActive;
            const busActive = !held || dmaActive;
            const write = busActive && readWrite() === 1;
            const nextPosting = !held && readPOSTSelect() === 1;
            // The decoder still selects memory, so D/C# has to hold back its write strobe.
            const halting = haltCycle && write && !dmaActive ? decodeI80386DXHalt(requireControl) : null;
            const nextWritingRam = write && !halting && readRAMSelect() === 1;
            posting = nextPosting;
            writingRam = nextWritingRam;
            if (cpuInReset || !busActive) busPhase = 0;
            else if (busPhase || addressIssued || readAddressStrobe() === 0) busPhase++;
            if (busPhase < 2) {
                pipelinedCycle = addressIssued && busPhase === 1;
                addressIssued = false;
            }
            // Memory which needs a wait state meets an early address without one.
            const cyclePhases = pipelining && !pipelinedCycle ? PIPELINE_START_PHASES : MEMORY_CYCLE_PHASES;
            const acknowledge = !holdReady && busPhase >= cyclePhases && busPhase % 2 === 0;
            let verifyComplete = false;
            if (verifyActive) {
                dmaJob.verifyPhases = (dmaJob.verifyPhases ?? 0) + 1;
                // The 8237 ignores READY during verify.
                verifyComplete = dmaJob.verifyPhases === 4;
            }
            if (isaDMA) {
                const active = verifyActive || (dmaActive && busPhase !== 0);
                if (active || lastHandshakeStream !== undefined || pollIdleHandshakes) {
                    driveISAHandshake(dmaDrive, active, acknowledge || verifyComplete);
                }
            }
            if (interrupts) {
                if (reset) {
                    intaBeat = null;
                    wiredVector = null;
                    cascadeAddress = 0;
                    secondaryVector = false;
                } else if (!dmaActive && busPhase === 1) {
                    intaBeat = readINTAControls && readINTAControls() !== 0 ? null :
                        decodeI80386DXInterruptAcknowledge(readControl);
                }
                if (driveINTA(Number(intaBeat === null))) circuit.settle();
                if (intaBeat === 2 && circuit.require('pic', 'inta_n') === 0) {
                    if (wiredVector === null) throw new CircuitFault('INTA_ORDER', 'second INTA requires the first acknowledgement');
                    driveInterruptVector();
                }
            }
            if (pipelining && !dmaActive && intaBeat === null && busPhase >= (pipelinedCycle ? 1 : 3) &&
                driveNextAddress(0)) circuit.settle();
            if (acknowledge) {
                driveReady(0);
                releaseReady = true;
            }
            haltLevel = Number(halting === null);
            if (haltCycle && driveHalt(haltLevel)) circuit.settle();
            settleMemory();
            const readReady = dmaActive ? readDMAReady : readCPUReady;
            if (readReady && readReady() !== Number(!acknowledge)) {
                throw new CircuitFault('READY_MISMATCH', 'controller and bus master disagree on READY#');
            }
            if (acknowledge && dmaActive && (readRAMSelect() !== 1 ||
                write !== (dmaJob.kind === 'memory-write'))) {
                throw new CircuitFault('DMA_SRAM_SELECT', 'DMA requests require the selected SRAM and matching direction');
            }

            let nextPost = null;
            let deviceAccess = null, deviceByte = null, numericPort = null, numericWord = null, pictureAccess = null, pictureWord = 0;
            if (acknowledge && intaBeat === null) {
                const size = dmaActive ? readDMASize() : readCPUSize();
                if (size !== 1) {
                    throw new CircuitFault('UNSUPPORTED_INPUT', 'this memory board only has 32-bit banks');
                }
                deviceAccess = (wordDevice && selectWordDevice()) || selectByteDevice();
                numericPort = npx ? selectCoprocessor() : null;
                pictureAccess = picture ? selectPicture() : null;
                if (numericPort !== null) {
                    if (deviceAccess || posting || writingRam) {
                        throw new CircuitFault('IO_SELECT_OVERLAP', 'npx and another bus target both selected');
                    }
                    if (coprocessorPins.w_r() !== Number(write)) {
                        throw new CircuitFault('NPX_DIRECTION_MISMATCH', 'npx and CPU disagree on W/R#');
                    }
                    if (write) numericWord = readBits(DATA, pin => circuit.require('npx', pin)) >>> 0;
                    else {
                        const word = coprocessor.peek(numericPort);
                        if (deviceDataOutputs) driveDeviceWord('npx', word);
                        else driveDeviceData('npx', bitDrives(DATA, word));
                        circuit.settle();
                    }
                } else if (deviceAccess) {
                    const {register, lane, bytes = 1, device: {id, core, peek, preview, validate, silent}} = deviceAccess;
                    if (circuit.require(id, 'w_r') !== Number(write)) {
                        throw new CircuitFault(`${id.toUpperCase()}_DIRECTION_MISMATCH`, `${id} and CPU disagree on W/R#`);
                    }
                    if (write) deviceByte = readBits(DATA.slice(lane * 8, (lane + bytes) * 8),
                        pin => circuit.require(id, pin));
                    validate?.(register, write, deviceByte, bytes);
                    if (!write && !silent?.(register)) {
                        if (!peek) preview.setState(core.getState());
                        const value = peek ? peek(register) : preview.read(register);
                        const word = (value * 256 ** lane) >>> 0;
                        if (deviceDataOutputs) driveDeviceWord(id, word);
                        else driveDeviceData(id, bitDrives(DATA, word));
                        circuit.settle();
                    }
                } else if (pictureAccess) {
                    const {address, lane, width} = pictureAccess;
                    if (circuit.require('vga', 'w_r') !== Number(write)) {
                        throw new CircuitFault('VGA_DIRECTION_MISMATCH', 'vga and CPU disagree on W/R#');
                    }
                    if (write) pictureWord = readBits(DATA.slice(lane * 8, (lane + width) * 8), pin => circuit.require('vga', pin)) >>> 0;
                    else {
                        const word = (picture.readMemory(address, width) * 256 ** lane) >>> 0;
                        if (deviceDataOutputs) driveDeviceWord('vga', word);
                        else driveDeviceData('vga', bitDrives(DATA, word));
                        circuit.settle();
                    }
                } else if (posting) nextPost = readBits(DATA.slice(0, 8), pin => circuit.require('post', pin));
                else if (writingRam) {
                    driveWriteEnable(0);
                    settleMemory();
                    driveWriteEnable(1);
                    settleMemory();
                } else if (write && !halting && !openBus) throw new CircuitFault('UNMAPPED_CYCLE', 'no wired write target selected');
            }

            if (acknowledge && intaBeat !== null && circuit.require('pic', 'inta_n') !== 0) {
                throw new CircuitFault('INTA_NOT_WIRED', 'the PIC did not receive INTA#');
            }
            const cpuTransfer = cpu.endPhase(readCPUTerminal, readCPUData);
            const completed = dmaActive ? dmaBus.endPhase(readDMA, readDMAData) : cpuTransfer;
            if ((dmaActive && cpuTransfer) || Boolean(completed) !== acknowledge) {
                throw new CircuitFault('BUS_PHASE_MISMATCH', 'controller and bus master disagree on completion');
            }
            if (acknowledge) {
                if (completed.kind === 'interrupt-acknowledge' ? completed.beat !== intaBeat : intaBeat !== null) {
                    throw new CircuitFault('INTA_MISMATCH', 'controller and CPU disagree on the acknowledge cycle');
                }
                if (intaBeat === 1) wiredVector = acknowledgeInterrupt();
                if (intaBeat === 2) {
                    wiredVector = null;
                    cascadeAddress = 0;
                    secondaryVector = false;
                }
                intaBeat = null;
                busPhase = 0;
                addressIssued = pipelining && !dmaActive && readAddressStrobe() === 0;
                if (halting && readHaltProbe() === 0) haltCycles++;
                if (completed.kind === 'memory-write') directMemory?.noteWrite(completed.address, completed.width);
            }
            if (deviceAccess) {
                const {register, device: {core, peek, preview}} = deviceAccess;
                if (write) {
                    core.write(register, deviceByte);
                    // Master-clear can erase a sampled DREQ while the wire
                    // remains asserted. Recheck after programming a DMA port.
                    if (core === isaDMA?.core || core === cascade?.port) resampleDMARequests = true;
                } else if (peek) core.read(register);
                else {
                    const polled = core === secondary && core.pollPending;
                    core.setState(preview.getState());
                    // A previewed PIC poll can acknowledge an interrupt.
                    // Installing its state bypasses the INT change callback.
                    if (core === controller) picOutputDirty = true;
                    if (polled) dropSecondaryInterrupt();
                }
                if (core === diskette || (ata && core === ata) || (a20Port && core === a20Port) || ((keyboardA20 || keyboard) && core === restart) || (portB && core === portB) || (clockIRQ && core === dateClock) || (printer && core === printerPort) || (lan && core === lan) || (dsp && core === dsp)) peripheralOutputsDirty = true;
                if (npxPort && core === coprocessorPort) resampleCoprocessorPort = true;
            }
            if (pictureAccess && write) picture.writeMemory(pictureAccess.address, pictureAccess.width, pictureWord);
            if (numericPort !== null) {
                if (write) coprocessor.write(numericPort, numericWord, phases);
                else coprocessor.read(numericPort);
                coprocessorOutputsDirty = true;
            }
            if (timer) {
                // With a PIC, the timer's clock and gate effects were
                // driven before sampling its IRQ. Only a PIT register
                // access can change OUT again before the end of the phase.
                if ((!controller || deviceAccess?.device.core === timer) && driveTimerOutput(pitOutput)) circuit.settle();
                timerLevel = readTimerProbe();
            }
            if (speaker) sampleSpeaker();
            if (refresh) sampleRefresh();
            if (controller) {
                const accessed = deviceAccess?.device.core;
                if (uartIRQ && accessed === uart) {
                    driveUARTInterrupt();
                    circuit.settle();
                    samplePIC();
                } else if ((timer && write && accessed === timer) || (secondary && secondaryOutputDirty)) samplePIC();
                if (picOutputDirty) publishPICInterrupt();
                picLevel = readPICProbe();
            }
            if (nextPost !== null) {
                postByte = nextPost;
                postWrites++;
            }
            phases++;
            if (verifyComplete) {
                const {kind, address, width} = dmaJob;
                return finishDMA({kind, address, width, waits: 0});
            }
            return dmaActive && completed ? finishDMA(completed) : completed;
        } catch (error) {
            fault = {code: error.code ?? 'ERROR', message: error.message};
            throw error;
        }
    }

    // On the board's own nets the decoder, controller and memory banks give an
    // unwaited memory cycle a fixed result: four phases, one word, no device
    // access except those which move no interrupt or DMA request: COM1 line-status
    // polls and sent bytes, floppy command and result bytes, DMA channel setup,
    // 387 transfers without an error, timer counts, disk status,
    // CGA registers, clock bytes, the keyboard controller's status, POST codes, and
    // PIC masks and EOIs without a request. An interrupt acknowledge is as regular.
    // Batches carry out such cycles directly and publish the closing levels of the last one.
    // Authored wires may form those nets in any order, permute a memory chip's
    // address or data lines, or move a PIC request. Any other change keeps
    // every phase on the nets.
    const memoryMap = compiled && !pipelining && (!hold || dma) && nativeBusModule === undefined &&
        nativePITModule === undefined && nativeUARTModule === undefined ? recoverMemoryMap({
            nets: circuit.parent, stock: stockNets,
            memories: [...memories].map(([id, chip]) => ({
                id, readOnly: chip.kind === '28c256', addressPins: chip.addressPins
            })),
            banks: [
                {bank: 'ram', readOnly: false, count: ramChips, addressBits: sramBytes === 0x10000 ? 14 : 15,
                    selects: Array.from({length: ramChips}, (_, chip) => `decode.${ramSelect(chip)}`)},
                {bank: 'rom', readOnly: true, count: ENABLE.length, addressBits: 14, selects: ['decode.rom_cs_n']},
                ...(textMemory ? [{bank: 'text', readOnly: false, count: ENABLE.length, addressBits: 14,
                    selects: ENABLE.map((_, lane) => `decode.${textSelect(lane)}`)}] : []),
                ...(extendedMemory ? [{bank: 'xram', readOnly: false, count: extendedChips, addressBits: extendedAddressBits,
                    selects: Array.from({length: extendedChips}, (_, chip) => `${extendedSource}.${extendedSelect(chip)}`)}] : [])
            ],
            address: [...ADDRESS.slice(0, extendedMemory ? 18 : 15).map(pin => `cpu.${cpuTerminal(pin).toLowerCase()}`),
                ...(extendedMemory ? ['a20_gate.a20_gated'] : []),
                ...(extendedAddressBits === 20 ? [`cpu.${cpuTerminal('a21').toLowerCase()}`] : [])],
            data: DATA.map(pin => `cpu.${cpuTerminal(pin).toLowerCase()}`),
            requests: [...(controller ? ['pic'] : []), ...(secondary ? ['pic_secondary'] : [])].flatMap(id =>
                PIC_IRQ.map(pin => `${id}.${pin}`)),
            requestSources: ['inputs.gnd', 'inputs.vcc', ...(timer ? ['pit.out0'] : []),
                ...(uartIRQ ? ['com1.irq'] : []), ...(keyboard ? ['reset_port.irq1'] : []), ...(mouse ? ['reset_port.irq12'] : []), ...(floppyIRQ ? ['fdc.irq6'] : []),
                ...(secondary ? ['pic_secondary.int'] : []), ...(clockIRQ ? ['rtc.irq'] : []),
                ...(npxPort ? ['npx_port.irq13'] : []), ...(ata ? ['ide.irq14'] : []), ...(printer ? ['lpt.irq7'] : []), ...(lan ? ['lan.lan_irq'] : []), ...(dsp ? ['sound_blaster.sound_irq'] : [])],
            powerHigh: 'inputs.vcc', powerLow: 'inputs.gnd',
            outputEnable: 'decode.ram_oe_n', writeEnable: 'control.ram_we_n'
        }) : null;
    const directMemory = memoryMap ? createDirectMemory() : null;
    const readCPUHold = directMemory && hold ? bindInput('cpu', cpuTerminal('hold')) : null;
    const readCPUInterrupt = directMemory && interrupts ? bindInput('cpu', cpuTerminal('intr')) : null;

    function createDirectMemory() {
        const lanes = bank => memoryMap[bank].map(({id}) => memories.get(id));
        const ram = lanes('ram'), romChips = lanes('rom');
        const text = textMemory ? lanes('text') : null;
        const extended = extendedMemory ? lanes('xram') : null;
        // A chip with permuted lines gets a copy of its bytes in address order.
        // The chip keeps the bits as wired; writes reach both.
        const permuted = Object.entries(memoryMap).flatMap(([bank, places]) => places.flatMap(({id, order}, index) =>
            order ? [{bank, index, order, chip: memories.get(id), bytes: new Uint8Array(order.offsets.length)}] : []));
        const inAddressOrder = new Map(permuted.map(entry => [entry.chip, entry]));
        const copyFromChip = ({chip: {state: {mem}}, order: {offsets, load}, bytes}) => {
            for (let i = 0; i < bytes.length; i++) bytes[i] = load[mem[offsets[i]]];
        };
        // Each byte lane's array. A restored chip may replace its array.
        const ramCells = ram.map(() => null), romCells = romChips.map(() => null), textCells = ENABLE.map(() => null);
        const extendedCells = Array.from({length: extendedChips}, () => null);
        const models = [...new Map(chips.map(chip => [chip.model, chip])).values()];
        const isROM = address => address >= 0xffff0000 || (romLowAlias && address >= 0xf0000 && address < 0x100000);
        const isText = address => text !== null && address >= WIRED_TEXT_BASE &&
            address < WIRED_TEXT_BASE + textBytes;
        const isExtended = address => extended !== null && address >= I80386DX_EXTENDED_BASE &&
            address < I80386DX_EXTENDED_BASE + extendedBytes;
        // A write to an address without memory is dropped on an open bus.
        const takesWrite = address => address < sramBytes || isText(address) || isExtended(address);
        const reachesChips = address => takesWrite(isGated(address) ? behindGate(address) : address);
        const isPicture = address => picture !== null && picture.decodes(address);
        const dropsWrite = address => openBus && !takesWrite(address) && !isPicture(address) && !isROM(address);
        const extendedOffset = address => (address & (extendedBankBytes - 1)) >>> 2;
        const extendedLane = address => ((address & (extendedBytes - 1)) >>> EXTENDED_BANK_SHIFT) * ENABLE.length + (address & 3);
        // Only an access from outside the batches moves the gate. A closed one hides A20 from all memory.
        let gateClosed = false;
        const isGated = address => gateClosed && (address & A20) !== 0;
        const behindGate = address => (address & ~A20) >>> 0;
        const ramLane = address => (address >>> 17) * ENABLE.length + (address & 3);
        const gather = (data, lane, offset, width) => {
            let value = data[lane][offset];
            for (let shift = 8; shift < width * 8; shift += 8) value |= data[++lane][offset] << shift;
            return value >>> 0;
        };
        // A write gives its 16-byte line a new stamp. Every bank counts its writes,
        // so one from outside the board shows, and the next batch renews them all.
        const stamps = new Int32Array(STAMP_LINES);
        let stamp = 0, knownWrites = -1;
        // Only the general fetch path caches instructions in CGA RAM. Ordinary
        // screen writes must not evict unrelated code with the same stamp index.
        let fetchedText = false;
        const stampWrite = address => {
            stamps[stampOf(address)] = ++stamp;
            // An instruction may start in the line before.
            stamps[stampOf(address - 8)] = stamp;
        };
        // The counters with a wired clock.
        const counterAt = index => !timer || index === 3 ? null :
            index === 0 ? timer.counters[0] : index === 1 ? refresh : tone;
        const interruptController = address => (address & ~1) === PIC_BASE ? controller :
            (address & ~1) === SECONDARY_PIC_BASE ? secondary : null;
        const direct = {
            ramBytes: sramBytes,
            decoded: createDecodedInstructions(),
            fetched: createFetchedInstructions(),
            stamps,
            completed: 0,
            // The batch began in this phase, moved on by every wait for the 387, and ends at this count.
            startedAt: 0,
            limit: 0,
            // The phase which the batch may not pass, and whether the CPU sees an interrupt request.
            endsAt: 0,
            interruptRaised: false,
            // The count at which the CPU last waited for the 387, and the phases of that wait.
            waitedAt: 0,
            waited: 0,
            // The count after the last access to the 387, and the levels which it found.
            numericAt: 0,
            numericLevels: 0,
            // The count at which the last locked sequence ended.
            lockedAt: 0,
            wrote: false,
            // A byte sent by COM1 ends the batch while `pauseOnSend` is set.
            pauseOnSend: false,
            paused: false,
            memoryOnly: false,
            last: {kind: null, address: 0, width: 0, value: 0},
            // The last write which left nothing in the board's chips to read back.
            sentTo: -1,
            sentValue: 0,
            begin() {
                this.completed = this.lockedAt = this.numericAt = this.waitedAt = 0;
                this.startedAt = phases;
                this.wrote = false;
                this.paused = false;
                let writes = 0, replaced = false;
                for (const chip of chips) writes += chip.writes;
                for (let i = 0; i < ram.length; i++) {
                    replaced ||= ramCells[i] !== ram[i].state.mem;
                    ramCells[i] = ram[i].state.mem;
                }
                for (let i = 0; i < ENABLE.length; i++) {
                    replaced ||= romCells[i] !== romChips[i].state.mem;
                    romCells[i] = romChips[i].state.mem;
                    if (text) {
                        replaced ||= textCells[i] !== text[i].state.mem;
                        textCells[i] = text[i].state.mem;
                    }
                }
                for (let i = 0; i < extendedChips; i++) {
                    replaced ||= extendedCells[i] !== extended[i].state.mem;
                    extendedCells[i] = extended[i].state.mem;
                }
                if (a20Port && gateClosed === isA20Open()) {
                    gateClosed = !gateClosed;
                    replaced = true;
                }
                if (stamp > 0x3fffffff) {
                    // Start again well before a stamp could wrap and repeat.
                    stamp = 0;
                    this.decoded = createDecodedInstructions();
                    this.fetched = createFetchedInstructions();
                    replaced = true;
                }
                if (replaced || writes !== knownWrites) {
                    stamps.fill(++stamp);
                    fetchedText = false;
                }
                knownWrites = writes;
            },
            // The nets have carried this write to the banks.
            noteWrite(address, width) {
                if (!reachesChips(address)) return;
                stampWrite(address);
                knownWrites += width;
            },
            read(address, width) {
                if (address < sramBytes) return gather(ramCells, ramLane(address), (address & (SRAM_BANK_BYTES - 1)) >>> 2, width);
                if (isGated(address)) return this.read(behindGate(address), width);
                if (isROM(address)) return gather(romCells, address & 3, (address & 0xffff) >>> 2, width);
                if (isText(address)) return gather(textCells, address & 3, (address & 0xffff) >>> 2, width);
                if (isExtended(address)) return gather(extendedCells, extendedLane(address), extendedOffset(address), width);
                if (isPicture(address)) return picture.readMemory(address, width);
                // No bank is selected, and the recovered map has every resistor in place.
                return openBus ? 2 ** (width * 8) - 1 : -1;
            },
            // Reading the VGA loads its latches, so code there goes over the nets byte by byte.
            readCode(address) {
                if (text && !fetchedText && isText(isGated(address) ? behindGate(address) : address)) fetchedText = true;
                return this.answersFromPicture(address) ? -1 : this.read(address, 1);
            },
            answersFromPicture: address => isPicture(isGated(address) ? behindGate(address) : address),
            // The value which the last transfer of a batch left on the bus.
            readBack(kind, address, width) {
                if (kind === 'memory-write' && address === this.sentTo) return this.sentValue % 2 ** (width * 8);
                return this.read(address, width);
            },
            // Four code bytes from one region, or -1 where they are not that simple.
            peekCode(address) {
                let cells, lane = address & 3, offset;
                if (address + 3 < sramBytes) {
                    cells = ramCells;
                    lane = ramLane(address);
                    offset = (address & (SRAM_BANK_BYTES - 1)) >>> 2;
                    // The four chips of a bank do not reach past its end.
                    if ((address & (SRAM_BANK_BYTES - 1)) + 3 >= SRAM_BANK_BYTES) return -1;
                } else if (isGated(address)) return this.peekCode(behindGate(address));
                else if (address + 3 <= 0xffffffff && isROM(address) && isROM(address + 3)) {
                    cells = romCells;
                    offset = (address & 0xffff) >>> 2;
                } else if (isExtended(address) && isExtended(address + 3)) {
                    cells = extendedCells;
                    lane = extendedLane(address);
                    offset = extendedOffset(address);
                    if ((address & (extendedBankBytes - 1)) + 3 >= extendedBankBytes) return -1;
                } else return -1;
                const base = lane & ~3;
                lane &= 3;
                let value = 0;
                for (let shift = 0; shift < 32; shift += 8) {
                    value |= cells[base + lane][offset] << shift;
                    if (++lane === 4) {
                        lane = 0;
                        offset++;
                    }
                }
                return value >>> 0;
            },
            // Both acknowledge beats. Nothing but a further request in the
            // secondary PIC, on IR2, raises one before the next batch.
            acknowledgeInterrupt() {
                const cascaded = secondary !== null && controller._serviceable() === SECONDARY_PIC_LEVEL;
                const vector = controller.acknowledge();
                if (!cascaded) return vector;
                const own = secondary.acknowledge();
                dropSecondaryInterrupt();
                samplePIC();
                return own;
            },
            // The levels at the start of the next cycle, or -1.
            sampleCoprocessor() {
                if (this.memoryOnly || !coprocessorQuiet()) return -1;
                coprocessor.sync(this.startedAt + this.completed * MEMORY_CYCLE_PHASES);
                return coprocessorLevels();
            },
            // The levels after the end of the operation, or -1. The CPU looks at every other
            // phase. An interrupt can end its wait, and a cycle has to fit in behind it.
            awaitCoprocessor() {
                if (this.completed === 0 || this.interruptRaised) return -1;
                const now = this.startedAt + this.completed * MEMORY_CYCLE_PHASES;
                const phases = coprocessor.wakeAt - now;
                const wait = phases + phases % 2;
                if (!(now + wait + MEMORY_CYCLE_PHASES <= this.endsAt)) return -1;
                this.waited = wait + (this.waitedAt === this.completed ? this.waited : 0);
                this.waitedAt = this.completed;
                this.startedAt += wait;
                this.limit = Math.floor((this.endsAt - this.startedAt) / MEMORY_CYCLE_PHASES);
                coprocessor.sync(now + wait);
                return coprocessorLevels();
            },
            // The phase which ends the next cycle, with the 387 as this cycle finds it.
            startNumericAccess() {
                const phase = this.startedAt + (this.completed + 1) * MEMORY_CYCLE_PHASES - 1;
                coprocessor.sync(phase);
                this.numericLevels = coprocessorLevels();
                this.numericAt = this.completed + 1;
                return phase;
            },
            // Polling COM1's line status changes nothing without an overrun.
            // `ahead` counts the cycles of the instruction which `completed` leaves out.
            pollPort(address, width, ahead = 0) {
                if (this.memoryOnly) return -1;
                if (isOpenPort(address)) return width === 2 ? 0xffff : 0xff;
                if (npx && address === NPX_DATA_PORT) {
                    if (!coprocessorQuiet() || !coprocessor.offers(address)) return -1;
                    this.startNumericAccess();
                    const value = coprocessor.peek(address);
                    coprocessor.read(address);
                    return value;
                }
                if (ata && isATAPort(address)) {
                    const register = address - ATA_PORT_BASE;
                    if (!ata.readsQuietly(register, width)) return -1;
                    ata.sync(this.accessPhase(ahead));
                    const value = ata.peek(register);
                    if (ata.releasesRequest(register)) {
                        ata.read(register);
                        this.releaseRequest();
                    } else if (register === 0) ata.read(0);
                    return value;
                }
                if (diskette && (address & ~7) === FDC_PORT_BASE) {
                    return diskette.readsQuietly(address & 7) ? diskette.read(address & 7) : -1;
                }
                const counter = counterAt(address & 3);
                if (counter && (address & ~3) === PIT_BASE) {
                    this.followTimer(ahead);
                    return counter.read();
                }
                const requests = interruptController(address);
                if (requests) {
                    // A poll word would acknowledge an interrupt.
                    return picInitialized(requests) && !requests.pollPending ? requests.read(address & 1) : -1;
                }
                if (display && (address & ~15) === CGA_PORT_BASE) {
                    display.sync(this.accessPhase(ahead));
                    return display.peek(address & 15);
                }
                if (picture && (address & ~31) === VGA_PORT_BASE) {
                    const register = address & 31;
                    picture.sync(this.accessPhase(ahead));
                    const value = picture.peek(register);
                    picture.read(register);
                    return value;
                }
                if (dateClock && (address & ~1) === RTC_BASE) {
                    dateClock.sync(this.accessPhase(ahead));
                    if (dateClock.releasesRequest(address & 1)) this.releaseRequest();
                    return dateClock.read(address & 1);
                }
                if (restart && (address & ~7) === RESET_PORT_BASE && restart.matches(address & 7)) {
                    if (!restart.readsQuietly(address & 7)) return -1;
                    if (keyboard) restart.sync(this.accessPhase(ahead));
                    return restart.peek(address & 7);
                }
                // The levels on the status pins last until the next phase on the nets.
                if (printer && (address & ~3) === PRINTER_PORT_BASE) return printerPort.peek(address & 3, printerPins.status);
                if (lan && isNetworkPort(address)) {
                    const register = address - networkCard.port;
                    if (!lan.readsQuietly(register)) return -1;
                    const value = lan.peek(register);
                    lan.read(register);
                    return value;
                }
                if (music && (address & ~1) === ADLIB_PORT_BASE) return music.peek(address & 1, this.accessPhase(ahead));
                if (dsp && isSoundPort(address)) {
                    const register = address - soundCard.port, phase = this.accessPhase(ahead), raised = dsp.interruptLevel;
                    const value = dsp.peek(register, phase);
                    dsp.read(register, phase);
                    if (raised && !dsp.interruptLevel) this.releaseRequest();
                    return value;
                }
                return address === COM1_BASE + 5 && uart && !uart.overrun ? uart.peek(5) : -1;
            },
            // The next phase drives a request which this instruction lowers.
            releaseRequest() {
                peripheralOutputsDirty = true;
                this.paused = true;
            },
            // The phase which ends the cycle of an access.
            accessPhase(ahead) {
                return this.startedAt + (this.completed + ahead + 1) * MEMORY_CYCLE_PHASES - 1;
            },
            // Nor does a byte sent by COM1 raise an interrupt while that source is off.
            sendPort(address, value, width, ahead = 0) {
                if (this.memoryOnly) return false;
                if (npx && address >= NPX_OPCODE_PORT) {
                    if (!coprocessorQuiet() || !coprocessor.accepts(address, value)) return false;
                    const phase = this.startNumericAccess();
                    coprocessor.write(address, value, phase);
                    // An error at the end of this operation belongs to its exact phase.
                    if (!coprocessor.errorFree) {
                        this.limit = Math.min(this.limit,
                            Math.floor((coprocessor.wakeAt - this.startedAt) / MEMORY_CYCLE_PHASES));
                    }
                    return true;
                }
                if (ata && isATAPort(address)) {
                    if (address !== ATA_PORT_BASE || !ata.writesQuietly(width)) return false;
                    ata.sync(this.accessPhase(ahead));
                    ata.write(0, value);
                    return true;
                }
                if (diskette && address === FDC_PORT_BASE + 5) {
                    if (!diskette.extendsCommand(value)) return false;
                    diskette.write(5, value);
                    return true;
                }
                if (isaDMA && address < 0x10) {
                    if (!isaDMA.programsQuietly(address, value)) return false;
                    isaDMA.core.write(address, value);
                    return true;
                }
                if (isaDMA && (address === 0x81 || (dsp && address === 0x83))) {
                    if (!memoryEnd(value * 0x10000, sramBytes, extendedBytes)) return false;
                    isaDMA.page.write(address & 3, value);
                    return true;
                }
                if (address === PIT_BASE + 3) {
                    // Latching a count moves no output, unlike every other command.
                    const counter = value & 0x30 ? null : counterAt(value >> 6);
                    if (!counter) return false;
                    this.followTimer(ahead);
                    counter.latchCount();
                    return true;
                }
                const requests = interruptController(address);
                if (requests) {
                    if (!picInitialized(requests)) return false;
                    // INT stays low without an unmasked request, before and after
                    // a new mask or an EOI.
                    if (requests.irr & ~(address & 1 ? requests.imr & value : requests.imr)) return false;
                    if (!(address & 1) && value !== 0x20 && (value & 0xf8) !== 0x60) return false;
                    requests.write(address & 1, value);
                    return true;
                }
                if (address === POST_PORT) {
                    postByte = value;
                    postWrites++;
                    return true;
                }
                if (display && (address & ~15) === CGA_PORT_BASE) {
                    display.sync(this.accessPhase(ahead));
                    display.write(address & 15, value);
                    return true;
                }
                if (picture && (address & ~31) === VGA_PORT_BASE) {
                    picture.sync(this.accessPhase(ahead));
                    picture.write(address & 31, value);
                    return true;
                }
                if (dateClock && address === RTC_BASE) {
                    if (!dateClock.selectsQuietly(value)) return false;
                    dateClock.sync(this.accessPhase(ahead));
                    dateClock.write(0, value);
                    return true;
                }
                if (lan && isNetworkPort(address)) {
                    const register = address - networkCard.port, raised = lan.interruptLevel;
                    if (!lan.writesQuietly(register, value)) return false;
                    lan.write(register, value);
                    if (raised && !lan.interruptLevel) this.releaseRequest();
                    return true;
                }
                if (dsp && isSoundPort(address)) {
                    const register = address - soundCard.port;
                    if (!dsp.writesQuietly(register, value)) return false;
                    dsp.write(register, value, this.accessPhase(ahead));
                    return true;
                }
                if (music && (address & ~1) === ADLIB_PORT_BASE) {
                    music.write(address & 1, value, this.accessPhase(ahead));
                    return true;
                }
                if (address !== COM1_BASE || !uart || (uart.lcr & 0x80) || (uart.mcr & 0x10) || (uart.ier & 2)) return false;
                uart.write(0, value);
                this.paused = this.pauseOnSend;
                return true;
            },
            // Bring the counters to the phase which ends the next cycle. OUT0 does not move in a batch.
            followTimer(ahead) {
                countTimer(this.startedAt - phases + (this.completed + ahead + 1) * MEMORY_CYCLE_PHASES);
            },
            canWrite: address => {
                const target = isGated(address) ? behindGate(address) : address;
                return takesWrite(target) || isPicture(target) || dropsWrite(target);
            },
            reachesChips,
            write(address, width, value) {
                if (isGated(address)) {
                    if (!this.write(behindGate(address), width, value)) return false;
                    if (this.sentTo === behindGate(address)) this.sentTo = address;
                    return true;
                }
                this.sentTo = -1;
                let bank = ram, data = ramCells, lane = address & 3, offset = (address & 0xffff) >>> 2;
                if (address < sramBytes) {
                    lane = ramLane(address);
                    offset = (address & (SRAM_BANK_BYTES - 1)) >>> 2;
                    stampWrite(address);
                } else if (isText(address)) {
                    bank = text;
                    data = textCells;
                    if (fetchedText) stampWrite(address);
                } else if (isExtended(address)) {
                    bank = extended;
                    data = extendedCells;
                    lane = extendedLane(address);
                    offset = extendedOffset(address);
                    stampWrite(address);
                } else {
                    if (isPicture(address)) picture.writeMemory(address, width, value);
                    else if (!dropsWrite(address)) return false;
                    this.sentTo = address;
                    this.sentValue = value >>> 0;
                    return true;
                }
                for (let i = 0; i < width; i++) {
                    data[lane + i][offset] = value >>> (i * 8);
                    bank[lane + i].writes++;
                }
                knownWrites += width;
                this.wrote = true;
                return true;
            }
        };
        // V8 looks up every property of a literal with a getter in a dictionary,
        // and each instruction uses this object several times.
        Object.defineProperties(direct, {
            available: {get: () => models.every(chip => chip.usesRegisteredModel)},
            // Nothing answers the cascade address of a secondary PIC which is not set up.
            interruptUnanswered: {get: () => secondary !== null && !picInitialized(secondary) &&
                controller._serviceable() === SECONDARY_PIC_LEVEL},
            interruptLevel: {get: () => Number(controller.intActive)}
        });
        return permuted.length ? withPermutedChips() : direct;

        function withPermutedChips() {
            const {begin, noteWrite, write} = direct;
            const cells = {ram: ramCells, rom: romCells, text: textCells, xram: extendedCells};
            const copyWrite = (address, width, transfer) => {
                if (isGated(address)) address = behindGate(address);
                const ramWrite = address < sramBytes;
                if (!ramWrite && !isText(address) && !isExtended(address)) return;
                const bank = ramWrite ? ram : isText(address) ? text : extended;
                const first = ramWrite ? ramLane(address) : bank === extended ? extendedLane(address) : address & 3;
                const offset = bank === extended ? extendedOffset(address) :
                    (address & (ramWrite ? SRAM_BANK_BYTES - 1 : 0xffff)) >>> 2;
                for (let lane = first; lane < first + width; lane++) {
                    const entry = inAddressOrder.get(bank[lane]);
                    if (entry) transfer(entry, offset);
                }
            };
            const toChip = ({chip, order: {offsets, store}, bytes}, offset) => {
                chip.state.mem[offsets[offset]] = store[bytes[offset]];
            };
            const fromChip = ({chip, order: {offsets, load}, bytes}, offset) => {
                bytes[offset] = load[chip.state.mem[offsets[offset]]];
            };
            let arrays = permuted.map(() => null);
            direct.begin = function() {
                let writes = 0;
                for (const chip of chips) writes += chip.writes;
                if (writes !== knownWrites || permuted.some(({chip}, i) => chip.state.mem !== arrays[i])) {
                    arrays = permuted.map(({chip}) => chip.state.mem);
                    permuted.forEach(copyFromChip);
                    // Let the shared part renew every stamp.
                    knownWrites = -1;
                }
                // The shared part compares each chip's array with its last one.
                permuted.forEach(({bank, index}, i) => { cells[bank][index] = arrays[i]; });
                begin.call(this);
                for (const {bank, index, bytes} of permuted) cells[bank][index] = bytes;
            };
            direct.noteWrite = (address, width) => {
                noteWrite(address, width);
                copyWrite(address, width, fromChip);
            };
            direct.write = function(address, width, value) {
                if (!write.call(this, address, width, value)) return false;
                copyWrite(address, width, toChip);
                return true;
            };
            return direct;
        }
    }

    // Once is enough for every later board in this process.
    if (directMemory?.available && !instructionsRehearsed) {
        instructionsRehearsed = true;
        const saved = chips.map(chip => ({chip, writes: chip.writes, bytes: chip.state.mem.slice()}));
        new I80386DXBootCPU({enabled}).rehearse(directMemory);
        for (const {chip, writes, bytes} of saved) {
            chip.state.mem.set(bytes);
            chip.writes = writes;
        }
        directMemory.begin();
    }

    // Levels which the previous phase left to be driven or sampled, and any
    // transfer in progress, need a full phase.
    function netsQuiet() {
        if (fault || drivenReset !== false || busPhase || busHeld || dmaJob || intaBeat !== null ||
            !writeEnableInitialized || peripheralOutputsDirty || coprocessorOutputsDirty || dataDriversToRelease.size) return false;
        if (dma && (releaseDMAPins || burstChannel !== null || readCPUHold() !== 0)) return false;
        if (isaDMA) {
            if (requestsChanged()) resampleDMARequests = true;
            if (resampleDMARequests || isaTransferGranted ||
                lastHandshakeStream !== undefined || pollIdleHandshakes) return false;
        }
        if (cascade && (cascade.pendingWord || cascadeLines.dreq4 || cascadeLines.hold)) return false;
        if (timer && (sampledPITGate !== 1 || pitClock !== Number(timerPhases >= PIT_CLOCK_HALF_PERIOD))) return false;
        if (speaker && sampledToneGate === undefined) return false;
        if (refresh && sampledRefreshGate === undefined) return false;
        // The controller raises HALT# in the phase after the cycle.
        if (haltLevel === 0) return false;
        // Only stepPhase raises the NMI switch, so a sampled low lasts for the batch.
        if (nmi && (!cpu.nmiQuiet || nmiGate?.read() === 1)) return false;
        if (controller) {
            if (picInputsChanged()) sampleAfterPICReset = true;
            if (sampleAfterPICReset || picOutputDirty) return false;
        }
        if (restart && !restart.idle) return false;
        if (npxPort) {
            if (coprocessorPortChanged()) resampleCoprocessorPort = true;
            if (resampleCoprocessorPort || !coprocessorPort.resetIdle) return false;
        }
        if (secondary) {
            if (secondaryInputsChanged()) sampleAfterSecondaryReset = true;
            if (sampleAfterSecondaryReset || secondaryOutputDirty || cascadeAddress) return false;
        }
        return directMemory.available;
    }

    // Nothing but the CPU can act before the next timer edge.
    const memoryCyclesOnly = () => !isaDMA?.core.hrq && netsQuiet();

    // The previous phase released every CPU output.
    const cpuOutputsIdle = () => !releaseReady && cpuVector.address === null && cpuVector.data === null &&
        cpuVector.controlZ === 0 && cpuVector.controlValue === I80386DX_IDLE_CONTROL;

    // Stop short of the tick that moves OUT0.
    const phasesBeforeOtherEdge = () => Math.min(
        timer ? timer.counters[0].ticksToEdge() * 2 * PIT_CLOCK_HALF_PERIOD - 1 - timerPhases : Infinity,
        clockIRQ ? dateClock.wakeAt - phases : Infinity,
        keyboard ? restart.wakeAt - phases : Infinity,
        ata ? ata.wakeAt - phases : Infinity,
        printer ? paperPrinter.wakeAt - phases : Infinity,
        lan ? lan.wakeAt - phases : Infinity);
    const phasesBeforeClockEdge = () => Math.min(phasesBeforeOtherEdge(), dsp ? dsp.wakeAt - phases : Infinity);
    const phasesBeforeTimerEdge = () => Math.min(phasesBeforeClockEdge(), npx ? coprocessor.wakeAt - phases : Infinity);

    // Without an error only the CPU sees the levels of the 387, and it looks
    // at them where a cycle could start. The recovered map has its stock wires.
    const coprocessorQuiet = () => npx && coprocessor.errorFree && (!npxPort || coprocessorPort.transparent);

    /** Put these levels of the 387 on its nets. */
    function publishCoprocessor(levels) {
        if (driveCoprocessor(levels)) circuit.settle();
        if (npxPort) settleCoprocessorPort();
    }

    /** End an operation of the 387 whose time was over by the last completed phase. */
    function followCoprocessor() {
        if (coprocessor.wakeAt >= phases) return;
        coprocessor.sync(phases - 1);
        publishCoprocessor(coprocessorLevels());
    }

    /** An access shows on the lines of the 387 one phase after its cycle. */
    function closeCoprocessorAccess(elapsed) {
        if (directMemory.numericAt === directMemory.completed) {
            publishCoprocessor(directMemory.numericLevels);
            coprocessorOutputsDirty = true;
        } else if (directMemory.numericAt || coprocessor.wakeAt < phases + elapsed) {
            coprocessor.sync(phases + elapsed - 1);
            publishCoprocessor(coprocessorLevels());
        }
    }

    // The next phase starts with these levels, whether a batch follows or not.
    function startCoprocessorPhase() {
        if (fault || drivenReset !== false || !coprocessorQuiet()) return;
        if (coprocessor.wakeAt <= phases) {
            coprocessor.sync(phases);
            coprocessorOutputsDirty = true;
        }
        if (!coprocessorOutputsDirty) return;
        publishCoprocessor(coprocessorLevels());
        coprocessorOutputsDirty = false;
    }

    /**
     * Phases which the CPU goes on waiting for the 387. The end of the
     * operation can lie inside, as the CPU looks only at every other phase.
     */
    function coprocessorWait(limit) {
        const elapsed = Math.min(limit, coprocessor.wakeAt - phases + 1);
        return elapsed - elapsed % 2;
    }

    /**
     * Each single-mode floppy byte takes the same phases: yield, HOLD, one
     * SRAM cycle and the release of the bus. A running CPU completes one
     * memory cycle before it grants the bus, which takes two more phases.
     * Start at the first clock boundary after the previous byte released it
     * and move whole bytes to that same point. The byte ending a sector or
     * the count stays on the nets.
     */
    function runFloppyBytes(budget) {
        if (isaBusYield !== ISA_BUS_YIELD_PHASES - 1 || busHeld || budget < FLOPPY_BYTE_PHASES || !cascade || !diskette ||
            !netsQuiet() || !cpuOutputsIdle() ||
            eopSwitches.some(input => input.asserted)) return 0;
        const {masked, cascadeMode, disabled} = cascade.inspect();
        if (masked || !cascadeMode || disabled) return 0;
        const interruptLevel = readCPUInterrupt ? readCPUInterrupt() : 0;
        const available = isaDMA.plainFloppyBytes;
        const quiet = Math.min(budget, phasesBeforeTimerEdge());
        if (available <= 0 || quiet < FLOPPY_BYTE_PHASES) return 0;
        directMemory.begin();
        const {toMemory} = diskette;
        let transfer, readValue = 0, elapsed = 0, failure = null;
        for (let count = 0; count < available; count++) {
            let period = FLOPPY_BYTE_PHASES;
            if (!cpu.haltedAt(interruptLevel)) {
                period = SHARED_FLOPPY_BYTE_PHASES;
                if (elapsed + period > quiet) break;
                try {
                    if (!runSharedCycle(interruptLevel)) break;
                } catch (error) {
                    failure = error;
                    break;
                }
            } else if (elapsed + period > quiet) break;
            transfer = isaDMA.nextTransfer();
            if (toMemory) directMemory.write(transfer.address, 1, isaDMA.writeUnit);
            else readValue = directMemory.read(transfer.address, 1);
            isaDMA.acknowledge(transfer, {readValue, terminalCount: false});
            elapsed += period;
        }
        if (transfer) dmaResult = {...transfer, channel: 2, completed: 1, readValue, status: 'complete'};
        if (failure) {
            // The next byte has asked for the bus by the end of this cycle.
            fault = {code: failure.code ?? 'ERROR', message: failure.message};
            dmaJob = {...isaDMA.nextTransfer(), channel: 2, completed: 0, readValue: 0};
            cascadeLines.dreq4 = cascadeLines.hold = 1;
            publishMemoryCycles(elapsed + MEMORY_CYCLE_PHASES, directMemory.last);
            throw failure;
        }
        if (!elapsed) return 0;
        advanceTimer(elapsed);
        phases += elapsed;
        return elapsed;
    }

    /**
     * A byte for the Sound Blaster from the clock boundary at or before its
     * request. The CPU completes the cycle in which the request comes, and
     * a halted one waits for the next boundary. Then follow one DMA cycle and
     * the release of the bus. A byte with an interrupt or terminal count
     * stays on the nets.
     */
    function runSoundByte(budget) {
        const ahead = dsp.wakeAt - phases;
        if (ahead < 0 || ahead >= MEMORY_CYCLE_PHASES || isaBusYield || !cascade || !soundDMA.takesPlainByte ||
            !memoryCyclesOnly() || !cpu.grantsHold || eopSwitches.some(input => input.asserted)) return 0;
        const {masked, cascadeMode, disabled} = cascade.inspect();
        if (masked || !cascadeMode || disabled) return 0;
        const interruptLevel = readCPUInterrupt ? readCPUInterrupt() : 0;
        const halted = cpu.haltedAt(interruptLevel);
        if (halted && (ahead > 1 || !cpuOutputsIdle())) return 0;
        const before = !ahead ? 0 : halted ? 2 : MEMORY_CYCLE_PHASES, elapsed = before + ISA_BYTE_PHASES;
        const quiet = Math.min(budget, phasesBeforeOtherEdge(), npx ? coprocessor.wakeAt - phases : Infinity,
            dsp.wakeAfterPlainByte - phases);
        if (quiet < elapsed) return 0;
        directMemory.begin();
        let failure = null;
        if (ahead && !halted) {
            try {
                if (!runSharedCycle(interruptLevel)) return 0;
            } catch (error) {
                failure = error;
            }
        }
        dsp.sync(phases + ahead);
        soundDMA.sampleRequest(true);
        const transfer = {...soundDMA.nextTransfer(), channel: SOUND_BLASTER_DMA};
        if (failure) {
            fault = {code: failure.code ?? 'ERROR', message: failure.message};
            dmaJob = {...transfer, completed: 0, readValue: 0};
            cascadeLines.dreq4 = cascadeLines.hold = 1;
            publishMemoryCycles(before, directMemory.last);
            throw failure;
        }
        let readValue = 0;
        if (dsp.toMemory) directMemory.write(transfer.address, 1, soundDMA.writeUnit);
        else readValue = directMemory.read(transfer.address, 1);
        soundDMA.acknowledge(transfer, {readValue, terminalCount: false});
        soundDMA.sampleRequest(false);
        dmaResult = {...transfer, completed: 1, readValue, status: 'complete'};
        isaBusYield = ISA_BUS_YIELD_PHASES - 1;
        advanceTimer(elapsed);
        releaseCPUBus();
        posting = false;
        phases += elapsed;
        return elapsed;
    }

    /** One CPU cycle between two floppy bytes or before a sound byte; false leaves it to the nets. */
    function runSharedCycle(interruptLevel) {
        directMemory.completed = 0;
        directMemory.memoryOnly = true;
        try {
            cpu.runMemoryCycles(1, interruptLevel, directMemory);
        } finally {
            directMemory.memoryOnly = false;
        }
        return directMemory.completed === 1;
    }

    /** Complete idle clocks or whole memory cycles within the budget; returns their phases. */
    function runQuietPhases(budget) {
        if (budget < MEMORY_CYCLE_PHASES) return 0;
        if (npx) startCoprocessorPhase();
        if (!memoryCyclesOnly()) return 0;
        const followed = coprocessorQuiet();
        const quiet = Math.min(budget, followed ? phasesBeforeClockEdge() : phasesBeforeTimerEdge());
        const interruptLevel = readCPUInterrupt ? readCPUInterrupt() : 0;
        const awaited = followed && cpu.awaitsCoprocessor(interruptLevel, coprocessorLevels());
        if (awaited || cpu.haltedAt(interruptLevel)) {
            if (!cpuOutputsIdle()) return 0;
            const elapsed = awaited ? coprocessorWait(quiet) : quiet - quiet % 2;
            if (elapsed <= 0) return 0;
            advanceTimer(elapsed);
            settleMemory();
            phases += elapsed;
            isaBusYield = Math.max(0, isaBusYield - elapsed);
            if (followed) followCoprocessor();
            return elapsed;
        }
        const {last} = directMemory;
        directMemory.begin();
        directMemory.endsAt = phases + quiet;
        directMemory.interruptRaised = interruptLevel === 1;
        let failure = null;
        try {
            cpu.runMemoryCycles(Math.floor(quiet / MEMORY_CYCLE_PHASES), interruptLevel, directMemory);
        } catch (error) {
            failure = error;
            fault = {code: error.code ?? 'ERROR', message: error.message};
        }
        const {completed, startedAt, waitedAt, waited} = directMemory;
        const elapsed = startedAt - phases + completed * MEMORY_CYCLE_PHASES;
        if (completed && waitedAt === completed) {
            publishMemoryCycles(elapsed - waited, last);
            publishIdlePhases(waited);
        } else if (elapsed) publishMemoryCycles(elapsed, last);
        isaBusYield = Math.max(0, isaBusYield - elapsed);
        if (failure) throw failure;
        return elapsed;
    }

    /** Count the ticks up to this phase of a batch, except those which an access has already had counted. */
    function countTimer(elapsed) {
        const due = Math.floor((timerPhases + elapsed) / (2 * PIT_CLOCK_HALF_PERIOD)), ticks = due - countedTicks;
        if (!ticks) return;
        timer.counters[0].advance(ticks);
        if (tone) advanceTone(ticks);
        if (refresh) advanceRefresh(ticks);
        countedTicks = due;
    }

    function advanceTimer(elapsed) {
        if (!timer) return;
        countTimer(elapsed);
        pitTicks += countedTicks;
        countedTicks = 0;
        timerPhases = (timerPhases + elapsed) % (2 * PIT_CLOCK_HALF_PERIOD);
        pitClock = Number(timerPhases >= PIT_CLOCK_HALF_PERIOD);
        driveTimerClock(pitClock);
        drivenTimerClock = pitClock;
        if (speaker) toneClock = pitClock;
        if (refresh) refreshInput = pitClock;
    }

    /** The device which answered a batch at this port. */
    function quietPortDevice(address) {
        if (address === NPX_DATA_PORT) return 'npx';
        if (ata && isATAPort(address)) return 'ide';
        if ((address & ~7) === FDC_PORT_BASE) return 'fdc';
        if ((address & ~3) === PIT_BASE) return 'pit';
        if ((address & ~1) === PIC_BASE) return 'pic';
        if (picture && (address & ~31) === VGA_PORT_BASE) return 'vga';
        if ((address & ~15) === CGA_PORT_BASE) return 'cga';
        if ((address & ~1) === RTC_BASE) return 'rtc';
        if (printer && (address & ~3) === PRINTER_PORT_BASE) return 'lpt';
        if (lan && isNetworkPort(address)) return 'lan';
        if ((address & ~1) === ADLIB_PORT_BASE) return 'adlib';
        if (dsp && isSoundPort(address)) return 'sound_blaster';
        if ((address & ~7) === RESET_PORT_BASE) return 'reset_port';
        return (address & ~1) === SECONDARY_PIC_BASE ? 'pic_secondary' : 'com1';
    }

    function publishMemoryCycles(elapsed, last) {
        advanceTimer(elapsed);
        if (controller && picOutputDirty) {
            publishPICInterrupt();
            picLevel = readPICProbe();
        }
        if (directMemory.wrote) {
            // A bank still selected from an earlier read latched its output.
            // Deselect it, since the byte behind an unchanged address may differ.
            driveAddress(0, 0x3fffffff);
            driveData(0, 0xffffffff);
            driveCPUControl(I80386DX_IDLE_CONTROL, 0);
            settleMemory();
        }
        const {address, data, controlValue, controlZ} = cpu.closeCompletedCycle(last, cpuVector,
            directMemory.lockedAt === directMemory.completed);
        driveAddress(address, 0);
        driveData(data ?? 0, data === null ? 0xffffffff : 0);
        driveCPUControl(controlValue, controlZ);
        driveReady(0);
        releaseReady = true;
        settleMemory();
        if (last.kind === 'io-read') {
            const id = quietPortDevice(last.address);
            if (!isOpenPort(last.address)) driveDeviceWord(id, (last.value * 256 ** (last.address & 3)) >>> 0);
            circuit.settle();
        } else if (last.kind === 'memory-read' && directMemory.answersFromPicture(last.address)) {
            driveDeviceWord('vga', (last.value * 256 ** (last.address & 3)) >>> 0);
            circuit.settle();
        }
        if (npx) closeCoprocessorAccess(elapsed);
        posting = last.kind === 'io-write' && last.address === POST_PORT;
        writingRam = last.kind === 'memory-write' && directMemory.reachesChips(last.address);
        // A receipt the CPU rejects leaves its closing phase uncounted.
        phases += fault ? elapsed - 1 : elapsed;
        busPhase = fault ? MEMORY_CYCLE_PHASES : 0;
    }

    /** The levels of a CPU which has released its bus after the last cycle. */
    function releaseCPUBus() {
        cpu.closeIdlePhases(cpuVector);
        driveAddress(0, 0x3fffffff);
        driveData(0, 0xffffffff);
        driveCPUControl(I80386DX_IDLE_CONTROL, 0);
        driveReady(1);
        releaseReady = false;
        writingRam = false;
        settleMemory();
    }

    /** The CPU released its bus after the last cycle and has waited for the 387. */
    function publishIdlePhases(elapsed) {
        advanceTimer(elapsed);
        releaseCPUBus();
        coprocessorOutputsDirty = true;
        phases += elapsed;
    }

    /**
     * Run until serial output is waiting at a multiple of `samplePhases`. A
     * byte appears in the phase that completes its cycle, so one batch can
     * pass every sample before it.
     */
    function runQuietBatch(budget, samplePhases) {
        const sampleFrom = elapsed => Math.min(budget, Math.ceil(elapsed / samplePhases) * samplePhases);
        let end = serialOutput.length ? sampleFrom(1) : budget;
        for (let i = 0; i < end && !canStopAtHalt();) {
            const waiting = serialOutput.length > 0;
            if (directMemory) directMemory.pauseOnSend = !waiting;
            i += runNext(end - i);
            if (!waiting && serialOutput.length) end = sampleFrom(i);
        }
        if (directMemory) directMemory.pauseOnSend = false;
    }

    function runNext(budget) {
        const elapsed = !directMemory ? 0 :
            runFloppyBytes(budget) || (dsp && runSoundByte(budget)) || runQuietPhases(budget);
        if (elapsed) return elapsed;
        stepPhase();
        return 1;
    }

    function runBatch(budget) {
        for (let i = 0; i < budget && !canStopAtHalt();) i += runNext(budget - i);
    }

    // A scheduler can split a frame into bounded chunks and inspect the
    // board once at the end. A short count means the batch hit its halt
    // boundary, which also accounts for outstanding DMA.
    function advancePhases(budget) {
        checkBudget(budget);
        const before = phases;
        runBatch(budget);
        return phases - before;
    }

    function inspectStream(channel) {
        const {model, handshake} = streams.get(channel);
        return {...model.inspect(), handshake: {...handshake}};
    }

    function snapshot() {
        const dmaWords = cascade ? Object.fromEntries([...cascade.words.keys()].map(channel =>
            [channel, inspectStream(channel)])) : null;
        return {
            phases, cpu: cpu.snapshot(), signals: {posting, writingRam},
            postByte, postWrites, fault: fault ? {...fault} : null,
            ...(hold ? {hlda: holdAcknowledge} : {}),
            ...(cascade ? {atDMA: {...cascade.inspect(), ...cascadeLines}} : {}),
            ...(isaDMA ? {isa8237: inspectStream(2)} : {}),
            ...(cascade ? {dma16: dmaWords[5], dmaWords} : {}),
            ...(dma ? {dma: dmaJob ? {...dmaJob, status: 'pending'} : dmaResult ? {...dmaResult} : {status: 'idle'}} : {}),
            ...(diskette ? {floppy: diskette.inspect()} : {}),
            ...(timer ? {pit: {clock: pitClock, ticks: pitTicks, out: timerLevel}} : {}),
            ...(haltCycle ? {haltCycles} : {}),
            ...(speaker ? {speaker: {gate: portB.latch & 1, data: (portB.latch >> 1) & 1, level: speakerLevel, edges: speakerEdges, ...(refresh ? {refresh: refreshToggle} : {})}} : {}),
            ...(ata ? {hardDisk: ata.inspect()} : {}),
            ...(printer ? {printer: paperPrinter.inspect()} : {}),
            ...(lan ? {network: lan.inspect()} : {}),
            ...(music ? {adlib: music.inspect(phases)} : {}),
            ...(dsp ? {soundBlaster: {...dsp.inspect(), dma: inspectStream(SOUND_BLASTER_DMA)}} : {}),
            ...(dateClock ? {rtc: {seconds: dateClock.secondsAt(phases)}} : {}),
            ...(npx ? {npx: {...coprocessor.inspect(), ...(npxPort ? {irq13: Boolean(coprocessorPort.outputs.irq13)} : {})}} : {}),
            ...(controller ? {pic: {int: picLevel, inputs: previousIRQ, irr: controller.irr,
                isr: controller.isr, mask: controller.imr}} : {}),
            ...(secondary ? {picSecondary: {int: Number(secondary.intActive), inputs: previousSecondaryIRQ, irr: secondary.irr,
                isr: secondary.isr, mask: secondary.imr}} : {})
        };
    }

    // Only configuration and drive levels cross a checkpoint boundary.
    // Bindings, net frontiers and pin readers belong to the newly built board.
    const checkpointTopology = JSON.stringify({
        netBackend, cpuPackage, romLowAlias, sramBytes, com1, pit, pic, interrupts,
        nmi, atDMA, floppy, floppyBIOS, isa8237, dma, hold, floppyWritable, ...(pipelining ? {pipelining} : {}),
        ...(speaker ? {speaker} : {}),
        ...(refreshTimer ? {refreshTimer} : {}),
        ...(haltCycle ? {haltCycle} : {}),
        ...(rtc ? {rtc} : {}),
        ...(atPIC ? {atPIC} : {}),
        ...(npx ? {npx} : {}),
        ...(npxPort ? {npxPort} : {}),
        ...(resetPort ? {resetPort} : {}),
        ...(keyboard ? {keyboard} : {}),
        ...(mouse ? {mouse} : {}),
        ...(cga ? {cga} : {}),
        ...(vga ? {vga} : {}),
        ...(extendedMemory ? {extendedMemory: extendedOptionOf(extendedBytes)} : {}),
        ...(openBus ? {openBus} : {}),
        ...(printer ? {printer} : {}),
        ...(lan ? {network: networkCard} : {}),
        ...(adlib ? {adlib} : {}),
        ...(soundCard ? {soundBlaster: soundCard} : {}),
        ...(hardDisk ? {hardDisk: diskGeometry} : {}),
        wires: editedWires
    });
    const checkpointFormat = 'bw-wired-386dx-v1';

    function canCheckpoint() {
        return !fault && cpu.canCheckpoint && !dmaJob && !busHeld &&
            burstChannel === null && (!diskette || (diskette.mediaIdle && diskette.geometry != null));
    }

    function saveCheckpoint() {
        if (!canCheckpoint()) {
            throw new CircuitFault('CHECKPOINT_BUSY', 'requires an instruction boundary and idle DMA/media');
        }
        if (timerLevelsDeferred && publishTimerLevels()) circuit.settle();
        return structuredClone({
            format: checkpointFormat, topology: checkpointTopology, rom: checkpointROM,
            originalMedia: checkpointMedia, cpu: cpu.saveState(), dmaBus: dmaBus?.saveState(),
            drives: [...circuit.drives],
            banks: [...memories].map(([id, chip]) => ({id, state: chip.state, writes: chip.writes})),
            disk: diskette && {image: diskette.exportImage(), state: diskette.getState()},
            timer: timer?.getState(), controller: controller?.getState(), uart: uart?.getState(),
            primaryDMA: isaDMA?.core.getState(), secondaryDMA: cascade?.port.getState(),
            streams: [...streams].map(([channel, {model, handshake}]) => [channel, model.saveStream(), handshake]),
            ...(haltCycle ? {haltCycles} : {}),
            ...(speaker ? {speaker: {latch: portB.latch, toneOutput, toneClock, speakerLevel, speakerEdges}} : {}),
            ...(refresh ? {refresh: {refreshOutput, refreshClock, refreshInput, refreshToggle}} : {}),
            ...(dateClock ? {rtc: dateClock.getState()} : {}),
            ...(npx ? {npx: coprocessor.getState()} : {}),
            ...(npxPort ? {npxPort: {...coprocessorPort.getState(), resample: resampleCoprocessorPort}} : {}),
            ...(restart ? {resetPort: restart.getState()} : {}),
            ...(a20Port ? {a20Port: a20Port.getState()} : {}),
            ...(ata ? {hardDisk: ata.getState()} : {}),
            ...(printer ? {printer: {port: printerPort.getState(), paper: paperPrinter.getState()}} : {}),
            ...(lan ? {network: lan.getState()} : {}),
            ...(music ? {adlib: music.getState()} : {}),
            ...(dsp ? {soundBlaster: dsp.getState()} : {}),
            ...(display ? {cga: display.getState()} : {}),
            ...(picture ? {vga: picture.getState()} : {}),
            ...(secondary ? {secondary: {pic: secondary.getState(), inputs: previousSecondaryIRQ, sampleAfterSecondaryReset}} : {}),
            switches: [...eopInputs].map(([id, input]) => [id, input.asserted]),
            serialOutput, releaseData: [...dataDriversToRelease],
            phases, busPhase, postByte, postWrites, posting, writingRam,
            intaBeat, wiredVector, holdAcknowledge, cascadeLines, drivenReset,
            pitOutput, pitClock, pitTicks, timerLevel, timerPhases, previousIRQ, picLevel,
            sampleAfterPICReset, releaseDMAPins, dmaResult, isaBusYield, isaTransferGranted
        });
    }

    function restoreCheckpoint(saved) {
        const sameBytes = (a, b) => a === b ||
            (a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length &&
                a.every((byte, i) => byte === b[i]));
        if (saved?.format !== checkpointFormat || saved.topology !== checkpointTopology ||
            !sameBytes(saved.rom, checkpointROM) || !sameBytes(saved.originalMedia, checkpointMedia)) {
            throw new CircuitFault('CHECKPOINT_MISMATCH', 'wiring, firmware, media, or checkpoint format differs');
        }
        const state = structuredClone(saved);
        if (!Number.isSafeInteger(state.phases) || state.phases < 1 ||
            state.banks?.length !== memories.size || state.streams?.length !== streams.size ||
            state.switches?.length !== eopInputs.size) {
            throw new CircuitFault('CHECKPOINT_INVALID', 'incomplete wired state');
        }
        for (const [index, [id, bank]] of [...memories].entries()) {
            const savedBank = state.banks[index];
            if (savedBank?.id !== id || !(savedBank.state?.mem instanceof Uint8Array) ||
                savedBank.state.mem.length !== bank.state.mem.length ||
                !Number.isSafeInteger(savedBank.writes) || savedBank.writes < 0) {
                throw new CircuitFault('CHECKPOINT_INVALID', `memory bank ${id}`);
            }
            bank.state = savedBank.state;
            bank.writes = savedBank.writes;
        }
        for (const [channel, stream, handshake] of state.streams) {
            const attached = streams.get(channel);
            attached.model.restoreStream(stream);
            attached.handshake = handshake;
        }
        for (const [id, asserted] of state.switches) eopInputs.get(id).asserted = asserted;
        if (diskette) {
            diskette.replaceImage(state.disk.image, !state.disk.state.drives[0].writeProtect);
            diskette.setState(state.disk.state);
        }
        timer?.setState(state.timer);
        if (haltCycle) ({haltCycles} = state);
        if (speaker) {
            portB.latch = state.speaker.latch;
            ({toneOutput, toneClock, speakerLevel, speakerEdges} = state.speaker);
        }
        if (refresh) ({refreshOutput, refreshClock, refreshInput, refreshToggle} = state.refresh);
        dateClock?.setState(state.rtc);
        coprocessor?.setState(state.npx);
        if (npxPort) {
            coprocessorPort.setState(state.npxPort);
            resampleCoprocessorPort = state.npxPort.resample;
        }
        restart?.setState(state.resetPort);
        a20Port?.setState(state.a20Port);
        ata?.setState(state.hardDisk);
        printerPort?.setState(state.printer.port);
        paperPrinter?.setState(state.printer.paper);
        lan?.setState(state.network);
        music?.setState(state.adlib, state.phases);
        dsp?.setState(state.soundBlaster, state.phases);
        display?.setState(state.cga);
        picture?.setState(state.vga);
        controller?.setState(state.controller);
        if (secondary) {
            secondary.setState(state.secondary.pic);
            previousSecondaryIRQ = state.secondary.inputs;
            ({sampleAfterSecondaryReset} = state.secondary);
        }
        uart?.setState(state.uart);
        isaDMA?.core.setState(state.primaryDMA);
        cascade?.port.setState(state.secondaryDMA);
        dmaBus?.restoreState(state.dmaBus);
        cpu.restoreState(state.cpu);

        const byPart = new Map();
        for (const [terminal, value] of state.drives) {
            const [part, pin] = terminal.split('.');
            if (!byPart.has(part)) byPart.set(part, Object.create(null));
            byPart.get(part)[pin] = value;
        }
        for (const [part, values] of byPart) circuit.drive(part, values);
        circuit.settle();
        for (const byte of state.serialOutput) serialOutput.push(byte);
        dataDriversToRelease.clear();
        for (const id of state.releaseData) dataDriversToRelease.add(id);
        ({
            phases, busPhase, postByte, postWrites, posting, writingRam,
            intaBeat, wiredVector, holdAcknowledge, cascadeLines, drivenReset,
            pitOutput, pitClock, pitTicks, timerLevel, timerPhases, previousIRQ, picLevel,
            sampleAfterPICReset, releaseDMAPins, dmaResult, isaBusYield, isaTransferGranted
        } = state);
        if (!canCheckpoint()) throw new CircuitFault('CHECKPOINT_INVALID', 'not at a resumable boundary');
    }

    if (checkpoint !== undefined) restoreCheckpoint(checkpoint);

    function canStopAtHalt() {
        return cpu.haltedWithoutWake && !dmaJob && !isaDMA?.requesting &&
            !cascade?.requesting && !(dma && busHeld);
    }

    function checkBudget(budget) {
        if (!Number.isSafeInteger(budget) || budget < 1) throw new RangeError('positive phase budget required');
    }

    async function createNativeMemoryRegion(wasmBytes) {
        if (phases || atDMA || dma || pic || nmi || hold || floppy || speaker || haltCycle || rtc || npx || resetPort || extendedMemory || ata || printer || lan || music) {
            throw new CircuitFault('UNSUPPORTED_NATIVE_REGION',
                'requires an unclocked board with ROM, SRAM, and optional COM1 and PIT');
        }
        if (pga) {
            // The native bus samples the transaction pins. Admit the other
            // package inputs only if their original fixed drivers still own
            // those physical nets.
            for (const [pin, signal] of Object.entries(I80386DX_PGA132)) {
                const driver = signal === 'vss' ? 'gnd' : signal;
                if ((signal === 'vcc' || signal === 'vss' || Object.hasOwn(packageInputs, signal)) &&
                    !hasSoleDriver(`cpu.${pin.toLowerCase()}`, `inputs.${driver}`, circuit)) {
                    throw new CircuitFault('UNSUPPORTED_NATIVE_REGION', `PGA ${pin} requires its fixed ${signal} driver`);
                }
            }
        }
        const regionCircuit = new Circuit({enabled, parts, wires: editedWires, compileEvaluators: compiled});
        regionCircuit.drive('inputs', {...packageInputs, reset: 0, bs16_n: 1, vcc: 1, gnd: 0});
        regionCircuit.drive('control', {ready_n: 1, ram_we_n: 1});
        if (timer) {
            regionCircuit.drive('pit_clock', {clk: 0});
            regionCircuit.drive('pit', {out0: 0});
        }
        return createNativeMemoryCircuit({
            enabled, circuit: regionCircuit, wasmBytes, admittedGraph: true, incrementalGraph: true,
            banks: [...memories].map(([id, chip]) => ({id, kind: chip.kind,
                contents: chip.device.params.contents, readOnly: chip.device.params.readOnly})),
            dxRegion: {
                drivers: [...ADDRESS, ...DATA, ...I80386DX_CONTROL_PINS].map(pin => `cpu.${cpuTerminal(pin).toLowerCase()}`)
                    .concat('inputs.reset', 'control.ready_n', 'control.ram_we_n'),
                inputs: [...['reset', 'ready_n', 'bs16_n'].map(pin => `cpu.${cpuTerminal(pin).toLowerCase()}`),
                    'control.ads_n', 'control.w_r', 'control.ram_selected',
                    ...DATA.map(pin => `cpu.${cpuTerminal(pin).toLowerCase()}`)],
                ...(uart ? {uart: {
                    drivers: DATA.map(pin => `com1.${pin}`),
                    inputs: BYTE_IO_PINS.map(pin => `com1.${pin}`)
                }} : {}),
                ...(timer ? {pit: {
                    drivers: DATA.map(pin => `pit.${pin}`),
                    inputs: BYTE_IO_PINS.map(pin => `pit.${pin}`),
                    clockDrivers: ['pit_clock.clk', 'pit.out0'],
                    clockInputs: ['pit.reset', 'pit.clk0', 'pit.gate0', 'pit_probe.in']
                }} : {})
            }
        });
    }

    /** A byte in one bank of the recovered map, without a bus cycle. */
    function storedByte(lanes, address) {
        const {id, order} = lanes[address & 3];
        const {mem} = memories.get(id).state;
        const offset = address >>> 2;
        return order ? order.load[mem[order.offsets[offset]]] : mem[offset];
    }

    // Bind the recovered wiring once. The write counters cover individual
    // bus cycles and direct batches. A checkpoint may replace the arrays.
    const displayLanes = memoryMap?.text?.map(({id, order}) =>
        ({chip: memories.get(id), order, mem: null, writes: -1}));
    let displayRevision = 0, textScreen;
    function sampleDisplayLanes() {
        for (const lane of displayLanes) {
            const {state, writes} = lane.chip;
            if (lane.writes === writes && lane.mem === state.mem) continue;
            lane.mem = state.mem;
            lane.writes = writes;
            displayRevision++;
        }
    }

    function readDisplayByte(index) {
        const {mem, order} = displayLanes[index & 3];
        const offset = ((WIRED_TEXT_BASE & 0xffff) + (index & (textBytes - 1))) >>> 2;
        return order ? order.load[mem[order.offsets[offset]]] : mem[offset];
    }

    /** Whether INT 9 could store a key now. Unknown wiring counts as room. */
    function hasQueueRoom() {
        if (!floppyBIOS || !memoryMap) return true;
        const [head, tail, start, end] = [0x41a, 0x41c, 0x480, 0x482].map(address =>
            storedByte(memoryMap.ram, address) | storedByte(memoryMap.ram, address + 1) << 8);
        return (tail + 2 >= end ? start : tail + 2) !== head;
    }

    async function createNativeExecution(wasmBytes) {
        const region = await createNativeMemoryRegion(wasmBytes);
        const interpreter = new I80386DXBootCPU({enabled});
        interpreter.initializeNativeRegion(region);
        return Object.freeze({
            runPhases: (budget, options) => interpreter.runNativePhases(budget, options),
            inspectMemory: region.inspectMemory,
            ...(region.serialIn ? {serialIn: region.serialIn} : {})
        });
    }

    return {
        stepPhase,
        snapshot,
        // Poll these from the host scheduler without copying CPU and peripheral state.
        get phases() { return phases; },
        get serialPending() { return serialOutput.length > 0; },
        createNativeMemoryRegion,
        createNativeExecution,
        canCheckpoint,
        saveCheckpoint,
        serialIn(byte, {waitForRoom = false} = {}) {
            if (!uart) return false;
            if (!Number.isInteger(byte) || byte < 0 || byte > 255) throw new RangeError('serial byte must be 0–255');
            if (waitForRoom && !uart.canReceiveByte) return false;
            uart.rxPush(byte);
            peripheralOutputsDirty = true;
            return true;
        },
        /**
         * Scan codes of set 1 for one key, as port 60h will show them; false if the keyboard has no
         * room. With `waitForRoom` also while the key before it waits, there or in the BIOS queue.
         */
        keyboardIn(codes, {waitForRoom = false} = {}) {
            if (!keyboard || fault) return false;
            if (![...codes].every(code => Number.isInteger(code) && code >= 0 && code <= 255)) throw new RangeError('scan codes must be bytes');
            if (waitForRoom && !(restart.empty && hasQueueRoom())) return false;
            const accepted = restart.type(codes, phases);
            peripheralOutputsDirty = true;
            return accepted;
        },
        /** Motion of the mouse in counts to the right and up, and the buttons down: 1 left, 2 right, 4 middle. */
        mouseIn({dx = 0, dy = 0, buttons = 0} = {}) {
            if (!mouse || fault) return false;
            if (![dx, dy].every(Number.isSafeInteger) || !Number.isInteger(buttons) || buttons < 0 || buttons > 7) throw new RangeError('mouse motion');
            restart.moveMouse(dx, dy, buttons, phases);
            peripheralOutputsDirty = true;
            return true;
        },
        drainSerial() { return serialOutput.splice(0); },
        /** The network card, a member for the `Lan` of `src/net`, or null. */
        networkCard: lan,
        /** The bytes which the printer has taken since the last call. */
        drainPrinter() { return paperPrinter?.output.splice(0) ?? []; },
        /** Take the printer off line, or its paper out, and back. */
        setPrinter({online, paper} = {}) {
            if (!printer || fault) return false;
            paperPrinter.set({online, paper});
            peripheralOutputsDirty = true;
            return true;
        },
        replaceFloppy(image, {writable = false} = {}) {
            if (fault || !diskette?.mediaIdle) return false;
            diskette.replaceImage(image, writable);
            peripheralOutputsDirty = true;
            return true;
        },
        ejectFloppy() {
            if (fault || !diskette?.mediaIdle || !diskette.geometry) return false;
            diskette.eject(0);
            peripheralOutputsDirty = true;
            return true;
        },
        /**
         * The displayed rows in text memory, where programs may draw without the BIOS and COM1.
         * Null on a board without that memory, where its wiring is not known, or in a graphics mode.
         */
        readTextScreen() {
            if (picture) return picture.text?.map(codes => codes.map(code => CP437_GLYPHS[code]).join('').trimEnd()) ?? null;
            if (!displayLanes) return null;
            const {columns, start, graphics, rows = TEXT_ROWS} = display?.text ?? {columns: TEXT_COLUMNS, start: 0};
            if (graphics) return null;
            sampleDisplayLanes();
            if (textScreen?.revision !== displayRevision || textScreen.start !== start || textScreen.columns !== columns ||
                textScreen.rows !== rows) {
                const lines = Array.from({length: rows}, (_, row) => Array.from({length: columns}, (__, column) =>
                    CP437_GLYPHS[readDisplayByte((row * columns + column) * 2 + start)]).join('').trimEnd());
                textScreen = {revision: displayRevision, start, columns, rows, lines};
            }
            return textScreen.lines.slice();
        },
        /**
         * The picture of the CGA or VGA as `{mode, width, height, rgba}`, with the mode number of the BIOS.
         * The object stays the same until the picture changes, so don't draw into it.
         * Null on a board without the card, or where the wiring of its memory is not known.
         */
        renderDisplay() {
            if (picture) return picture.render(phases);
            if (!display || !displayLanes) return null;
            sampleDisplayLanes();
            return display.render(readDisplayByte, phases, displayRevision);
        },
        // Compare only within this board instance. Zero means the original image.
        hardDiskRevision(drive = 0) { return ata?.mediaRevision(drive) ?? null; },
        exportHardDiskImage(drive = 0) { return ata?.exportImage(drive) ?? null; },
        exportFloppyImage() { return diskette?.exportImage() ?? null; },
        requestDMA({kind, address, width, value = 0}) {
            if (!dma || isaDMA || dmaJob || fault) return false;
            if (kind !== 'memory-read' && kind !== 'memory-write') throw new RangeError('DMA supports SRAM reads and writes');
            if (!Number.isInteger(width) || width < 1 || width > 4 || !Number.isInteger(address) ||
                address < 0 || address + width > memoryEnd(address, sramBytes, extendedBytes)) throw new RangeError('DMA request must fit in SRAM');
            if (kind === 'memory-write' && (!Number.isInteger(value) || value < 0 || value >= 256 ** width)) {
                throw new RangeError('DMA value must fit in the requested width');
            }
            dmaResult = null;
            dmaJob = {kind, address, width, value: kind === 'memory-write' ? value : 0, completed: 0, readValue: 0};
            return true;
        },
        stageDMA8237(dataOrLength, {channel = 2} = {}) {
            if (fault || !streams.get(channel)?.model.stage(dataOrLength)) return false;
            peripheralOutputsDirty = true;
            return true;
        },
        setDMA8237Request(channel, asserted) {
            if (typeof asserted !== 'boolean') throw new TypeError('DMA request level must be boolean');
            const stream = streams.get(channel);
            if (!stream || fault || !stream.model.setRequest(asserted)) return false;
            peripheralOutputsDirty = true;
            return true;
        },
        setDMA8237EOP(controller, asserted) {
            if (typeof asserted !== 'boolean') throw new TypeError('DMA EOP level must be boolean');
            const input = eopInputs.get(controller);
            if (!input || fault) return false;
            input.asserted = asserted;
            peripheralOutputsDirty = true;
            return true;
        },
        dma8237Output(channel = 2) {
            return streams.get(channel)?.model.output() ?? new Uint8Array();
        },
        describeTopology() {
            return {parts: describeParts(), wires: editedWires.map(link => ({...link}))};
        },
        advancePhases,
        runPhases(budget) {
            advancePhases(budget);
            return snapshot();
        },
        runWhileSerialQuiet(budget, samplePhases) {
            checkBudget(budget);
            checkBudget(samplePhases);
            runQuietBatch(budget, samplePhases);
            return snapshot();
        },
        runUntilEvent(budget, {stopOnBus = true, breakpoint, inputs} = {}) {
            checkBudget(budget);
            if (breakpoint && ![breakpoint.cs, breakpoint.eip].every(
                value => Number.isInteger(value) && value >= 0 && value <= 0xffff)) {
                throw new RangeError('breakpoint requires 16-bit CS and IP');
            }
            const atBreakpoint = () => breakpoint && cpu.atExecutionAddress(breakpoint.cs, breakpoint.eip);
            let reason = 'budget', transfer = null;
            for (let i = 0; i < budget; i++) {
                if (atBreakpoint()) { reason = 'breakpoint'; break; }
                if (!inputs && canStopAtHalt()) { reason = 'halted'; break; }
                const held = busHeld, irq = previousIRQ, secondaryIRQ = previousSecondaryIRQ, int = picLevel;
                const pendingNMI = nmi && cpu.nmiPending;
                const completed = stepPhase(inputs);
                if (held !== busHeld || completed?.master === 'dma') reason = 'dma';
                else if (irq !== previousIRQ || secondaryIRQ !== previousSecondaryIRQ || int !== picLevel || (nmi && pendingNMI !== cpu.nmiPending) ||
                    completed?.kind === 'interrupt-acknowledge') reason = 'irq';
                else if (completed && stopOnBus) reason = 'bus';
                else if (atBreakpoint()) reason = 'breakpoint';
                else if (!inputs && canStopAtHalt()) reason = 'halted';
                if (reason !== 'budget') {
                    transfer = completed;
                    break;
                }
            }
            return {reason, transfer, state: snapshot()};
        },
        inspectMemory(id) {
            const chip = memories.get(id);
            if (!chip) throw new RangeError(`unknown memory chip ${id}`);
            return chip.inspect();
        }
    };
}
