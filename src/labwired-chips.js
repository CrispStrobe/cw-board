/**
 * Chip descriptors and header maps for the labwired (heavy) tier.
 *
 * The engine takes its machine definition as YAML at construction time, so a
 * consumer needs the text — and a browser cannot read a test fixture off disk.
 * This module is where that text lives for anything that ships.
 *
 * GENERATED, and gated. The content is the same bytes as
 * `test/fixtures/labwired/stm32f0-chip.yaml`, which the differential oracle
 * feeds to the labwired CLI. test/labwired-chips.test.mjs asserts they are
 * identical, because two copies of a machine definition that can drift is how
 * the browser tier and the oracle tier end up disagreeing about the silicon
 * while both look healthy. Edit the fixture; regenerate this with
 * `node scripts/gen-labwired-chips.mjs`.
 *
 * @module
 */

import { LABWIRED_CATALOG, LABWIRED_BOARDS } from './labwired-catalog.js';

/**
 * STM32F0 (F030-class), as the oracle and the browser tier both see it.
 *
 * Note every GPIO port carries `config.profile: stm32v2`. Without it
 * `type: stm32_gpioport` routes to labwired's STM32**F1** register map — CRL
 * @0x00, ODR @0x0C, BSRR @0x10 — while the F0 is MODER @0x00, ODR @0x14, BSRR
 * @0x18, so every output write lands on a different register and every pad
 * reads low forever with nothing erroring. See the fixture's own header for how
 * that was found.
 */
export const STM32F0_CHIP_YAML = `# LabWired - Firmware Simulation Platform
# Copyright (C) 2026 Andrii Shylenko
#
# This software is released under the MIT License.
# See the LICENSE file in the project root for full license information.

name: stm32f0
arch: arm
# WHY EVERY GPIO PORT CARRIES \`config.profile: stm32v2\`
#
# \`type: stm32_gpioport\` routes to labwired's STM32**F1** register map
# (CRL/CRH @0x00, ODR @0x0C, BSRR @0x10). The F0 is a V2-layout part —
# MODER @0x00, ODR @0x14, BSRR @0x18 — so without the profile every output
# write lands on a different register and the pads never move. It fails
# silently: the firmware runs, the UART talks, and the GPIO model simply
# reports every pad low forever.
#
# Found 2026-08-27 while building the boundary-A adapter, which is the first
# thing here that ever asked labwired for a PAD LEVEL. The oracle never
# noticed because it compares UART bytes and reassembles pin edges from raw
# BSRR *word writes* in the VCD — both layout-independent.
#
# Upstream's own onboarding configs have the same shape (stm32f0, stm32f072,
# stm32f4, stm32f746, stm32h743 all declare stm32_gpioport with no profile at
# V2-family base addresses).
flash:
  base: 134217728
  size: 256KB
ram:
  base: 536870912
  size: 64KB
peripherals:
- id: usart1
  type: stm32f7_usart
  bus: sysbus
  base_address: 1073821696
- id: usart2
  type: stm32f7_usart
  bus: sysbus
  base_address: 1073759232
- id: usart3
  type: stm32f7_usart
  bus: sysbus
  base_address: 1073760256
- id: usart4
  type: stm32f7_usart
  bus: sysbus
  base_address: 1073761280
- id: usart5
  type: stm32f7_usart
  bus: sysbus
  base_address: 1073762304
- id: usart6
  type: stm32f7_usart
  bus: sysbus
  base_address: 1073812480
- id: usart7
  type: stm32f7_usart
  bus: sysbus
  base_address: 1073813504
- id: gpioPortA
  type: stm32_gpioport
  bus: sysbus
  base_address: 1207959552
  config:
    profile: stm32v2
- id: gpioPortB
  type: stm32_gpioport
  bus: sysbus
  base_address: 1207960576
  config:
    profile: stm32v2
- id: gpioPortC
  type: stm32_gpioport
  bus: sysbus
  base_address: 1207961600
  config:
    profile: stm32v2
- id: gpioPortD
  type: stm32_gpioport
  bus: sysbus
  base_address: 1207962624
  config:
    profile: stm32v2
- id: gpioPortE
  type: stm32_gpioport
  bus: sysbus
  base_address: 1207963648
  config:
    profile: stm32v2
- id: gpioPortF
  type: stm32_gpioport
  bus: sysbus
  base_address: 1207964672
  config:
    profile: stm32v2
- id: i2c1
  type: stm32f7_i2c
  bus: sysbus
  base_address: 1073763328
- id: i2c2
  type: stm32f7_i2c
  bus: sysbus
  base_address: 1073764352
- id: spi1
  type: stm32spi
  bus: sysbus
  base_address: 1073819648
- id: spi2
  type: stm32spi
  bus: sysbus
  base_address: 1073756160
- id: timer1
  type: stm32_timer
  bus: sysbus
  base_address: 1073818624
- id: timer2
  type: stm32_timer
  bus: sysbus
  base_address: 1073741824
- id: timer3
  type: stm32_timer
  bus: sysbus
  base_address: 1073742848
  # ORACLE FIXTURE EDIT (2026-08-25): the upstream onboarding yaml wires
  # NO interrupts at all (the mature f103 config wires one per
  # peripheral) -- without this, TIM3's update event never pends the
  # NVIC and a tick-driven firmware hangs after its banner. IRQ 16 is
  # TIM3's position on the F0 (RM0360 Table 32), the same number the
  # firmware's vector table uses.
  irq: 16
- id: timer6
  type: stm32_timer
  bus: sysbus
  base_address: 1073745920
- id: timer7
  type: stm32_timer
  bus: sysbus
  base_address: 1073746944
- id: timer14
  type: stm32_timer
  bus: sysbus
  base_address: 1073750016
- id: timer15
  type: stm32_timer
  bus: sysbus
  base_address: 1073823744
- id: timer16
  type: stm32_timer
  bus: sysbus
  base_address: 1073824768
- id: timer17
  type: stm32_timer
  bus: sysbus
  base_address: 1073825792
- id: can
  type: stmcan
  bus: sysbus
  base_address: 1073767424
- id: rtc
  type: stm32f4_rtc
  bus: sysbus
  base_address: 1073752064
- id: rcc
  # RCC: the engine's RCC model, not a zero-reading stub. Generated F030
  # programs bring up HSI/2 -> PLL x12 = 48 MHz and spin on CR.PLLRDY and
  # CFGR.SWS (RM0360 6.2.3); the stub answered 0 forever. Profile stm32f0
  # (labwired-core #246, RM0360 6.4): the F1-shaped CR/CFGR map with the
  # ON->RDY pairs and the source-ready SW/SWS gate, plus CFGR2/CFGR3 and CR2
  # (HSI14ON -> HSI14RDY), with the F0 enable bits (AHBENR IOPAEN..IOPFEN
  # 17-22) reading back.
  type: rcc
  base_address: 1073876992
  config:
    profile: stm32f0
- id: flash_ctrl
  # FLASH interface (RM0360 3.5): ACR LATENCY / PRFTBE -> PRFTBS, KEYR, SR,
  # CR, AR, OBR, WRPR -- the RM0008 F1 map, so the engine's stm32f1 profile.
  # Without it the generated FLASH_ACR store hit unmapped memory and faulted.
  type: flash
  base_address: 1073881088
  size: 1KB
  config:
    profile: stm32f1
- id: DMA
  type: pythonperipheral
  bus: sysbus
  base_address: 1073872896
- id: adc
  type: stm32f0_adc
  bus: sysbus
  base_address: 1073816576
- id: crc
  type: stm32_crc
  bus: sysbus
  base_address: 1073885184
`;

/**
 * The F030 header pins the codegen can name, mapped to the engine's peripheral
 * ids. Deliberately the same set as `STM32F0_PINS` in stm32-adapter.js — the
 * two tiers must offer a project the SAME pins or a design that runs on one
 * silently loses I/O on the other.
 */
export const STM32F0_LABWIRED_PINS = (() => {
  const defs = {};
  for (let bit = 0; bit <= 7; bit++) defs[`PA${bit}`] = { peripheral: 'gpioPortA', pin: bit };
  defs.PA9 = { peripheral: 'gpioPortA', pin: 9 };
  defs.PA10 = { peripheral: 'gpioPortA', pin: 10 };
  defs.PB1 = { peripheral: 'gpioPortB', pin: 1 };
  return defs;
})();

/**
 * ADC channel per header pin. RM0360: ADC_IN`n` is the PA`n` pad for n = 0..7,
 * which is the same rule `stm32-adapter.js` uses on the light tier
 * (`onAnalogRead(ch) → board.readAnalog('PA'+ch)`). PA9/PA10/PB1 have no
 * channel on this part's cap, so they are absent rather than mapped to 0 —
 * an absent entry is what makes the bridge call an analog attachment on them
 * a refusal instead of silently reading channel 0.
 */
export const STM32F0_ADC_CHANNELS = (() => {
  const defs = {};
  for (let bit = 0; bit <= 7; bit++) defs[`PA${bit}`] = bit;
  return defs;
})();

/**
 * Pads the codegen can drive from a timer (TIM3 CH1/CH2/CH4 via AF1).
 *
 * Recorded for the bridge's benefit and DELIBERATELY not used to pick a
 * `board_io` kind: whether a pad is driven by a timer or by BSRR is a firmware
 * fact the netlist cannot see, and labwired reads `kind: pwm_output` and
 * `kind: led` through the identical `read_gpio_output` call anyway. Emitting
 * `pwm_output` from a wiring guess would be a claim the manifest cannot back.
 */
export const STM32F0_PWM_PINS = ['PA6', 'PA7', 'PB1'];

/** Everything a caller needs to stand up the F0 on the heavy tier. */
export const STM32F0 = {
  chipYaml: STM32F0_CHIP_YAML,
  pins: STM32F0_LABWIRED_PINS,
  adcChannels: STM32F0_ADC_CHANNELS,
  pwmPins: STM32F0_PWM_PINS,
  clockHz: 48_000_000,
  name: 'bw-stm32f0',
  /** The ADC peripheral id in the chip YAML above (`set_adc_value`'s target). */
  adcPeripheral: 'adc',
  /**
   * Our engine's board-part kinds that ARE this chip. `board-kinds.js`
   * registers `stm32f030`; bw-circuit-ui's canonical loader rewrites every
   * controller kind to the generic `mcu` before the netlist reaches the engine,
   * so the netlist alone cannot say which silicon it is — the caller passes the
   * kind, exactly as lite's device picker already knows it.
   */
  boardKinds: ['stm32f030'],
};

/** LabWired's proven AVR target is ATmega328P-class, not ATtiny88. */
export const ATMEGA328P_CHIP_YAML = `name: "atmega328p"
arch: "avr"
core: "avr8"
registers_count: 32
cpu_hz: 16_000_000
io_voltage_v: 5.0
gpio_input_thresholds:
  vil: 0.3
  vih: 0.6
flash:
  base: 0x00000000
  size: "32KB"
ram:
  base: 0x00000100
  size: "2KB"
peripherals:
  - id: "spi"
    type: "spi"
    base_address: 0x00010000
    size: "16"
  - id: "i2c"
    type: "i2c"
    base_address: 0x00010010
    size: "16"
  - id: "portb"
    type: "avr_gpio"
    base_address: 0x00010023
    size: "3"
  - id: "portc"
    type: "avr_gpio"
    base_address: 0x00010026
    size: "3"
  - id: "portd"
    type: "avr_gpio"
    base_address: 0x00010029
    size: "3"
  - id: "adc"
    type: "avr_adc"
    base_address: 0x00010030
    size: "16"
`;

export const ATMEGA328P_LABWIRED_PINS = (() => {
  const defs = {};
  for (let bit = 0; bit <= 7; bit++) defs[`D${bit}`] = { peripheral: 'portd', pin: bit };
  for (let bit = 0; bit <= 5; bit++) defs[`D${bit + 8}`] = { peripheral: 'portb', pin: bit };
  for (let bit = 0; bit <= 5; bit++) defs[`A${bit}`] = { peripheral: 'portc', pin: bit };
  return defs;
})();

export const ATMEGA328P_ADC_CHANNELS = (() => {
  const defs = {};
  for (let bit = 0; bit <= 5; bit++) defs[`A${bit}`] = bit;
  return defs;
})();

export const ATMEGA328P = {
  chipYaml: ATMEGA328P_CHIP_YAML,
  pins: ATMEGA328P_LABWIRED_PINS,
  adcChannels: ATMEGA328P_ADC_CHANNELS,
  pwmPins: [],
  clockHz: 16_000_000,
  name: 'bw-atmega328p',
  adcPeripheral: 'adc',
  boardKinds: ['arduino_uno'],
};

/** BBC micro:bit v2 / nRF52833, synchronized from labwired-core. */
export const NRF52833_CHIP_YAML = `# LabWired - Nordic nRF52833 Chip Descriptor
#
# Sources:
#   * Nordic nRF52833 Product Specification v1.7 (memory map §4.2.4; GPIO §6.8;
#     UARTE §6.33; peripheral instantiation table).
#   * Nordic nrfx MDK \`nrf52833.svd\` (peripheral base addresses + NVIC IRQ
#     numbers), the same vendor SVD that backs the nRF52840 register sweep.
#
# nRF52833 = Cortex-M4F, 64 MHz, 512 KB flash, 128 KB RAM, 42 GPIOs
# (P0.00-P0.31 + P1.00-P1.09). The peripheral map is an nRF52840 SUBSET: every
# block below shares nRF52833/nRF52840 silicon IP and IRQ number. The 52833
# omits QSPI and CryptoCell entirely, so neither is declared here even though
# nrf52840.yaml carries them. ACL is present (PS v1.7 ch. 6.3) but shares the
# NVMC window at 0x4001E000, which is what this descriptor declares.
name: "nrf52833"
arch: "arm"
core: "cortex-m4"
# Simulated core clock, Hz — see ChipDescriptor::cpu_hz. Self-timed devices
# scale their datasheet microseconds by it; a slower board overrides it.
# nRF52833 runs its Cortex-M4F at a fixed 64 MHz.
cpu_hz: 64_000_000

flash:
  base: 0x00000000
  size: "512KB"
ram:
  base: 0x20000000
  size: "128KB"
# Nordic nRF5 SDK / ArduinoCore-nRF5 errata probes read a reserved silicon
# fingerprint window at 0xF0000FE0 (nrf52_errata_16 etc.). Map a tiny
# zero-filled window so "not this rev" is honest — same pattern as
# configs/chips/nrf52840.yaml and configs/chips/nrf52832.yaml.
memory_regions:
  - name: "nrf_errata_probe"
    base: 0xF0000000
    size: "4KB"
peripherals:
  # Debug schemas point at the nRF52840 descriptors: these blocks are the same
  # Nordic IP at the same offsets (nrfx nrf52833.svd / nrf52840.svd agree), and
  # the schema is debugger decode metadata only — it models no register.
  #
  # DMA on this silicon is EasyDMA: there is NO central DMA controller, so no
  # instance id/type contains "dma" and the tier-1 row would read \`na\` from the
  # heuristic alone. The EasyDMA blocks below opt the class in explicitly via
  # \`tier1_classes: ["dma"]\` (crates/cli/src/tier1.rs reads it; every other
  # chip YAML is unaffected). The TIER1 \`dma\` check in
  # examples/tier1-fixture/nrf52833 proves EasyDMA descriptor semantics —
  # PTR/MAXCNT/AMOUNT and the transferred payload.
  - id: "uart0"
    type: "nrf52840_uart"
    base_address: 0x40002000
    size: "4KB"
    irq: 2
    config:
      debug_schema: "../peripherals/nrf52840/uart0.yaml"
      tier1_classes: ["dma"] # UARTE is an EasyDMA block
  # SPIM0/TWIM0 share 0x40003000; active peripheral selected by ENABLE (6=TWIM, 7=SPIM).
  - id: "i2c0"
    type: "nrf52840_serial"
    base_address: 0x40003000
    size: "4KB"
    irq: 3
    config:
      debug_schema: "../peripherals/nrf52840/twim0.yaml"
      tier1_classes: ["dma"] # TWIM is an EasyDMA block
  - id: "gpio0"
    type: "gpio"
    base_address: 0x50000000
    size: "2048B"
    config:
      debug_schema: "../peripherals/nrf52840/p0.yaml"
      profile: "nrf52"
  # P1 registers at block 0x50000300 + 0x500; no overlap with P0 PIN_CNF.
  - id: "gpio1"
    type: "gpio"
    base_address: 0x50000800
    size: "768B"
    config:
      debug_schema: "../peripherals/nrf52833/p1.yaml"
      profile: "nrf52"
      num_pins: 10
      reg_offset: 0x500
  - id: "uart1"
    type: "nrf52840_uart"
    base_address: 0x40028000
    size: "4KB"
    irq: 40
    config:
      debug_schema: "../peripherals/nrf52840/uarte1.yaml"
  - id: "clock"
    type: "nrf_clock"
    base_address: 0x40000000
    size: "4KB"
    irq: 0
    config:
      debug_schema: "../peripherals/nrf52840/clock.yaml"
  - id: "radio"
    type: "nrf52840_radio"
    base_address: 0x40001000
    size: "4KB"
    irq: 1
    config:
      debug_schema: "../peripherals/nrf52840/radio.yaml"
  - id: "twi1"
    type: "nrf52840_i2c"
    base_address: 0x40004000
    size: "4KB"
    irq: 4
    config:
      debug_schema: "../peripherals/nrf52840/twi1.yaml"
  - id: "nfct"
    type: "nrf52840_nfct"
    base_address: 0x40005000
    size: "4KB"
    irq: 5
    config:
      debug_schema: "../peripherals/nrf52840/nfct.yaml"
  - id: "gpiote"
    type: "nrf52840_gpiotasksevents"
    base_address: 0x40006000
    size: "4KB"
    irq: 6
    config:
      debug_schema: "../peripherals/nrf52840/gpiote.yaml"
  - id: "saadc"
    type: "nrf52840_saadc"
    base_address: 0x40007000
    size: "4KB"
    irq: 7
    config:
      debug_schema: "../peripherals/nrf52840/saadc.yaml"
      tier1_classes: ["dma"] # SAADC RESULT is an EasyDMA block
  - id: "timer0"
    type: "nrf52840_timer"
    base_address: 0x40008000
    size: "4KB"
    irq: 8
    config:
      peripheral_hz: 16000000
      debug_schema: "../peripherals/nrf52840/timer0.yaml"
  - id: "timer1"
    type: "nrf52840_timer"
    base_address: 0x40009000
    size: "4KB"
    irq: 9
    config:
      peripheral_hz: 16000000
      debug_schema: "../peripherals/nrf52840/timer1.yaml"
  - id: "timer2"
    type: "nrf52840_timer"
    base_address: 0x4000a000
    size: "4KB"
    irq: 10
    config:
      peripheral_hz: 16000000
      debug_schema: "../peripherals/nrf52840/timer2.yaml"
  - id: "rtc0"
    type: "nrf52840_rtc"
    base_address: 0x4000b000
    size: "4KB"
    irq: 11
    config:
      debug_schema: "../peripherals/nrf52840/rtc0.yaml"
  - id: "temp"
    type: "nrf52840_temp"
    base_address: 0x4000c000
    size: "4KB"
    irq: 12
    config:
      debug_schema: "../peripherals/nrf52840/temp.yaml"
  - id: "rng"
    type: "nrf52840_rng"
    base_address: 0x4000d000
    size: "4KB"
    irq: 13
    config:
      debug_schema: "../peripherals/nrf52840/rng.yaml"
  - id: "ecb"
    type: "nrf52840_ecb"
    base_address: 0x4000e000
    size: "4KB"
    irq: 14
    config:
      debug_schema: "../peripherals/nrf52840/ecb.yaml"
  # AAR and CCM share 0x4000f000 (SVD 52833/52840); the engine models the
  # AAR personality on this window.
  - id: "aar"
    type: "nrf52840_aar"
    base_address: 0x4000f000
    size: "4KB"
    irq: 15
    config:
      debug_schema: "../peripherals/nrf52840/aar.yaml"
  - id: "wdt"
    type: "nrf52840_watchdog"
    base_address: 0x40010000
    size: "4KB"
    irq: 16
    config:
      debug_schema: "../peripherals/nrf52840/wdt.yaml"
  - id: "rtc1"
    type: "nrf52840_rtc"
    base_address: 0x40011000
    size: "4KB"
    irq: 17
    config:
      debug_schema: "../peripherals/nrf52840/rtc1.yaml"
      num_cc: 4
  - id: "qdec"
    type: "nrf52840_qdec"
    base_address: 0x40012000
    size: "4KB"
    irq: 18
    config:
      debug_schema: "../peripherals/nrf52840/qdec.yaml"
  # COMP and LPCOMP share 0x40013000; the engine models the COMP personality.
  - id: "comp"
    type: "nrf52840_comp"
    base_address: 0x40013000
    size: "4KB"
    irq: 19
    config:
      debug_schema: "../peripherals/nrf52840/comp.yaml"
  - id: "egu0"
    type: "nrf52840_egu"
    base_address: 0x40014000
    size: "4KB"
    irq: 20
    config:
      debug_schema: "../peripherals/nrf52840/egu0.yaml"
  - id: "egu1"
    type: "nrf52840_egu"
    base_address: 0x40015000
    size: "4KB"
    irq: 21
    config:
      debug_schema: "../peripherals/nrf52840/egu1.yaml"
  - id: "egu2"
    type: "nrf52840_egu"
    base_address: 0x40016000
    size: "4KB"
    irq: 22
    config:
      debug_schema: "../peripherals/nrf52840/egu2.yaml"
  - id: "egu3"
    type: "nrf52840_egu"
    base_address: 0x40017000
    size: "4KB"
    irq: 23
    config:
      debug_schema: "../peripherals/nrf52840/egu3.yaml"
  - id: "egu4"
    type: "nrf52840_egu"
    base_address: 0x40018000
    size: "4KB"
    irq: 24
    config:
      debug_schema: "../peripherals/nrf52840/egu4.yaml"
  - id: "egu5"
    type: "nrf52840_egu"
    base_address: 0x40019000
    size: "4KB"
    irq: 25
    config:
      debug_schema: "../peripherals/nrf52840/egu5.yaml"
  - id: "timer3"
    type: "nrf52840_timer"
    base_address: 0x4001a000
    size: "4KB"
    irq: 26
    config:
      debug_schema: "../peripherals/nrf52840/timer3.yaml"
      num_cc: 6
  - id: "timer4"
    type: "nrf52840_timer"
    base_address: 0x4001b000
    size: "4KB"
    irq: 27
    config:
      debug_schema: "../peripherals/nrf52840/timer4.yaml"
      num_cc: 6
  - id: "pwm0"
    type: "nrf52840_pwm"
    base_address: 0x4001c000
    size: "4KB"
    irq: 28
    config:
      debug_schema: "../peripherals/nrf52840/pwm0.yaml"
      tier1_classes: ["dma"] # PWM sequence playback is EasyDMA from SEQ[].PTR
  - id: "pdm"
    type: "nrf52840_pdm"
    base_address: 0x4001d000
    size: "4KB"
    irq: 29
    config:
      debug_schema: "../peripherals/nrf52840/pdm.yaml"
  - id: "nvmc"
    type: "nrf52840_nvmc"
    base_address: 0x4001e000
    size: "4KB"
    config:
      debug_schema: "../peripherals/nrf52840/nvmc.yaml"
  - id: "ppi"
    type: "nrf52840_ppi"
    base_address: 0x4001f000
    size: "4KB"
    config:
      debug_schema: "../peripherals/nrf52840/ppi.yaml"
  - id: "mwu"
    type: "nrf52840_mwu"
    base_address: 0x40020000
    size: "4KB"
    irq: 32
    config:
      debug_schema: "../peripherals/nrf52840/mwu.yaml"
  - id: "pwm1"
    type: "nrf52840_pwm"
    base_address: 0x40021000
    size: "4KB"
    # nRF52833 PWM1_IRQn = 33 (SVD); 29 is PDM.
    irq: 33
    config:
      debug_schema: "../peripherals/nrf52840/pwm1.yaml"
  - id: "pwm2"
    type: "nrf52840_pwm"
    base_address: 0x40022000
    size: "4KB"
    irq: 34
    config:
      debug_schema: "../peripherals/nrf52840/pwm2.yaml"
  - id: "spi2"
    type: "nrf52840_spi"
    base_address: 0x40023000
    size: "4KB"
    irq: 35
    config:
      # Nordic SPIM, stated explicitly — \`SpiRegisterLayout\` derives Default =
      # Stm32, so omitting this would silently answer reads from the STM32 SPI
      # register map. Same trap documented in nrf52840.yaml.
      profile: "nrf52_spim"
      debug_schema: "../peripherals/nrf52840/spi2.yaml"
      tier1_classes: ["dma"] # SPIM is an EasyDMA block
  - id: "rtc2"
    type: "nrf52840_rtc"
    base_address: 0x40024000
    size: "4KB"
    irq: 36
    config:
      debug_schema: "../peripherals/nrf52840/rtc2.yaml"
      num_cc: 4
  - id: "i2s"
    type: "nrf52840_i2s"
    base_address: 0x40025000
    size: "4KB"
    irq: 37
    config:
      debug_schema: "../peripherals/nrf52840/i2s.yaml"
  - id: "usbd"
    type: "nrf52840_usbd"
    base_address: 0x40027000
    size: "4KB"
    irq: 39
    config:
      debug_schema: "../peripherals/nrf52840/usbd.yaml"
  - id: "pwm3"
    type: "nrf52840_pwm"
    base_address: 0x4002d000
    size: "4KB"
    irq: 45
    config:
      debug_schema: "../peripherals/nrf52840/pwm3.yaml"
  # SPIM3/SPIS3 — the "high-speed 32 MHz SPI" block. Only SPIM3 exists here:
  # there is no TWIM3 on this part (SVD 52833).
  - id: "spi3"
    type: "nrf52840_spi"
    base_address: 0x4002f000
    size: "4KB"
    irq: 47
    config:
      profile: "nrf52_spim"
      debug_schema: "../peripherals/nrf52840/spim3.yaml"
  - id: "ficr"
    type: "nrf52840_ficr"
    base_address: 0x10000000
    size: "4KB"
    config:
      debug_schema: "../peripherals/nrf52840/ficr.yaml"
  - id: "uicr"
    type: "nrf52840_uicr"
    base_address: 0x10001000
    size: "4KB"
    config:
      debug_schema: "../peripherals/nrf52840/uicr.yaml"
  # NVIC is part of the Cortex-M4F System Control Space, not a Nordic
  # peripheral — there is no nrf52833.svd entry and no nRF52-specific model.
  # The engine installs it for every Cortex-M chip regardless; declaring it
  # here is what makes the tier-1 \`irq\` class resolve to this chip's row
  # instead of \`na\` (same shape as stm32g071.yaml). IRQ numbers come from the
  # nrfx nrf52833.svd \`*_IRQn\` values on the peripherals above.
  - id: "nvic"
    type: "nvic"
    base_address: 0xE000E100
    size: "1KB"
`;

/**
 * micro:bit edge connector → nRF52833 package pin.  These values are the
 * `MICROBIT_PIN_P*` definitions in codal-microbit-v2's MIT-licensed
 * MicroBitIO.h, not the misleading edge-connector ordinal.
 */
export const MICROBIT_V2_LABWIRED_PINS = {
  p0: { peripheral: 'gpio0', pin: 2 }, p1: { peripheral: 'gpio0', pin: 3 },
  p2: { peripheral: 'gpio0', pin: 4 }, p3: { peripheral: 'gpio0', pin: 31 },
  p4: { peripheral: 'gpio0', pin: 28 }, p5: { peripheral: 'gpio0', pin: 14 },
  p6: { peripheral: 'gpio1', pin: 5 }, p7: { peripheral: 'gpio0', pin: 11 },
  p8: { peripheral: 'gpio0', pin: 10 }, p9: { peripheral: 'gpio0', pin: 9 },
  p10: { peripheral: 'gpio0', pin: 30 }, p11: { peripheral: 'gpio0', pin: 23 },
  p12: { peripheral: 'gpio0', pin: 12 }, p13: { peripheral: 'gpio0', pin: 17 },
  p14: { peripheral: 'gpio0', pin: 1 }, p15: { peripheral: 'gpio0', pin: 13 },
  p16: { peripheral: 'gpio1', pin: 2 }, p19: { peripheral: 'gpio0', pin: 26 },
  p20: { peripheral: 'gpio1', pin: 0 },
};

// Keep the published name used by the motion qualification tools.
export const NRF52833_MOTION_CHIP_YAML = NRF52833_CHIP_YAML;

const MICROBIT_V2_MATRIX = {
  externalDevicesYaml: [
    '  - id: "led_matrix"',
    '    type: "led-matrix-mux"',
    '    connection: "gpio0"',
    '    config:',
    '      row_pins: ["P0.21", "P0.22", "P0.15", "P0.24", "P0.19"]',
    '      col_pins: ["P0.28", "P0.11", "P0.31", "P1.05", "P0.30"]',
    '      row_active_high: true',
    '      col_active_high: false',
    '      cpu_hz: 64000000',
  ].join('\n'),
  displays: [{ id: 'led_matrix', type: 'led-matrix-mux' }],
  matrix: 'led_matrix',
};

export const MICROBIT_V2 = {
  chipYaml: NRF52833_CHIP_YAML,
  pins: MICROBIT_V2_LABWIRED_PINS,
  adcChannels: { p0: 0, p1: 1, p2: 2, p3: 7, p4: 4, p10: 6 },
  pwmPins: Object.keys(MICROBIT_V2_LABWIRED_PINS),
  clockHz: 64_000_000,
  flashOrigin: 0,
  name: 'bw-microbit-v2',
  adcPeripheral: 'saadc',
  boardKinds: ['microbit', 'microbit_v2', 'microbit_breakout'],
  supplyTerminals: ['3v_l', '3v_r', 'gnd_l', 'gnd_r'],
  // Devices ON the micro:bit module itself, on labwired's side of the pad:
  // the 5x5 LED matrix is wired to internal nRF pins no circuit part can reach,
  // and no cw-board model draws it. labwired-core's `led-matrix-mux` (its
  // configs/systems/microbit-v2.yaml, wiring from codal-microbit-v2
  // MicroBitIO.cpp) integrates it from the pads, including the GPIOTE-driven
  // columns, so the bench reads the engine's picture rather than a second model.
  onBoard: MICROBIT_V2_MATRIX,
  // Explicit selected hardware, never implied for the FXOS8700 variant.
  // Native engine source qualifies this polled subset; a WASM artifact must
  // separately pass the motion guest test before app pins are promoted.
  onBoardVariants: {
    lsm303agr: {
      ...MICROBIT_V2_MATRIX,
      chipYaml: NRF52833_MOTION_CHIP_YAML,
      externalDevicesYaml: [
        '  - id: "accelerometer"',
        '    type: "lsm303agr_accel"',
        '    connection: "i2c0"',
        '  - id: "magnetometer"',
        '    type: "lsm303agr_mag"',
        '    connection: "i2c0"',
        MICROBIT_V2_MATRIX.externalDevicesYaml,
      ].join('\n'),
      // The shared open-drain P0.25 IRQ and timed audio are not modeled here.
    },
  },
};

/** Adafruit PyBadge / ATSAMD51J19A, synchronized from labwired-core. */
export const ATSAMD51_CHIP_YAML = `# LabWired - Firmware Simulation Platform
# Copyright (C) 2026 Andrii Shylenko
#
# This software is released under the MIT License.
# See the LICENSE file in the project root for full license information.
#
# SIM-DERIVED SAMD51J19A descriptor for Adafruit Metro M4 bring-up.
# Not silicon-verified. Bench silicon may be ItsyBitsy M4 (SAMD51G19A);
# Playground pinout is Metro M4. QSPI, USB, NeoPixel, and unused SERCOMs
# are intentionally stubbed / omitted — only the MCU core, PORT, MCLK/GCLK,
# SERCOM1/3 UARTs and SysTick are modelled here.
# Pin labels follow Adafruit ArduinoCore-samd variants/metro_m4/variant.cpp.

name: "atsamd51j19a"
arch: "arm"
core: "cortex-m4"
cpu_hz: 120_000_000
flash:
  base: 0x00000000
  size: "512KB"
ram:
  base: 0x20000000
  size: "192KB"
# PyBadge's resident UF2 bootloader occupies the first 16 KiB. Raw MakeCode
# Arcade application payloads carry their vector table at this offset.
reset_vector_offset: 0x4000
pins:
  # SAM D51 PORT labels are group + bit. Keeping the full two-group map here
  # lets PyBadge firmware and every exposed Feather pad share one descriptor.
  PA0: { gpio: porta, bit: 0 }
  PA1: { gpio: porta, bit: 1 }
  PA2: { gpio: porta, bit: 2 }
  PA3: { gpio: porta, bit: 3 }
  PA4: { gpio: porta, bit: 4 }
  PA5: { gpio: porta, bit: 5 }
  PA6: { gpio: porta, bit: 6 }
  PA7: { gpio: porta, bit: 7 }
  PA8: { gpio: porta, bit: 8 }
  PA9: { gpio: porta, bit: 9 }
  PA10: { gpio: porta, bit: 10 }
  PA11: { gpio: porta, bit: 11 }
  PA12: { gpio: porta, bit: 12 }
  PA13: { gpio: porta, bit: 13 }
  PA14: { gpio: porta, bit: 14 }
  PA15: { gpio: porta, bit: 15 }
  # PyBadge Feather TX/RX — SERCOM1 PAD[0]/PAD[1].
  PA17: { gpio: porta, bit: 17, functions: [{ type: uart, peripheral: sercom1, role: rx }] }
  PA18: { gpio: porta, bit: 18 }
  PA19: { gpio: porta, bit: 19 }
  PA20: { gpio: porta, bit: 20 }
  PA21: { gpio: porta, bit: 21 }
  # D0 / RX — variant.cpp: PORTA 23 (SERCOM3/PAD[1]).
  PA23: { gpio: porta, bit: 23, functions: [{ type: uart, peripheral: sercom3, role: rx }] }
  # D1 / TX — variant.cpp: PORTA 22 (SERCOM3/PAD[0]).
  PA22: { gpio: porta, bit: 22, functions: [{ type: uart, peripheral: sercom3, role: tx }] }
  # Metro D13 LED / PyBadge Feather TX.
  PA16: { gpio: porta, bit: 16, functions: [{ type: gpio, peripheral: porta }, { type: uart, peripheral: sercom1, role: tx }] }
  PA24: { gpio: porta, bit: 24 }
  PA25: { gpio: porta, bit: 25 }
  PA26: { gpio: porta, bit: 26 }
  PA27: { gpio: porta, bit: 27 }
  PA28: { gpio: porta, bit: 28 }
  PA29: { gpio: porta, bit: 29 }
  PA30: { gpio: porta, bit: 30 }
  PA31: { gpio: porta, bit: 31 }
  PB0: { gpio: portb, bit: 0 }
  PB1: { gpio: portb, bit: 1 }
  PB2: { gpio: portb, bit: 2 }
  PB3: { gpio: portb, bit: 3 }
  PB4: { gpio: portb, bit: 4 }
  PB5: { gpio: portb, bit: 5 }
  PB6: { gpio: portb, bit: 6 }
  PB7: { gpio: portb, bit: 7 }
  PB8: { gpio: portb, bit: 8 }
  PB9: { gpio: portb, bit: 9 }
  PB10: { gpio: portb, bit: 10 }
  PB11: { gpio: portb, bit: 11 }
  PB12: { gpio: portb, bit: 12 }
  PB13: { gpio: portb, bit: 13 }
  PB14: { gpio: portb, bit: 14 }
  PB15: { gpio: portb, bit: 15 }
  PB16: { gpio: portb, bit: 16 }
  PB17: { gpio: portb, bit: 17 }
  PB18: { gpio: portb, bit: 18 }
  PB19: { gpio: portb, bit: 19 }
  PB20: { gpio: portb, bit: 20 }
  PB21: { gpio: portb, bit: 21 }
  PB22: { gpio: portb, bit: 22 }
  PB23: { gpio: portb, bit: 23 }
  PB24: { gpio: portb, bit: 24 }
  PB25: { gpio: portb, bit: 25 }
  PB26: { gpio: portb, bit: 26 }
  PB27: { gpio: portb, bit: 27 }
  PB28: { gpio: portb, bit: 28 }
  PB29: { gpio: portb, bit: 29 }
  PB30: { gpio: portb, bit: 30 }
  PB31: { gpio: portb, bit: 31 }
peripherals:
  - id: "mclk"
    type: "sam_mclk"
    base_address: 0x40000800
    size: "256B"
  - id: "gclk"
    type: "sam_gclk"
    base_address: 0x40001C00
    size: "1KB"
  - id: "porta"
    type: "gpio"
    base_address: 0x41008000
    size: "128B"
    config:
      profile: "sam_port"
  - id: "portb"
    type: "gpio"
    base_address: 0x41008080
    size: "128B"
    config:
      profile: "sam_port"
  # PyBadge Feather UART on PA16/PA17 (SERCOM1 PAD0/PAD1).
  # MCLK.APBAMASK bit 13; GCLK PCHCTRL[8] = SERCOM1_CORE.
  - id: "sercom1"
    type: "uart"
    base_address: 0x40003400
    size: "256B"
    irq: 50
    clock:
      controller: "mclk"
      reg: "APBAMASK"
      bit: 13
    config:
      profile: "sercom"
      gclk_id: 8
  - id: "systick"
    type: "systick"
    base_address: 0xE000E010
  # Serial1 — SERCOM3 on PA22/PA23 (variant.cpp Uart Serial1(&sercom3, ...)).
  # MCLK.APBBMASK bit 10; GCLK PCHCTRL[24] = SERCOM3_CORE (DS60001507).
  - id: "sercom3"
    type: "uart"
    base_address: 0x41014000
    size: "256B"
    irq: 58
    clock:
      controller: "mclk"
      reg: "APBBMASK"
      bit: 10
    config:
      profile: "sercom"
      gclk_id: 24
  - id: "usb"
    type: "stub"
    base_address: 0x41000000
    size: "1KB"
  - id: "qspi"
    type: "stub"
    base_address: 0x42003400
    size: "1KB"
`;

/** PyBadge header map. UART is on PB17/PB16, not PA17/PA16: the latter
 * are SCK/D5. Adafruit's CircuitPython pybadge/pins.c and Arduino
 * variants/pybadge_m4/variant.cpp agree; see docs/PORTABLE-GPIO.md. */
export const PYBADGE_LABWIRED_PINS = {
  a0: { peripheral: 'porta', pin: 2 }, a1: { peripheral: 'porta', pin: 5 },
  a2: { peripheral: 'portb', pin: 8 }, a3: { peripheral: 'portb', pin: 9 },
  a4: { peripheral: 'porta', pin: 4 }, a5: { peripheral: 'porta', pin: 6 },
  sck: { peripheral: 'porta', pin: 17 }, mosi: { peripheral: 'portb', pin: 23 },
  miso: { peripheral: 'portb', pin: 22 }, rx: { peripheral: 'portb', pin: 17 },
  tx: { peripheral: 'portb', pin: 16 }, sda: { peripheral: 'porta', pin: 12 },
  scl: { peripheral: 'porta', pin: 13 }, stemma_sda: { peripheral: 'porta', pin: 12 },
  stemma_scl: { peripheral: 'porta', pin: 13 }, d2: { peripheral: 'portb', pin: 3 },
  d3: { peripheral: 'portb', pin: 2 }, d5: { peripheral: 'porta', pin: 16 },
  d6: { peripheral: 'porta', pin: 18 }, free: { peripheral: 'portb', pin: 14 },
  d9: { peripheral: 'porta', pin: 19 }, d10: { peripheral: 'porta', pin: 20 },
  d11: { peripheral: 'porta', pin: 21 }, d12: { peripheral: 'porta', pin: 22 },
  d13: { peripheral: 'porta', pin: 23 },
};

export const PYBADGE = {
  chipYaml: ATSAMD51_CHIP_YAML,
  pins: PYBADGE_LABWIRED_PINS,
  adcChannels: { a0: 0, a1: 5, a2: 2, a3: 3, a4: 4, a5: 6 },
  pwmPins: ['d5', 'd6', 'd9', 'd13'],
  clockHz: 120_000_000,
  flashOrigin: 0,
  // MakeCode Arcade UF2 payloads begin after the resident 16 KiB bootloader.
  // Callers with a full-flash image can still override `firmwareAddress: 0`.
  firmwareOrigin: 0x4000,
  name: 'bw-pybadge',
  boardKinds: ['pybadge'],
};

/**
 * Classic ESP32 DevKit (ESP32-WROOM-32): the header's GPIOs, by pad number.
 * GPIO6..11 carry the module's flash and are not on the header; GPIO34..39 are
 * input-only (`SOC_GPIO_VALID_OUTPUT_GPIO_MASK`), GPIO37/38 are not bonded.
 */
export const ESP32_DEVKIT_LABWIRED_PINS = Object.fromEntries(
  [0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35, 36, 39]
    .map((n) => [`gpio${n}`, { peripheral: 'gpio', pin: n }]));

/**
 * Classic ESP32 (dual-core Xtensa LX6, 240 MHz). The engine builds this
 * machine in code (`configure_xtensa_esp32`), so the descriptor is the
 * catalog's copy of `configs/chips/esp32.yaml` at the wasm PIN — no second
 * fixture. Firmware is an Arduino-ESP32 ELF; `arduinoEsp32` has the adapter
 * install the engine's Arduino boot thunks. Every output pad can carry an
 * LEDC channel through the GPIO matrix (`analogWrite` / `ledcWrite`), whose
 * edges reach the circuit exactly like a GPIO write.
 */
export const ESP32_DEVKIT = {
  chipYaml: LABWIRED_CATALOG.esp32.chipYaml,
  pins: ESP32_DEVKIT_LABWIRED_PINS,
  adcChannels: {},
  pwmPins: Object.keys(ESP32_DEVKIT_LABWIRED_PINS).filter((n) => Number(n.slice(4)) < 34),
  clockHz: 240_000_000,
  // Flash XIP (I-cache) window; an ELF carries its own load addresses.
  flashOrigin: 0x400D0000,
  name: 'bw-esp32-devkit',
  boardKinds: ['esp32_devkit', 'esp32_devkitc', 'esp32'],
  arduinoEsp32: true,
};

/** The S040's actual H1 GPIOs; no LCD, touch, SD or memory pin is exposed. */
export const ESP32_4848S040_LABWIRED_PINS = Object.freeze(Object.fromEntries(
  [40, 44, 2, 43, 1].map(pin => [`gpio${pin}`, Object.freeze({ peripheral: 'gpio', pin })])));

/**
 * Exact S040 assembly, resolved from the same catalog as the engine build.
 * The trusted selector is mandatory: the ordinary raw-bin circuit route
 * must not silently stand up this display board without its internal devices.
 */
export const ESP32_4848S040 = {
  chipYaml: LABWIRED_CATALOG.esp32s3.chipYaml,
  pins: ESP32_4848S040_LABWIRED_PINS,
  adcChannels: {},
  pwmPins: [],
  clockHz: LABWIRED_CATALOG.esp32s3.clockHz,
  name: 'esp32-4848s040',
  boardKinds: ['esp32_4848s040'],
  supplyTerminals: ['gnd', 'gnd2', '5v'],
  physicalKindOnly: true,
  hostExternalGpio: true,
  requiresTrustedBoardId: 'esp32-4848s040',
  get onBoard () {
    const board = LABWIRED_BOARDS['esp32-4848s040'];
    if (!board) throw new Error('ESP32-4848S040 requires its qualified supplier catalog entry');
    const externalDevicesYaml = /^external_devices:\s*\n([\s\S]*?)(?=^\S|$(?![\s\S]))/m
      .exec(board.systemYaml)?.[1]?.trimEnd();
    if (!externalDevicesYaml) throw new Error('ESP32-4848S040 catalog has no internal devices');
    return { externalDevicesYaml, displays: board.displays };
  },
};

/**
 * STM32F103C8T6 Blue Pill descriptor: the pinned LabWired catalog chip YAML
 * (`configs/chips/stm32f103.yaml`), with its full GPIOA/GPIOB/GPIOC header
 * map. ADC1 channels are PA0..PA7 and PB0/PB1 per the F103 LQFP48 pinout.
 */
export const STM32F103_CHIP_YAML = LABWIRED_CATALOG.stm32f103.chipYaml;
export const STM32F103_LABWIRED_PINS = (() => {
  const defs = {};
  for (let bit = 0; bit <= 15; bit++) defs[`PA${bit}`] = { peripheral: 'gpioa', pin: bit };
  for (let bit = 0; bit <= 15; bit++) defs[`PB${bit}`] = { peripheral: 'gpiob', pin: bit };
  for (let bit = 13; bit <= 15; bit++) defs[`PC${bit}`] = { peripheral: 'gpioc', pin: bit };
  return defs;
})();
export const STM32F103_ADC_CHANNELS = Object.freeze({
  PA0: 0, PA1: 1, PA2: 2, PA3: 3, PA4: 4, PA5: 5, PA6: 6, PA7: 7,
  PB0: 8, PB1: 9,
});
export const STM32F103 = {
  chipYaml: STM32F103_CHIP_YAML,
  pins: STM32F103_LABWIRED_PINS,
  adcChannels: STM32F103_ADC_CHANNELS,
  pwmPins: ['PA6', 'PA7', 'PA8', 'PA9', 'PA10', 'PA11', 'PB0', 'PB1', 'PB6', 'PB7', 'PB8', 'PB9'],
  clockHz: LABWIRED_CATALOG.stm32f103.clockHz,
  flashOrigin: 0x08000000,
  name: 'bw-stm32f103',
  adcPeripheral: 'adc1',
  boardKinds: ['stm32f103', 'blue_pill', 'bluepill'],
};

/**
 * ESP32-C3-DevKitC-02: ESP32-C3 (RISC-V, 160 MHz) with the DevKitC header
 * GPIOs (0-10, 18-21), matching the esp32c3 runtime and the catalog chip YAML.
 */
export const ESP32C3_DEVKIT_LABWIRED_PINS = Object.freeze(
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 18, 19, 20, 21]
    .reduce((acc, n) => { acc[`gpio${n}`] = Object.freeze({ peripheral: 'gpio', pin: n }); return acc; }, {}),
);
export const ESP32C3_DEVKIT = {
  chipYaml: LABWIRED_CATALOG.esp32c3.chipYaml,
  pins: ESP32C3_DEVKIT_LABWIRED_PINS,
  adcChannels: { gpio0: 0, gpio1: 1, gpio2: 2, gpio3: 3, gpio4: 4 },
  pwmPins: Object.keys(ESP32C3_DEVKIT_LABWIRED_PINS),
  clockHz: LABWIRED_CATALOG.esp32c3.clockHz,
  flashOrigin: 0x42000000,
  name: 'bw-esp32c3-devkit',
  adcPeripheral: 'apb_saradc',
  boardKinds: ['esp32c3_devkit', 'esp32c3_devkitc', 'esp32c3'],
};

const PICO2 = {
  chipYaml: LABWIRED_CATALOG.rp2350.chipYaml,
  pins: Object.fromEntries([...Array.from({ length: 23 }, (_, pin) => pin), 25, 26, 27, 28]
    .map(pin => ['gp' + pin, { peripheral: 'sio', pin }])),
  clockHz: LABWIRED_CATALOG.rp2350.clockHz,
  flashOrigin: 0x10000000,
  name: 'bw-pico2',
  boardKinds: ['pi_pico'],
  physicalKindOnly: true,
  supplyTerminals: ['3v3', '3v3_en', 'vbus', 'vsys', 'agnd', 'adc_vref',
    ...Array.from({ length: 7 }, (_, index) => 'gnd_' + (index + 1))],
};

/** Board-part kind → heavy-tier chip. The one place a new chip gets added. */
export const LABWIRED_CHIPS = {
  stm32f030: STM32F0,
  stm32f103: STM32F103,
  blue_pill: STM32F103,
  bluepill: STM32F103,
  arduino_uno: ATMEGA328P,
  microbit_v2: MICROBIT_V2,
  microbit: MICROBIT_V2,
  pico2: PICO2,
  pybadge: PYBADGE,
  esp32: ESP32_DEVKIT,
  esp32_devkit: ESP32_DEVKIT,
  esp32_devkitc: ESP32_DEVKIT,
  esp32c3: ESP32C3_DEVKIT,
  esp32c3_devkit: ESP32C3_DEVKIT,
  esp32c3_devkitc: ESP32C3_DEVKIT,
  esp32_4848s040: ESP32_4848S040,
};
