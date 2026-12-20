# NMOS 6502 and W65C02 assembly

Use `assemble6502` for the 151 documented NMOS forms or `assembleW65C02`
for the 212 WDC forms. Both work offline. Select the matching CPU when
executing the resulting image. There is no dependency on a desktop assembler or a BASIC interpreter.

## Assemble a source file

```js
import {assemble6502} from 'cw-board/m6502-assemble.js';

const source = `
    LDX #6
    LDA #0
loop: CLC
    ADC #7
    DEX
    BNE loop
    STA $3000
    RTS`;
const {entry, bytes, symbols, listing} = assemble6502(source, {origin: 0x2000});
const ram = new Uint8Array(65536);
ram.set(bytes, entry);
```

This assembles a contiguous segment. Call it as a subroutine with decimal
mode clear and a valid return address on the guest stack. It writes 42 at
$3000. The caller controls CPU execution and instruction limits.

- Origin defaults to $2000. Output must fit through $FFFF without wrapping.
- Write one instruction per line. Mnemonics and registers ignore case.
  Semicolons start comments. A label can be written as `name:` or `.name`
  and referenced as `name`. Labels are case sensitive.
- Operands accept decimal, `$FF`, `&FF`, `%1010` or a label, with an optional
  literal addend or subtraction. Immediates range from 0 to 255.
  A branch takes a destination address. The emitted displacement must fit
  −128 through +127 from the following instruction, including address wrap.
- Literal direct addresses use the shortest legal width. Symbolic addresses
  keep the widest legal width through both passes, including in zero page.
  Use a numeric address to force a short form. Use the codec for explicit
  widths. Parentheses enclosing a full address denote indirection.
- `BRK` emits a single opcode byte. The CPU reads the following signature
  byte too, so the disassembler displays both bytes.
- `symbols` is a Map from names to addresses. Each `listing` row carries the
  instruction's 1-based line and column, absolute address, mode and bytes.
  This frontend accepts instructions only. There are no directives, macros,
  or undocumented opcodes. CMOS extensions need the W65C02 entry point.

## Embed the instruction codec in another language

```js
import {parse6502Instruction, resolve6502Mode, encode6502} from 'cw-board/m6502-asm.js';

const ins = parse6502Instruction('STA code% + 31', {line: 8, column: 3});
// Evaluate ins.expression in the calling language.
const value = 0x201f;
const mode = resolve6502Mode({...ins, value});
const bytes = encode6502({...ins, mode, value, pc: 0x200c}); // 8D 1F 20
```

The frontend handles source splitting, comments, labels, expression syntax,
passes and any data directives. The codec leaves expression text intact,
including nested calls and commas in BASIC strings. An unindexed parenthesized
address means indirect addressing. For direct arithmetic write `addr+(i*2)`.
The caller decides whether an operand such as `A` can name a memory variable.

`NMOS6502_FORMS` is a frozen table indexed by uppercase mnemonic and exact
mode. The parser supplies `imp`, `acc`, `imm`, `rel`, `ind`, `izx` or `izy`
for implied, accumulator, immediate, relative, indirect, indexed indirect
and indirect indexed operands. Direct operands use `mem`, `memx` or `memy`.
`resolve6502Mode` selects the applicable zero-page form (`zp`, `zpx`, `zpy`)
or absolute form (`abs`, `abx`, `aby`). It prefers the widest legal form for
an unresolved value. Pass the selected mode explicitly to retain that width
on another pass. For implied and accumulator forms omit `value`.

`Asm6502Error` carries `line`, `column` and a stable `code`. The codec uses
`ASM_MNEMONIC`, `ASM_MODE`, `ASM_OPERAND`, `ASM_RANGE`, `ASM_BRANCH` and
`ASM_PC`. Source assembly also reports `ASM_DUPLICATE` and `ASM_UNDEFINED`.

## W65C02 extensions

Use matching assembler and call functions. The NMOS functions keep their
original instruction set even when both processors are used in the same page.

```js
import {assembleW65C02} from 'cw-board/m6502-assemble.js';
import {createW65C02Call} from 'cw-board/nmos6502-guest.js';

const {entry, bytes} = assembleW65C02(`
    STZ $70
    SMB3 $70
    BBS3 $70,ok
    LDA #0
    BRA done
ok: LDA #41
    INC A
done: STA $3000
    RTS`);
const memory = new Uint8Array(65536);
memory.set(bytes, entry);
const call = createW65C02Call({memory, pc: entry, executable: [[entry, entry + bytes.length]]});
const result = call.run();
console.log(result.a, memory[0x3000]); // 42 42
```

The low-level API exports `W65C02_FORMS`, `parseW65C02Instruction`,
`resolveW65C02Mode` and `encodeW65C02` from `m6502-asm.js`. Modes include
zero-page indirect (`zpi`), absolute indexed indirect (`iax`) and bit
branches (`zpr`). For `BBR0` through `BBR7` and `BBS0` through `BBS7`,
evaluate `expression` as a zero-page address and `targetExpression` as a
16-bit destination. Pass them as `value` and `target`, respectively.
The displacement is relative to PC + 3. Both expressions may contain
commas inside nested functions. Write `INC A` or `DEC A` for the accumulator.

All 212 documented forms assemble. The [bounded call](NMOS6502-GUEST.md#w65c02-calls)
runs 209 of them. Use the full machine when an interrupt or reset must
resume execution.

## Verification

```sh
node --test test/w65c02-asm.test.mjs test/w65c02-guest.test.mjs test/m6502-asm.test.mjs test/m6502-assemble.test.mjs test/w65c02-disasm-register.test.mjs test/kim1-cpu.test.mjs test/w65c02-disasm.test.mjs test/w65c02.test.mjs
```

The opcode sweep starts from the CPU's independent whitelist and decodes
sample bytes with the existing disassembler before assembling them again.
The tests also check exact bytes and addresses for a two-pass loop, run
an encoded arithmetic routine and cover error boundaries. External vector
checks in the existing processor tests require their optional local fixtures.
