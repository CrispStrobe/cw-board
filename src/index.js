/**
 * cw-board — the board layer between an emulated MCU and a circuit designer.
 *
 * Netlist, component models, pin resolution, instruments, and transducers.
 * Runtime dependencies: avr8js and rp2040js (both MIT), reached only through
 * the adapters that need them. Runs in a browser or Node; this file is the
 * browser entry and imports nothing from `node:` (gated by
 * test/package-consumable.test.mjs).
 *
 * @module cw-board
 */

export { BoardImpl, estimateTransientTmax, RESCUE_RUNG_ORDER } from './board.js';
export { createM68kMachine, M68K_BENCH } from './m68k-machine.js';
export { I8085Machine, Latch373 } from './i8085.js';
export { createI8085Adapter } from './i8085-adapter.js';
export { createI8085DebugTarget } from './i8085-debug.js';
export { Cdp1802Machine } from './cdp1802.js';
export { createCdp1802Adapter } from './cdp1802-adapter.js';
export { createCdp1802DebugTarget } from './cdp1802-debug.js';
export { M6821 } from './m6821.js';
export { BUS_CHIP_REGISTERS, createBusChip } from './bus-chips.js';
export { M6809Trainer, M6809_TRAINER } from './m6809-trainer.js';
export { createM6809Adapter } from './m6809-adapter.js';
export { createM6809DebugTarget } from './m6809-debug.js';
export { Tms1600, TMS1600_RAM_SIZE, TMS1600_ROM_SIZE, TMS1600_RESET_ADDRESS } from './tms1600.js';
export { extractCp1Machine } from './cp1-extract.js';
export { extractI8085Machine, extractCdp1802Machine, extractM6809Machine } from './classic-cpu-extract.js';
export { registerCp1Device, CP1_TERMINALS } from './devices/cp1.js';
export { registerCardiacDevice, CARDIAC_TERMINALS, cardiacInputWord } from './devices/cardiac.js';
export {
  CARDIAC_MODEL, CARDIAC_MEMORY_SIZE, CARDIAC_IO_LIMIT, CARDIAC_OPCODES,
  createCardiacMachine, parseCardiacProgram, formatCardiacProgram, formatCardiacWord,
  decodeCardiacWord, stepCardiacMachine, runCardiacMachine, resetCardiacMachine,
  controlCardiacMachine, enqueueCardiacInput, snapshotCardiacMachine, restoreCardiacMachine, onCardiacEvent
} from './cardiac-machine.js';
export { createCardiacAdapter } from './cardiac-adapter.js';
export { createCardiacDebugTarget } from './cardiac-debug.js';
export { pinThevenin, R_STRONG, R_QUASI_PULLUP } from './pin-model.js';
// The engine owns pin NAMES, so the consumers that audit netlist spellings
// have to be able to ask it which two names are one physical pin — a
// catalog gate that cannot ask reports a datasheet-true endpoint as
// invented. See pin-aliases.js; sb3-creator's bench-invariants gate is the
// caller that made this an export rather than an internal.
export { DUAL_FUNCTION_PINS, dualFunctionAlias, buildPinAliasTable } from './pin-aliases.js';
export {
  solveMNA, normalizeIntegrationMethod, JUNCTION_THERMAL_VOLTAGE,
  buildMosBatch, stampMosBatch,
} from './mna.js';
export { BSIM3_DEFAULTS, isBsim3Part, bsim3Params, bsim3Eval } from './mos-bsim3.js';
export { acSweep } from './ac.js';
export { inferNetlist, checkWiring } from './infer-netlist.js';
export { runTrace } from './scripted-mcu.js';
export {
  RC2014_CARD_NAMES, composeRc2014Circuit, circuitToNetlist,
} from './rc2014-cards.js';
export {
  TTL_TRACE_SCHEMA, TTL_MICROSTEPS, TTL_MEMORY_SIZE, TTL_STACK_DEPTH,
  TTL_OPCODES, TTL_OPCODE_NAMES, TTL_PORTS, decodeTtlInstruction,
  encodeTtlInstruction, assembleTtl, TtlMachine, createTtlMachine,
} from './ttl-toolchain.js';
export {
  createLab16PacketRadioBench,
  createLab19CompactFlashBench,
  createLab25FirstOrderBench,
  createLab26HarmonicOscillatorBench,
  createLab28MotorSpeedBench,
  createLab29PidThermalBench,
  createLab30PlcBench,
  createLab31CncStepperBench,
  createLab32LineFollowerBench,
  REAL_LAB_BENCHES,
} from './lab-benches.js';
export { runConformance, formatReport } from './conformance.js';
export { parseIntelHex } from './intel-hex.js';
export { createEmu8051Adapter, formatPollingLossReport } from './emu8051-adapter.js';
export { createEmu8051DebugTarget } from './emu8051-debug.js';
export { createDebugSession } from './debug-session.js';
export { validateNetlist, assertValidNetlist } from './validate.js';
export { runCircuitPreflight, summarizePreflight, buildSolverBlameDiagnostic } from './preflight.js';
export { createRemoteControl, JSONRPC_VERSION, RPC_ERROR } from './rcontrol.js';
export { NetlistBuilder } from './builder.js';
export { createSerialDebugTarget } from './serial-debug.js';
export { createStm32Isp } from './stm32-isp.js';
export { createDebugTarget, getTargetKinds, LABWIRED_KIND } from './debug-target-factory.js';
export {
  STM32F0_CHIP_YAML, STM32F0_LABWIRED_PINS, STM32F0_ADC_CHANNELS, STM32F0_PWM_PINS, STM32F0,
  STM32F103_CHIP_YAML, STM32F103_LABWIRED_PINS, STM32F103_ADC_CHANNELS, STM32F103,
  NRF52833_CHIP_YAML, MICROBIT_V2_LABWIRED_PINS, MICROBIT_V2,
  ATSAMD51_CHIP_YAML, PYBADGE_LABWIRED_PINS, PYBADGE,
  ESP32_DEVKIT_LABWIRED_PINS, ESP32_DEVKIT,
  ESP32C3_DEVKIT_LABWIRED_PINS, ESP32C3_DEVKIT, LABWIRED_CHIPS,
} from './labwired-chips.js';
export { buildLabwiredSystem, labwiredAdapterOptionsFor, refusalsFor, classifyAttachment } from './labwired-bridge.js';
export { registerDevice, unregisterDevice, getDevice, hasDevice, registeredKinds, initDeviceState } from './devices.js';
export { registerLogicGates } from './devices/logic-gates.js';
export { registerRelay } from './devices/relay.js';
export { registerDCMotor } from './devices/dc-motor.js';
export { registerServo } from './devices/servo.js';
export { registerTimer555 } from './devices/timer-555.js';
export { registerPowerDevices } from './devices/power.js';
export { registerSensors } from './devices/sensors.js';
export { registerHBridge } from './devices/h-bridge.js';
export { registerMotorDrivers } from './devices/motor-drivers.js';
export { registerDisplayDevices } from './devices/display.js';
export { registerDigitalICs } from './devices/digital-ics.js';
export { registerLogicChips } from './devices/chip-composer.js';
export { registerAnalogICs } from './devices/analog-ics.js';
export { registerMiscParts } from './devices/misc-parts.js';
export { registerNamedParts } from './devices/named-parts.js';
export { registerTier1Parts } from './devices/tier1-parts.js';
export { registerI2CParts } from './devices/i2c-parts.js';
export { registerBoardKinds } from './devices/board-kinds.js';
export { registerHD44780, createHD44780, hd44780Write8, hd44780Write4, hd44780ReadBF } from './devices/hd44780.js';
export { registerMcp23s17 } from './devices/mcp23s17.js';
export { registerPcd8544 } from './devices/pcd8544.js';
export { registerAdxl345 } from './devices/adxl345.js';
export { registerDs1621 } from './devices/ds1621.js';
export { registerW5500 } from './devices/w5500.js';
export { registerAllDevices } from './register-all.js';
export { registerAudioParts } from './devices/audio-parts.js';
export { registerMPU6050 } from './devices/mpu6050.js';
export { registerSSD1306, ssd1306Pixel } from './devices/ssd1306.js';
export { getMaxCurrent, CURRENT_RATINGS, PORT_LIMITS, aggregateCurrent, checkCurrentBudget } from './current-ratings.js';
export { R_INPUT_PULLUP } from './pin-model.js';
export { ControllerPanel, WIDGET_TYPES, WIDGET_DEFAULTS, DECORATION_TYPES } from './controller.js';
export { bindPanelToBoard, createControllerDriver } from './controller-binding.js';
export { ControllerExtension } from './controller-extension.js';
export { createControllerStageView, WIDGET_RENDER_INFO } from './controller-stage-view.js';
export { DataLogger } from './datalogger.js';
export { DataLoggerExtension } from './datalogger-extension.js';
export { STIMULUS_CATALOGUE, getStimulusParams, getStimulusKinds, getStimulusParts } from './stimulus-catalogue.js';
export { StimulusExtension } from './stimulus-extension.js';
export { runDcSweep, runAcSweep, correlateAt, logSpace } from './sweep.js';
// pin-functions.js is NODE-ONLY (it reads the bw-parts sibling checkout via
// node:fs) and is deliberately NOT exported here: this file is the browser
// entry, and a bundler handed a node:fs import fails the whole app build —
// the same lesson as vite-isms in runtime-agnostic modules, node flavour.
// Node-side consumers (tests, tooling) import './pin-functions.js' directly.
// Browser consumers get pin functions from bw-circuit-ui's VENDORED sidecar
// registry, which is the same bw-parts data through the sync pipeline.
export { describeMedia, applyMedia, parseIhex } from './machine-media.js';
export { createI80386Adapter } from './i80386-adapter.js';
export { parseDosboxConfig, resolveDosboxMedia } from './dosbox-config.js';
export {
  SpiceError, SpiceParseError, SpiceCycleError, SpiceConvergenceError, SpiceSingularMatrixError,
  parseSpiceLiteral, parseSpiceNumber, evaluateSpiceExpr, normalizeNodeName,
  parseSpiceNetlist, parseSpiceNetlistAsync, SpiceCircuit,
} from './spice-parser.js';
export {
  validateSpiceNetlist, compileSpiceToBoard, generateAcFrequencies,
  evaluateMeasures, simulateSpiceStream, simulateSpice,
  estimateAutoTmax, autoTmaxEstimate,
  analyzeLoopGain, analyzeStability, loopGainAnalysis,
} from './spice-sim.js';
export {
  analyzeHarmonicDistortion, computeThdPlusNoise, computeTHD, thdPlusNoise,
  solveSpiceTf, solveLoopGain, loopStability, computeStabilityMargins,
  stabilityMargins, generateLoopFrequencies, solveComplexDense,
} from './stability.js';
export {
  createSeededRng, runMonteCarlo, monteCarlo, runWorstCase, worstCaseTolerance,
  runTemperatureSupplyCorners, runCorners, runFmea, runSingleFaultFmea,
  analyzeFmea, runDerating, derating, runSpiceMcFmea, runMcFmea,
  DEFAULT_DERATING_RATINGS,
} from './spice-mc-fmea.js';
export {
  parseSExpr, importKicadSchematic, importAscSchematic, importEdaSchematic,
} from './eda-importers.js';
export {
  DEFAULT_OPEN_BYPASS_OHMS,
  DEFAULT_SHORT_BYPASS_OHMS,
  DEFAULT_MLCC_DC_BIAS_CURVE,
  DEFAULT_INDUCTOR_SAT_CURVE,
  DEFAULT_BATTERY_SOC_CURVE,
  evalPwlCurve,
  evalCapDCBias,
  evalInductorSaturation,
  evalBatterySocVoltage,
  stepJunctionThermal,
  createI2tFuse,
  createPptcBreaker,
  applyPartBypass,
  restorePartBypass,
  applyPartBypassToNetlist,
  parseRailVoltage,
  synthesizeRailSources,
  namespaceLibrarySubckts,
  namespaceLibrarySubcktsWithMap,
  computeGappedTransformer,
} from './spice-physics-ext.js';
