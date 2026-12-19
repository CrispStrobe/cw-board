# Portable Z80 assembly

The assembler runs in Node and browsers. The source frontend places one
contiguous segment in 64 KiB. Language frontends can use the codec directly
to supply their own expression evaluator, passes and directives.

## Assemble a listing

```js
import {assembleZ80} from 'cw-board/z80-assemble.js';

const {entry, bytes, symbols, listing} = assembleZ80(`
    LD B,6
    LD HL,0
    LD DE,7
again: ADD HL,DE
    DJNZ again
    EXX
    LD HL,0
    RET`, {origin: 0x2000});
const memory = new Uint8Array(65536);
memory.set(bytes, entry);
```

The caller supplies the Z80 and a return frame. This program leaves 42 in
alternate HL and zero in main HL, as in the BBCZ80 multiplication lesson.
Changing 6 to 9 changes the second emitted byte and the product to 63.

- Write one instruction per line. A semicolon starts a comment. Define a
  label as `name:` or `.name` and reference it as `name`. Label names are
  case sensitive and may use ASCII letters, digits and underscores, with
  a letter or underscore first. Registers and conditions are reserved.
- Instructions, register names and conditions ignore case. Use the
  disassembler's syntax, including `EX AF,AF'`, `SUB B`, `ADD A,B` and
  `JP (IX)`. In memory operations `(IX)` is shorthand for `(IX+0)`.
- Use decimal, `$FF`, `&FF`, `%1010` or a label with an optional sign and
  one optional literal addend or subtraction. Parentheses denote indirection.
  Relative branches take destination addresses. Write `JR loop` to reach a
  label. Address subtraction wraps at 16 bits before the signed range check.
- The origin defaults to $2000. Every instruction and label must fit through
  $FFFF. Size is fixed by syntax, so forward and backward references take the
  same width. `symbols` maps names to addresses. Each `listing` row contains
  the one-based `line` and `column`, `address`, `mode` and instruction `bytes`.
- This frontend handles instructions and labels. Directives, macros,
  undocumented opcodes and derivative CPU instructions are out of scope.

## Encode within a language frontend

```js
import {parseZ80Instruction, encodeZ80} from 'cw-board/z80-asm.js';

const op = parseZ80Instruction('LD (IX-d%),value%', {line: 8, column: 3});
// op.mode is '(IX+d),n', op.size is 4, op.expressions is ['-d%', 'value%'].
// The host evaluates the two expressions in source order on each pass.
const bytes = encodeZ80({...op, pc: 0x2000, values: [-7, 42]}); // DD 36 F9 2A
```

Pass a single instruction after splitting labels, comments and statements.
The parser preserves expression case, nested calls and commas inside quoted
strings. `isZ80Reserved` checks names. The frozen `Z80_FORMS` table has 67
mnemonics and 477 operand templates. Each `Z80_FORMS[mnemonic][mode]` has
`fields` in expression order and a `bytes` template. Literal numbers are
fixed bytes, strings identify fields (`lo` and `hi` split a word), and
arrays hold opcode variants selected by an expression.

| Field | Accepted integer | Example |
| --- | --- | --- |
| `n` | 0…255 | `LD A,42`, `OUT (&80),A` |
| `nn` | 0…65535 | `LD HL,&3000`, `CALL sub` |
| `e` | Destination 0…65535 within −128…127 of the next instruction | `JR NZ,done` |
| `d` | −128…127 | `LD (IY-128),A` |
| `bit` | 0…7 | `BIT 3,(IX+5)` |
| `im` | 0, 1 or 2 | `IM 1` |
| `v` | Multiples of 8 from 0 to 56 | `RST &38` |

`AsmZ80Error` carries `line`, `column` and `code`. The codec reports
`ASM_MNEMONIC`, `ASM_MODE`, `ASM_OPERAND`, `ASM_PC`, `ASM_RANGE` or
`ASM_BRANCH`. Source assembly adds `ASM_UNDEFINED` and `ASM_DUPLICATE`.

## Coverage and reproduction

The 696 canonical encodings comprise 252 base, 248 CB, 56 ED, 39 DD,
39 FD, 31 DD CB and 31 FD CB forms. The count expands all bit numbers,
interrupt modes and restart vectors. The assembler uses $22 and $2A for
absolute HL transfers. It excludes redundant ED variants, ignored prefixes,
index halves, SLL and indexed CB forms that also write a register.

```sh
node --test test/z80-asm.test.mjs
SDASZ80=/path/to/sdasz80 node scripts/oracle-sdasz80.mjs
```

The first command checks literal vectors, independently enumerates the
seven opcode pages through the existing disassembler and runs routines on
the board CPU. It checks both edited operands of the multiplication and
table lessons as assembly bodies. The second command optionally compares
every encoding to an external assembler. It requires a local SDASZ80 and
fails if unavailable. With SDCC 4.5.0 the two listings matched at all 696
addresses and all 1,416 bytes. No external tool is bundled or required
for ordinary assembly.
