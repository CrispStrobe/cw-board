/**
 * Debug target factory — one construction path for three target kinds.
 *
 * The host should not need to know that one target has a destructive init
 * (emu_init re-callocs code memory) or that another needs a baud rate.
 * This factory owns each one's setup ordering and returns something the
 * front end can treat identically — branching on capabilities(), never
 * on which target it is.
 *
 * What the factory UNIFIES: construction and setup ordering.
 * What it does NOT unify: capabilities. The targets are not equally
 * capable, and §1 says an interface hiding that "produces a front end
 * that lies to the user the moment it is pointed at real hardware."
 *
 * Target kinds:
 *   'emulator'  — STC12 / 8051 via emu8051 WASM
 *   'avr8js'    — ATmega328P via avr8js (pure TS, no WASM)
 *   'rp2040js'  — Raspberry Pi Pico via rp2040js (pure TS). Listed in
 *                 getTargetKinds() since 2026-08-13: the hosted rp2040
 *                 compile route exists, so the picker entry stopped
 *                 being a lie
 *   'labwired'  — the HEAVY tier: any chip labwired models (F103/F4/F7/H7,
 *                 RISC-V, Xtensa), via labwired-wasm. Needs opts.wasm, the
 *                 same way 'emulator' does, because a 20 MB engine is the
 *                 host's to load and cache — not this module's to bundle.
 *                 Deliberately NOT in getTargetKinds() yet: no host can
 *                 supply that module today, and a picker entry for something
 *                 nobody can select is the lie this file's header warns about
 *                 (it is why 'rp2040js' waited for its compile route).
 *   'serial'    — live hardware over serial
 *
 * @module
 */

import { createEmu8051Adapter } from './emu8051-adapter.js';
import { createSerialDebugTarget } from './serial-debug.js';
import { createAvr8jsAdapter } from './avr8js-adapter.js';
import { createLabwiredAdapter } from './labwired-adapter.js';
import { createLabwiredDebugTarget } from './labwired-debug.js';
import { buildBootrom } from './rp2040-bootrom.js';
import { s110AppRegionElf } from './hex-app-region.js';
import { labwiredAdapterOptionsFor } from './labwired-bridge.js';
import { parseIntelHex } from './intel-hex.js';
// Re-exported so every existing consumer keeps working; see target-kinds.js
// for why the data lives in a leaf module rather than here.
export { LABWIRED_KIND, getTargetKinds } from './target-kinds.js';

/**
 * Create a DebugTarget of the specified kind.
 *
 * @param {'emulator' | 'avr8js' | 'serial'} kind
 * @param {object} opts
 *
 * For 'emulator':
 * @param {object} opts.wasm — the loaded emu8051 WASM module
 * @param {object} opts.board — the BoardImpl instance
 * @param {string} [opts.hex] — Intel HEX to load
 * @param {object} [opts.symbols] — stc_symtab.py JSON output
 * @param {number} [opts.fosc] — oscillator frequency (default 11059200)
 * @param {number} [opts.vcc] — supply voltage (default 5.0)
 *
 * For 'avr8js':
 * @param {object} opts.board — the BoardImpl instance
 * @param {string} [opts.hex] — Intel HEX to load
 * @param {object} [opts.symbols] — symbol table (avr-nm JSON, same shape)
 * @param {number} [opts.clockHz] — CPU clock (default 16 MHz)
 * @param {number} [opts.vcc] — supply voltage (default 5.0)
 *
 * For 'serial':
 * @param {object} opts.transport — serial transport adapter
 *   { write(data), onData(cb), onClose(cb) }
 * @param {number} [opts.timeoutMs] — command timeout (default 2000)
 *
 * @returns {Promise<{ target: object, adapter?: object }>}
 *   target: the DebugTarget
 *   adapter: the boundary-A adapter (emulator/avr8js only)
 */
export async function createDebugTarget(kind, opts) {
  if (kind === 'cardiac') {
    const [{createCardiacAdapter}, {createCardiacDebugTarget}] = await Promise.all([
      import('./cardiac-adapter.js'), import('./cardiac-debug.js')
    ]);
    const adapter = createCardiacAdapter(opts);
    return {target: createCardiacDebugTarget(adapter, opts), adapter};
  }
  if (kind === 'cp1') {
    const [{createCp1Adapter}, {createCp1DebugTarget}] = await Promise.all([
      import('./cp1-adapter.js'), import('./cp1-debug.js')
    ]);
    const adapter = createCp1Adapter(opts);
    if (opts?.board) adapter.attachBoard(opts.board);
    return {target: createCp1DebugTarget(adapter, opts), adapter};
  }
  if (kind === 'i8085') {
    const [{createI8085Adapter}, {createI8085DebugTarget}] = await Promise.all([
      import('./i8085-adapter.js'), import('./i8085-debug.js')
    ]);
    const adapter = createI8085Adapter(opts);
    if (opts?.board) adapter.attachBoard(opts.board);
    return {target: createI8085DebugTarget(adapter, opts), adapter};
  }
  if (kind === 'cdp1802') {
    const [{createCdp1802Adapter}, {createCdp1802DebugTarget}] = await Promise.all([
      import('./cdp1802-adapter.js'), import('./cdp1802-debug.js')
    ]);
    const adapter = createCdp1802Adapter(opts);
    if (opts?.board) adapter.attachBoard(opts.board);
    return {target: createCdp1802DebugTarget(adapter, opts), adapter};
  }
  if (kind === 'm6809') {
    const [{createM6809Adapter}, {createM6809DebugTarget}] = await Promise.all([
      import('./m6809-adapter.js'), import('./m6809-debug.js')
    ]);
    const adapter = createM6809Adapter(opts);
    if (opts?.board) adapter.attachBoard(opts.board);
    return {target: createM6809DebugTarget(adapter, opts), adapter};
  }
  if (kind === 'emulator') {
    return createEmulatorTarget(opts);
  }
  if (kind === 'avr8js' || kind === 'atmega2560' || kind === 'attiny85' || kind === 'attiny88') {
    return createAvr8jsTarget(kind, opts);
  }
  if (kind === 'z80') {
    return createZ80Target(opts);
  }
  if (kind === 'riscv32') {
    return createRiscV32Target(opts);
  }
  if (kind === 'eater6502') {
    return createEater6502Target(opts);
  }
  if (kind === 'i8086') {
    return createI8086Target(opts);
  }
  if (kind === 'i80286') {
    // Same fast functional core + machine + debug target as i8086, in its
    // 80286 real-mode variant (the 186 ISA; the 0x0F protected-mode group
    // faults). A distinct kind so it surfaces in the picker on its own.
    return createI8086Target({ ...opts, variant: '80286' });
  }
  if (kind === 'i80386') {
    const {createI80386Target} = await import('./i80386-target.js');
    return createI80386Target(opts);
  }
  if (kind === 'rp2040js') {
    return createRp2040jsTarget(opts);
  }
  if (kind === 'stm32f0') {
    return createStm32F0Target(opts);
  }
  if (kind === 'stm32g0') {
    return createStm32G0Target(opts);
  }
  if (kind === 'labwired') {
    return createLabwiredTarget(opts);
  }
  if (kind === 'esp8266') {
    return createEsp8266Target(opts);
  }
  if (kind === 'serial') {
    return createSerialTarget(opts);
  }
  throw new Error(
    `Unknown debug target kind: '${kind}'. Use 'cardiac', 'cp1', 'i8085', 'cdp1802', 'm6809', 'emulator', 'avr8js', 'atmega2560', 'attiny85', 'attiny88', 'eater6502', 'i8086', 'i80286', 'i80386', 'z80', 'riscv32', 'rp2040js', 'stm32f0', 'stm32g0', 'labwired', 'esp8266', or 'serial'.`
  );
}

/**
 * The RISC-V (RV32IMA) bench: a console-only machine, so — like the z80/6502
 * console shapes — no board is required. `opts.image` is a linked program
 * ({segments, entry}, e.g. from scripts/riscv-elf.mjs) whose ecall/UART output
 * reaches the adapter's onSerial; `opts.linux` ({kernel, initrd?, bootargs?},
 * sha256-verified by the caller — riscv32-linux-session.js verifyLinuxMedia)
 * boots a Linux kernel instead, with console input into the 16550A — or, with
 * `linux.snapshot` (riscv32-snapshot.js bytes, gzip or raw, made from the same
 * media), opens it at the shell prompt the snapshot was taken at. The target
 * is riscv32-debug.js: run/pause/instruction step/code breakpoints/registers.
 */
async function createRiscV32Target(opts = {}) {
  const [{ createRiscV32Adapter }, { createRiscV32DebugTarget }] = await Promise.all([
    import('./riscv32-adapter.js'), import('./riscv32-debug.js')
  ]);
  // `linux.snapshot` as bytes (gzip or raw): open it here, where awaiting is
  // allowed — its base must be these very media (openLinuxSnapshot refuses by
  // name otherwise) — and hand the adapter the opened snapshot.
  if (opts.linux && opts.linux.snapshot instanceof Uint8Array) {
    const { openLinuxSnapshot } = await import('./riscv32-linux-session.js');
    const snapshot = await openLinuxSnapshot(opts.linux.snapshot, opts.linux);
    opts = { ...opts, linux: { ...opts.linux, snapshot } };
  }
  const adapter = createRiscV32Adapter(opts);
  adapter.attachBoard(opts.board || { advanceTo() {}, setPin() {} });
  return { target: createRiscV32DebugTarget(adapter), adapter };
}

// ─── labwired target (the heavy tier) ───────────────────────────────────

/**
 * @param {object} opts
 * @param {object} opts.wasm      instantiated labwired-wasm module
 * @param {object} [opts.board]   BoardImpl — ALSO the default source of the
 *   chip descriptor, the header map and the manifest (see below). Omit it and
 *   pass `opts.chip` for a firmware-only target.
 * @param {object} [opts.chip]    a labwired-catalog.js entry (firmware-only)
 * @param {Uint8Array} opts.firmware  ELF, or a raw flash image
 * @param {number} [opts.firmwareAddress] load address for a raw image
 * @param {string} [opts.chipKind] our board-part kind, default `stm32f030`
 * @param {string} [opts.boardVariant] explicit on-module hardware variant
 * @param {string} [opts.chipYaml]  chip descriptor, if not derived from the board
 * @param {Record<string,{peripheral:string,pin:number}>} [opts.pins] header map
 * @param {number} [opts.clockHz]
 * @param {string} [opts.systemYaml] override the generated manifest
 * @param {object} [opts.firmwareBoot] explicit ESP32-S3 merged-flash/ROM profile;
 *   separate from ELF/UF2 and mutually exclusive with other target definitions
 * @param {string} [opts.labwiredBoardId] closed trusted board identity;
 *   'esp32-4848s040' accepts Xtensa ELF or explicit merged flash and optional
 *   bindings from the actual selected esp32_4848s040 circuit part
 * @param {object} [opts.labAir] a labwired-wasm `AirBus` to put an S110
 *   board's radio on (firmware-only, `opts.labwiredBoard` with a SoftDevice);
 *   boards given the same bus hear each other. Give each a different `name`.
 */
function microbitI2cWiring(board, controllerId, pins) {
  const nets = board.getNets?.() ?? [];
  const parts = board.getParts?.() ?? board.parts ?? [];
  const shifters = new Set(parts.filter(({kind}) => kind === 'level_shifter4').map(({id}) => id));
  const shifterNets = new Map();
  for (const net of nets) {
    for (const {part, terminal} of net.terminals) {
      if (shifters.has(part)) shifterNets.set(`${part}.${terminal}`, net);
    }
  }

  const netPins = new Map();
  const wiredPins = new Set();
  for (const net of nets) {
    const controllers = net.terminals.filter(({part, terminal}) => part === controllerId && pins[terminal]);
    if (!controllers.length) continue;
    for (const {terminal} of controllers) wiredPins.add(terminal);

    // Low-level feedback crosses a bidirectional shifter on the matching
    // channel. The two sides keep separate analog nets and supply rails.
    const connected = new Set([net]);
    for (const linked of connected) {
      for (const {part, terminal} of linked.terminals) {
        const channel = shifters.has(part) && /^([lh])v([1-4])$/.exec(terminal);
        if (channel) {
          const other = shifterNets.get(`${part}.${channel[1] === 'l' ? 'h' : 'l'}v${channel[2]}`);
          if (other) connected.add(other);
        }
        if (part === controllerId || (terminal !== 'scl' && terminal !== 'sda')) continue;
        const pair = netPins.get(part) ?? {scl: new Set(), sda: new Set()};
        for (const controller of controllers) pair[terminal].add(controller.terminal);
        netPins.set(part, pair);
      }
    }
  }

  const signals = new Set();
  for (const {scl, sda} of netPins.values()) {
    if (scl.size !== 1 || sda.size !== 1) continue;
    const [clock] = scl;
    const [data] = sda;
    if (clock === data) continue;
    signals.add(clock);
    signals.add(data);
  }
  return {signals: [...signals], exclusive: signals.size > 0 && signals.size === wiredPins.size};
}

async function createLabwiredTarget(opts) {
  const { wasm, board, firmware, name } = opts;
  if (!wasm) throw new Error("labwired target requires opts.wasm (the labwired-wasm module)");
  if (opts.labwiredBoardId !== undefined) {
    // The adapter resolves this closed identity from the supplier catalog and
    // derives any external H1 bindings from the actual selected board part.
    const adapter = createLabwiredAdapter(opts);
    try {
      if (board) adapter.attachBoard(board);
      const target = createLabwiredDebugTarget({ adapter,
        elf: opts.firmwareBoot === undefined ? firmware : undefined,
        displays: adapter.labwiredBoard.displays });
      return { target, adapter, refusals: adapter.labwiredBoard.refusals };
    } catch (error) {
      const failures = [error];
      try { adapter.releaseBoard?.(); } catch (cleanupError) { failures.push(cleanupError); }
      try { adapter.sim.free?.(); } catch (cleanupError) { failures.push(cleanupError); }
      if (failures.length === 1) throw error;
      throw new AggregateError(failures, failures.map(failure => failure.message || String(failure)).join('; '));
    }
  }
  if (opts.firmwareBoot !== undefined) {
    // The adapter validates the complete option envelope before creating a
    // machine. Only this explicit profile admits a merged flash image; the
    // ordinary addressed ELF/UF2 guard below remains unchanged.
    const adapter = createLabwiredAdapter({ ...opts, firmwareOnly: true });
    const target = createLabwiredDebugTarget({ adapter });
    return { target, adapter, refusals: [] };
  }
  if (!firmware) throw new Error('labwired target requires opts.firmware (an ELF)');
  if (opts.boardVariant != null && (!board || opts.systemYaml != null || opts.chipYaml != null || opts.pins != null)) {
    throw new Error('labwired boardVariant requires a board-derived manifest, not a firmware-only or explicit manifest override');
  }

  // Explicitly admitted software assemblies are not circuit-derived boards or
  // catalog chips. The caller owns source/hash admission of these inputs.
  if (opts.softwareProfile != null) {
    const p = opts.softwareProfile;
    const competing = ['board', 'chip', 'chipKind', 'mcuId', 'labwiredBoard', 'boardVariant', 'chipYaml', 'systemYaml',
      'pins', 'clockHz', 'firmwareAddress', 'extraSegments', 'labAir'];
    if (competing.some(key => opts[key] != null)) {
      throw new Error('labwired software profile cannot replace a circuit or competing configuration');
    }
    if (!p || p.kind !== 'authored-software-profile' || p.physicalCapture !== false ||
        typeof p.name !== 'string' || !p.name || typeof p.chipYaml !== 'string' || !p.chipYaml ||
        typeof p.systemYaml !== 'string' || !p.systemYaml || !Number.isSafeInteger(p.clockHz) || p.clockHz <= 0 ||
        !p.blobs || typeof p.blobs !== 'object' || Array.isArray(p.blobs) ||
        !Array.isArray(p.displays) || p.displays.some(d => !d || typeof d.id !== 'string' || !d.id)) {
      throw new Error('labwired software profile needs explicit software identity, configuration, blobs, clock and displays');
    }
    const entries = Object.entries(p.blobs);
    if (!entries.length || entries.some(([key, bytes]) => !key || !(bytes instanceof Uint8Array) || !bytes.length)) {
      throw new Error('labwired software profile needs named input bytes');
    }
    const blobs = Object.fromEntries(entries.map(([key, bytes]) => [key, Uint8Array.from(bytes)]));
    const displays = p.displays.map(d => ({id: d.id}));
    const adapter = createLabwiredAdapter({wasm, chipYaml: p.chipYaml, systemYaml: p.systemYaml,
      firmware, firmwareOnly: true, blobs, clockHz: p.clockHz, name: p.name});
    const target = createLabwiredDebugTarget({adapter, elf: firmware, displays});
    return {target, adapter, refusals: []};
  }

  // FIRMWARE-ONLY: `opts.chip` is a labwired-catalog.js entry and there is no
  // circuit. The user's own ELF on the engine's own chip descriptor; no header
  // map, so no pads and no refusals to report. The bench path below is the
  // one to use whenever there IS a board — a circuit is never silently dropped.
  if (opts.chip && !board) {
    const { chip } = opts;
    // A labwired BOARD (labwired-catalog.js LABWIRED_BOARDS) brings its own
    // manifest -- the devices it wires, a display among them -- on this chip.
    const labBoard = opts.labwiredBoard;
    if (labBoard && labBoard.chip !== chip.name) {
      throw new Error(`board ${labBoard.name} is built on ${labBoard.chip}, not ${chip.name}`);
    }
    if (!chip.chipYaml || !chip.name) throw new Error('labwired firmware-only target needs a catalog chip');
    // The RP2040's mask ROM is an image_env region the browser cannot fill
    // from disk; this repo's clean-room ROM (rp2040-bootrom.js, from the
    // datasheet) is what every pico-sdk `rom_func_lookup` needs to find there.
    const blobs = chip.name === 'rp2040' ? { bootrom: buildBootrom() } : undefined;
    // An S110 board (micro:bit V1 / Calliope): the image is usually a .hex
    // carrying the Nordic SoftDevice -- keep only the APPLICATION window, and
    // let the engine emulate the SoftDevice (never a Nordic byte loaded).
    const s110 = labBoard && labBoard.softdevice === 's110';
    let image = firmware;
    if (s110 && !(image instanceof Uint8Array && image[0] === 0x7f)) {
      const text = typeof image === 'string' ? image : new TextDecoder().decode(image);
      image = s110AppRegionElf(text).elf;
    }
    const adapter = createLabwiredAdapter({
      wasm, chipYaml: chip.chipYaml, firmware: image, firmwareOnly: true, blobs,
      softdeviceS110: s110 ? (name ?? labBoard.name) : undefined,
      labAir: opts.labAir,
      clockHz: opts.clockHz ?? chip.clockHz, name: name ?? `bw-${chip.name}`,
      systemYaml: labBoard ? labBoard.systemYaml : undefined,
    });
    // The user's own ELF carries its symbol table (a UF2 does not): hand it to
    // the target so a PC reads as a function name.
    const target = createLabwiredDebugTarget({ adapter, elf: image,
      displays: labBoard ? labBoard.displays : undefined });
    return { target, adapter, refusals: [] };
  }
  if (!board) throw new Error('labwired target requires opts.board (or opts.chip for firmware-only)');

  // THE BOARD IS THE NETLIST, so it is where the manifest comes from unless the
  // caller insists otherwise. Requiring a host to hand over `chipYaml` and
  // `pins` alongside the board invited exactly the divergence one-board-one-
  // truth forbids: two descriptions of the same bench, and nothing checking
  // that the pin map matches what the designer actually drew. `refusals` rides
  // out on the result so a host can SAY why something on the bench will not
  // move, instead of showing a dead knob.
  let { chipYaml, pins, clockHz, systemYaml, firmwareAddress } = opts;
  let refusals = [];
  let onBoardDisplays = [];
  let boardMatrix;
  let pico2I2cPins = [];
  let pico2FastGpio = false;
  let controllerId = opts.mcuId;
  if (!chipYaml || !pins) {
    const derived = labwiredAdapterOptionsFor({
      netlist: board, chipKind: opts.chipKind ?? 'stm32f030', mcuId: opts.mcuId, name,
      boardVariant: opts.boardVariant,
    });
    chipYaml = chipYaml ?? derived.chipYaml;
    pins = pins ?? derived.pins;
    if (opts.chipKind === 'pico2') {
      // Only watch wired header pins during closely timed GPIO feedback.
      // Open-drain I2C can change direction without changing the solved level.
      const attached = derived.attachments.filter(pin => pin.parts.length);
      pico2I2cPins = attached.filter(pin => pin.parts.some(({kind, terminal}) =>
        kind === 'level_shifter4' || ['scl', 'sda'].includes(terminal))).map(({pin}) => pin);
      pico2FastGpio = !pico2I2cPins.length && attached.some(pin => pin.parts.some(({kind}) =>
        kind === 'keypad_4x4' || kind === '74hc165' || kind === 'mcp3008'));
      if (pico2I2cPins.length || pico2FastGpio) pins = Object.fromEntries(attached.map(({pin}) => [pin, pins[pin]]));
    }
    clockHz = clockHz ?? derived.clockHz;
    systemYaml = systemYaml ?? derived.systemYaml;
    firmwareAddress = firmwareAddress ?? derived.firmwareAddress;
    refusals = derived.refusals;
    controllerId = derived.mcuId;
    // A display ON the controller module (the micro:bit's LED matrix): the
    // target draws it (video()) and the adapter keeps the part's face current.
    onBoardDisplays = derived.onBoardDisplays ?? [];
    if (derived.onBoardMatrix && derived.mcuId) {
      boardMatrix = { display: derived.onBoardMatrix, partId: derived.mcuId };
    }
  }

  // Ordering, as everywhere in this factory: adapter, then board, then target.
  // attachBoard is what arms the engine's logic capture AND seats every pin, so
  // a target built before it would read a board nothing has published to.
  const circuitParts = board.getParts?.() ?? board.parts ?? [];
  const gpioFeedback = pico2I2cPins.length > 0 || pico2FastGpio || opts.chipKind === 'microbit_v2' && circuitParts.some(({kind}) =>
    kind === 'keypad_4x4' || kind === '74hc165' || kind === 'mcp3008');
  const adapter = createLabwiredAdapter({ wasm, chipYaml, firmware, firmwareAddress, pins, clockHz, systemYaml, name,
    boardMatrix, gpioFeedback, pico2I2cPins, pico2FastGpio, extraSegments: opts.extraSegments,
    nrfI2c: opts.chipKind === 'microbit_v2' ? microbitI2cWiring(board, controllerId, pins) : undefined });
  adapter.attachBoard(board);
  const target = createLabwiredDebugTarget({ adapter,
    displays: onBoardDisplays.length ? onBoardDisplays : undefined });
  return { target, adapter, refusals };
}

// ─── Emulator target (8051 / STC12) ─────────────────────────────────────

async function createEmulatorTarget(opts) {
  const {
    wasm, board, hex, symbols,
    fosc = 11059200, vcc = 5.0, part,
  } = opts;

  if (!wasm) throw new Error('emulator target requires opts.wasm');
  if (!board) throw new Error('emulator target requires opts.board');

  // ─── ORDERING IS CRITICAL ──────────────────────────────────────────
  // emu_init re-callocs code memory. If the adapter is created after
  // loading the hex, the image is wiped and the CPU NOP-sleds to
  // whatever address a breakpoint sits at. The host sees a working
  // debugger pointing at the wrong block.
  //
  // Correct order:
  //   1. Create adapter (calls emu_init internally)
  //   2. Attach board
  //   3. Load hex (into the memory emu_init allocated)
  //   4. Create debug target (reads the loaded image)

  // 1. Adapter
  const adapter = createEmu8051Adapter(wasm, { fosc, vcc, part, mode: 'poll' });

  // 2. Attach board
  adapter.attachBoard(board ?? { advanceTo() {}, setPin() {}, readPin() { return 0; } });

  // 3. Load hex
  if (hex) {
    adapter.loadHex(hex);

    // Sanity: the reset vector should not be 0x0000 (empty memory)
    const resetHi = wasm._emu_get_code(0);
    const resetLo = wasm._emu_get_code(1);
    const resetAddr = (resetHi === 0x02) ? (wasm._emu_get_code(1) << 8 | wasm._emu_get_code(2)) : 0;
    if (resetHi === 0 && resetLo === 0) {
      console.warn(
        'Warning: reset vector is 0x0000 after loading hex. ' +
        'The image may not have loaded correctly.'
      );
    }
  }

  // 4. Debug target — import dynamically to avoid circular deps
  const { createEmu8051DebugTarget } = await import('./emu8051-debug.js');
  const target = createEmu8051DebugTarget(wasm, { symbols, adapter });

  return { target, adapter };
}

// ─── AVR target (ATmega328P via avr8js) ─────────────────────────────────

async function createAvr8jsTarget(kind, opts) {
  const {
    board, hex, symbols,
    clockHz, vcc, chip: requestedChip,
  } = opts;

  if (!board) throw new Error('avr8js target requires opts.board');

  // Map factory kind to chip name: 'avr8js' → 'atmega328p' (default)
  const chip = kind === 'atmega2560' ? 'atmega2560'
    : kind === 'attiny85' ? 'attiny85'
      : kind === 'attiny88' ? 'attiny88' : (requestedChip ?? 'atmega328p');

  // avr8js has no destructive init — order is flexible, but we follow the
  // same adapter-first, board-second, program-third pattern for consistency.

  // 1. Adapter (chip param selects pin map, ports, timers, etc.)
  const adapterOpts = { chip };
  if (clockHz != null) adapterOpts.clockHz = clockHz;
  if (vcc != null) adapterOpts.vcc = vcc;
  const adapter = createAvr8jsAdapter(adapterOpts);

  // 2. Attach board
  adapter.attachBoard(board);

  // 3. Load hex → parse to word-addressed Uint16Array → load into flash
  if (hex) {
    // Sized to the CHIP's flash, not the parser's ATmega328P default: a
    // 16384-word parse on an ATtiny's 4096-word progMem throws RangeError
    // "offset is out of bounds" at set() — the pendant's first crash once
    // the attach dispatch routed it here (2026-08-16) — and the 2560
    // needs it BIGGER. Neither direction can stay implicit.
    const words = parseIntelHex(hex, adapter.chip.flashWords * 2);
    adapter.loadProgram(words);

    // Sanity: AVR reset vector is at word 0. A JMP instruction starts with
    // 0x940C or 0x940E; an RJMP with 0xCxxx. All-zeros means empty flash.
    if (words[0] === 0) {
      console.warn(
        'Warning: flash word 0 is 0x0000 after loading hex. ' +
        'The image may not have loaded correctly.'
      );
    }
  }

  // 4. Debug target — the coordinator is writing createAvr8jsDebugTarget.
  //    Dynamic import so this file does not fail when the module does not
  //    exist yet. The factory returns { adapter } without a target in that
  //    case — the caller can still run the simulation, just not debug it.
  let target = null;
  try {
    const mod = await import('./avr8js-debug.js');
    if (mod.createAvr8jsDebugTarget) {
      target = mod.createAvr8jsDebugTarget(adapter, { symbols });
    }
  } catch {
    // avr8js-debug.js does not exist yet — adapter-only mode
  }

  return { target, adapter };
}

// ─── 6502 breadboard computer (Eater-style) ─────────────────────────────

// ─── Z80 (extracted: the cycle path must stay dynamically imported) ─────
//
// THE ADAPTER, NOT `{machine}`. The inline version here passed
// `{machine: adapter.machine}`, which carries the machine and drops everything
// else the target reads off the adapter -- the serial wrapper landed on a
// throwaway literal and adapter-derived refusals never fired. The extracted
// factory passes the adapter, which is why adopting it repairs that.
async function createZ80Target(opts) {
  const { createZ80Target: selectZ80Target } = await import('./z80-target-factory.js');
  return selectZ80Target(opts);
}

/**
 * The 8086 breadboard. Like the z80 and 6502 targets, a board is optional:
 * a machine whose only observable surface is the serial console has no pins
 * to publish, so a time-sync stub suffices. The 8255's pins are the reason
 * to pass a real one.
 */
async function createI8086Target(opts) {
  const { board, rom } = opts;
  const { createI8086Adapter } = await import('./i8086-adapter.js');
  // The 80286 kind reuses this whole path in the '80286' variant: merge it into
  // the config (defaulting to the 8086 breadboard) so the machine builds a 286.
  let config = opts.config;
  if (opts.variant) {
    const { BREADBOARD8086 } = await import('./i8086-machine.js');
    config = { ...(config ?? BREADBOARD8086), variant: opts.variant };
  }
  const adapter = createI8086Adapter({ config, rom, romAt: opts.romAt });
  // setPin() is NOT optional in this stub, and its absence was a real trap.
  // The adapter's onPinChange hook calls board.setPin() on the first 8255
  // output edge, and POST triggers one the moment it writes the PPI control
  // word -- so `createDebugTarget('i8086', {rom})` with no board threw
  // `board.setPin is not a function` before the machine executed anything.
  // A caller who just wants a machine has no reason to know that a null board
  // needs two methods rather than one.
  adapter.attachBoard(board ?? { advanceTo() {}, setPin() {} });

  let target = null;
  try {
    const mod = await import('./i8086-debug.js');
    if (mod.createI8086DebugTarget) {
      // THE ADAPTER, NOT `{machine}`. `createI8086DebugTarget(adapter, opts)`
      // reads THREE things off this argument -- `.machine`, `.sendSerial` and
      // `.unloggedBoardInputs()` -- and an object literal carries only the
      // first. Passing one silently disabled two declared guarantees in every
      // production build while both stayed green, because the two tests that
      // exercise them construct a real adapter and this call site does not.
      // Measured before the fix, at 56a49dc:
      //   replayRefusalReasons()  -> [] even with a sampling board attached
      //   adapter.sendSerial(b)   -> 0 facts recorded, byte reaches the machine
      // See test/factory-wires-the-adapter.test.mjs, which drives the FACTORY
      // rather than the constructor, because constructing it directly is what
      // let this in.
      target = mod.createI8086DebugTarget(adapter);
    }
  } catch { /* adapter-only mode */ }
  return { target, adapter };
}

/** py65mon-shaped config: RAM low, the $F000 MMIO console window
 *  carved out of high ROM — what Tali Forth 2 (public domain) and the
 *  whole py65 ecosystem target. */
const PY65MON = Object.freeze({
  clockHz: 1_000_000,
  regions: [
    { kind: 'ram', start: 0x0000, end: 0x7fff },
    { kind: 'rom', start: 0x8000, end: 0xefff },
    { kind: 'rom', start: 0xf008, end: 0xffff },
  ],
  chips: [{ kind: 'console', name: 'con1', at: 0xf000 }],
});

async function createEater6502Target(opts) {
  const { board, rom, symbols, config } = opts;

  // A board is required for pin-level runs; the py65mon console-only
  // shape (Tali Forth etc.), the gpascal serial-console shape, and the
  // wired-extractor path (opts.config from extract6502Machine — a bus
  // machine with no pin boundary) have no pins to publish, so a
  // time-sync stub suffices — same stance as the z80 target. A bare
  // ROM boot (opts.rom on the default Eater map) rides the same stub.
  if (!board && !opts.py65mon && !opts.gpascal && !config && !rom) {
    throw new Error('eater6502 target requires opts.board');
  }

  const { createM6502Adapter } = await import('./m6502-adapter.js');
  const adapterOpts = {};
  if (opts.py65mon) adapterOpts.config = PY65MON;
  // Gammon's G-Pascal board: VIA at $7FF0, bit-banged 4800-baud serial.
  // The ROM (MIT) is vendored at vendor/gpascal/gpascal.bin; callers in
  // environments with fetch/fs pass it via opts.rom like every ROM.
  if (opts.gpascal) {
    const { GPASCAL } = await import('./m6502-machine.js');
    adapterOpts.config = GPASCAL;
  }
  // Custom machine config — the wired-extractor path: the designer
  // circuit's bus wiring becomes {regions, chips} via extract6502Machine,
  // and the SAME machine the default preset builds grows video chips,
  // extra VIAs, whatever the wiring says. Default stays EATER6502.
  if (config) adapterOpts.config = config;
  if (rom) adapterOpts.rom = rom instanceof Uint8Array ? rom : new Uint8Array(rom);
  const adapter = createM6502Adapter(adapterOpts);
  if (rom) {
    // Set reset vector if the ROM image includes it at its natural position
    // ($FFFC/$FFFD relative to the ROM base). The adapter's loadRom + reset
    // in attachBoard handles this.
  }
  // Board-less machines still need attachBoard (it performs the reset
  // through $FFFC); the stub absorbs pin traffic the way the z80
  // target's stub absorbs time sync. setPin matters: a VIA in the
  // extracted config publishes pin edges even when nothing listens.
  adapter.attachBoard(board || { advanceTo() {}, setPin() {} });

  let target = null;
  try {
    const mod = await import('./m6502-debug.js');
    if (mod.createM6502DebugTarget) {
      target = mod.createM6502DebugTarget(adapter, { symbols });
    }
  } catch {
    // m6502-debug.js not available — adapter-only mode
  }

  // AN OPTIONAL CYCLE-PROVIDER BOUNDARY, INJECTED RATHER THAN IMPORTED.
  //
  // A consumer that selects between this fast target and an optional cycle
  // engine passes `opts.providerBoundary`, a function from the built target to
  // a boundary. This tree does not need a conditional provider — it needs
  // somewhere to put one — so nothing is imported here and the absence is the
  // default: with no hook the result is exactly what it was before, WITHOUT
  // null-valued keys, so a caller can tell "no boundary" from "a boundary that
  // refused".
  //
  // THE BOUNDARY IS DUCK-TYPED ON PURPOSE: used only as `.select(id)` returning
  // `{target, ...}`, which is what keeps the seam from dragging a type or a
  // helper across the boundary with it. `select` supplies its own default when
  // `cycleProvider` is undefined, so no provider id is named here.
  //
  // The SELECTION decides the target: a boundary may substitute a different one,
  // and returning the locally built target regardless would make the whole hook
  // decorative.
  if (!target || typeof opts.providerBoundary !== 'function') {
    return { target, adapter };
  }
  const providerBoundary = opts.providerBoundary(target);
  const providerSelection = providerBoundary.select(opts.cycleProvider);
  return { target: providerSelection.target, adapter, providerBoundary, providerSelection };
}

// ─── Pico target (RP2040 via rp2040js) ──────────────────────────────────

async function createRp2040jsTarget(opts) {
  const {
    board, program, symbols,
    clockHz = 125_000_000, vcc = 3.3,
  } = opts;

  if (!board) throw new Error('rp2040js target requires opts.board');

  // Same adapter-first, board-second, program-third pattern. The program
  // is Thumb halfwords into SRAM (the no-bootrom path) — hex/UF2-to-flash
  // arrives with the Pico compile route, whichever one the roadmap picks.
  const { createRp2040jsAdapter } = await import('./rp2040js-adapter.js');
  const adapter = createRp2040jsAdapter({ clockHz, vcc });
  adapter.attachBoard(board);
  if (program) adapter.loadProgram(program);

  // Debug target: the coordinator writes createRp2040jsDebugTarget next.
  // Until then the factory returns { adapter } without a target — the
  // caller can run the simulation, just not debug it.
  let target = null;
  try {
    const mod = await import('./rp2040js-debug.js');
    if (mod.createRp2040jsDebugTarget) {
      target = mod.createRp2040jsDebugTarget(adapter, { symbols });
    }
  } catch {
    // rp2040js-debug.js does not exist yet — adapter-only mode
  }

  return { target, adapter };
}

// ─── STM32F030 target (hand-rolled light tier) ──────────────────────────

async function createStm32F0Target(opts) {
  const {
    board, program, symbols, fixedClockHz, hseHz, ramAtReset,
  } = opts;

  if (!board) throw new Error('stm32f0 target requires opts.board');

  // The F0 image is a REAL flash image (vectors first, word 0 = SP,
  // word 1 = reset) — raw bytes, not the Pico's SRAM halfword trick.
  const { createStm32F0Adapter } = await import('./stm32-adapter.js');
  // The core clock follows the firmware's RCC setup; opts.clockHz is
  // refused by the adapter rather than silently pinning a fast clock.
  const adapter = createStm32F0Adapter({ program, fixedClockHz, hseHz, ramAtReset,
    ...(opts.clockHz !== undefined ? { clockHz: opts.clockHz } : {}) });
  adapter.attachBoard(board);

  // The debug target is the rp2040js one, unchanged: the adapter's
  // facade (bus + sram + clock) is the whole surface it consumes.
  const { createRp2040jsDebugTarget } = await import('./rp2040js-debug.js');
  const target = createRp2040jsDebugTarget(adapter, { symbols });

  return { target, adapter };
}

// ─── STM32G030 target (hand-rolled light tier) ──────────────────────────

async function createStm32G0Target(opts) {
  const {
    board, program, symbols, fixedClockHz, hseHz, ramAtReset,
  } = opts;

  if (!board) throw new Error('stm32g0 target requires opts.board');

  const { createStm32G0Adapter } = await import('./stm32-adapter.js');
  // The core clock follows the firmware's RCC setup; opts.clockHz is
  // refused by the adapter rather than silently pinning a fast clock.
  const adapter = createStm32G0Adapter({ program, fixedClockHz, hseHz, ramAtReset,
    ...(opts.clockHz !== undefined ? { clockHz: opts.clockHz } : {}) });
  adapter.attachBoard(board);

  const { createRp2040jsDebugTarget } = await import('./rp2040js-debug.js');
  const target = createRp2040jsDebugTarget(adapter, { symbols });

  return { target, adapter };
}

// ─── ESP8266 target (esp8266js, our fork) ───────────────────────────────

/**
 * The image is what the compiler's esp8266 target returns: a flash image
 * (0xE9 header), as bytes or as base64 text. The engine is loaded lazily
 * through loadEsp8266js, so no other kind pays for it; `opts.esp8266js` may
 * hand in a module the caller already has. Only firmware without Espressif
 * SDK code is offered (see esp8266js-adapter.js). A board is optional: the
 * serial port alone is a usable surface.
 *
 * @param {object} opts
 * @param {Uint8Array|string} opts.image  flash image, bytes or base64
 * @param {object} [opts.board]
 * @param {object} [opts.esp8266js]
 */
async function createEsp8266Target(opts = {}) {
  const image = esp8266ImageBytes(opts.image ?? opts.program);
  const [{ createEsp8266jsAdapter, loadEsp8266js }, { createEsp8266jsDebugTarget }] = await Promise.all([
    import('./esp8266js-adapter.js'), import('./esp8266js-debug.js'),
  ]);
  const esp8266js = opts.esp8266js || await loadEsp8266js();
  const adapter = createEsp8266jsAdapter({ esp8266js, image });
  adapter.attachBoard(opts.board || { advanceTo() {}, setPin() {} });
  return { target: createEsp8266jsDebugTarget(adapter), adapter };
}

/** Bytes from a Uint8Array or base64 text; anything else is refused by name. */
function esp8266ImageBytes(image) {
  if (image instanceof Uint8Array) return image;
  if (typeof image === 'string') {
    const text = image.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) {
      throw new Error('esp8266 target: opts.image text is not base64');
    }
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(text, 'base64'));
    return Uint8Array.from(atob(text), c => c.charCodeAt(0));
  }
  throw new Error('esp8266 target requires opts.image (a flash image: Uint8Array or base64)');
}

// ─── Serial target ───────────────────────────────────────────────────────

async function createSerialTarget(opts) {
  const { transport, timeoutMs } = opts;

  if (!transport) throw new Error('serial target requires opts.transport');

  const target = createSerialDebugTarget(transport, { timeoutMs });

  // Connect and discover capabilities
  try {
    await target.connect();
  } catch (e) {
    // Connection may fail — the target starts detached and the caller
    // can retry. Do not throw from the factory.
    console.warn(`Serial target connect failed: ${e.message}`);
  }

  return { target };
}

/**
 * The known target kinds — for the target picker UI.
 * @returns {Array<{kind: string, label: string, description: string}>}
 */
