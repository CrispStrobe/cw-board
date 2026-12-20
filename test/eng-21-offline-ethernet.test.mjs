// ENG-21 · Offline Ethernet.
//
// Two 8086 PCs each get an extracted NE2000 card at 0320h-033Fh (the drawn
// 74HC138 I/O select), are attached to the existing Lan, and run assembled
// guest programs that initialise the NIC, transmit a known frame, poll the
// receive ring through remote DMA, and reply with a second known frame. A
// detached link drops delivery, and a duplicated card select names both
// devices. Nothing here touches a host network.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extract8086Machine } from '../src/i8086-extract.js';
import { I8086Machine } from '../src/i8086-machine.js';
import { assemble } from '../src/i8086-asm.js';
import { Lan } from '../src/net/lan.js';

const BASE = 0x320;
const MAC_A = [0x02, 0x00, 0x00, 0x80, 0x00, 0x0a];
const MAC_B = [0x02, 0x00, 0x00, 0x80, 0x00, 0x0b];
const ETH_TYPE = 0x88b5;
const frame = (dst, src, text) =>
  Uint8Array.from([...dst, ...src, (ETH_TYPE >> 8) & 0xff, ETH_TYPE & 0xff,
    ...Array.from(text, (c) => c.charCodeAt(0))]);
const REQUEST = frame(MAC_B, MAC_A, 'PING42');
const REPLY = frame(MAC_A, MAC_B, 'PONG99');

function ethernetCircuit({ extraEth = false } = {}) {
  const parts = [
    { id: 'cpu1', kind: 'i8086' },
    { id: 'ram1', kind: '62256' },
    { id: 'rom1', kind: '28c256' },
    { id: 'eth0', kind: 'ne2000' },
    ...(extraEth ? [{ id: 'eth1', kind: 'ne2000' }] : []),
    { id: 'dec1', kind: '74hc138' },
    { id: 'dec2', kind: '74hc138' },
    { id: 'nand1', kind: '74hc00' },
    { id: 'or1', kind: '74hc32' },
    { id: 'or2', kind: '74hc32' },
    { id: 'inv1', kind: '74hc04' },
    { id: 'gnd1', kind: 'gnd' },
    { id: 'vcc1', kind: 'vcc' },
  ];
  const wires = [];
  const w = (from, fromTerminal, to, toTerminal) =>
    wires.push({ from, fromTerminal, to, toTerminal });
  for (let i = 0; i < 15; i++) {
    w('cpu1', `a${i}`, 'ram1', `a${i}`);
    w('cpu1', `a${i}`, 'rom1', `a${i}`);
  }
  for (let i = 0; i < 8; i++) {
    w('cpu1', `d${i}`, 'ram1', `d${i}`);
    w('cpu1', `d${i}`, 'rom1', `d${i}`);
    w('cpu1', `d${i}`, 'eth0', `d${i}`);
    if (extraEth) w('cpu1', `d${i}`, 'eth1', `d${i}`);
  }
  // Memory decode: RAM 00000-1FFFF, ROM E0000-FFFFF.
  w('gnd1', 'gnd', 'dec1', 'g2ab');
  w('gnd1', 'gnd', 'dec1', 'g2bb');
  w('cpu1', 'mio', 'dec1', 'g1');
  w('cpu1', 'a17', 'dec1', 'a');
  w('cpu1', 'a18', 'dec1', 'b');
  w('cpu1', 'a19', 'dec1', 'c');
  w('dec1', 'y0b', 'ram1', 'csb');
  w('dec1', 'y7b', 'rom1', 'ceb');
  // I/O decode: 0320h-033Fh = A9=A8=1, A7=A6=0, A5=1, A10-A15=0.
  w('cpu1', 'mio', 'inv1', '1a');
  w('inv1', '1y', 'dec2', 'g1');
  w('cpu1', 'a8', 'nand1', '1a');
  w('cpu1', 'a9', 'nand1', '1b');
  w('nand1', '1y', 'dec2', 'g2ab');
  w('cpu1', 'a10', 'or1', '1a'); w('cpu1', 'a11', 'or1', '1b');
  w('cpu1', 'a12', 'or1', '2a'); w('cpu1', 'a13', 'or1', '2b');
  w('cpu1', 'a14', 'or1', '3a'); w('cpu1', 'a15', 'or1', '3b');
  w('or1', '1y', 'or1', '4a'); w('or1', '2y', 'or1', '4b');
  w('or1', '3y', 'or2', '1a'); w('or1', '4y', 'or2', '1b');
  w('or2', '1y', 'dec2', 'g2bb');
  w('cpu1', 'a5', 'dec2', 'a');
  w('cpu1', 'a6', 'dec2', 'b');
  w('cpu1', 'a7', 'dec2', 'c');
  w('dec2', 'y1b', 'eth0', 'csb');
  if (extraEth) w('dec2', 'y1b', 'eth1', 'csb');
  for (let i = 0; i < 5; i++) {
    w('cpu1', `a${i}`, 'eth0', `a${i}`);
    if (extraEth) w('cpu1', `a${i}`, 'eth1', `a${i}`);
  }
  return { parts, wires };
}

const hx = (n) => {
  if (n === 0) return '0';
  const hex = n.toString(16).toUpperCase();
  return `${/^[A-F]/.test(hex) ? '0' : ''}${hex}h`;
};
const out = (reg, value) => `MOV DX, ${hx(BASE + reg)}\nMOV AL, ${hx(value)}\nOUT DX, AL`;

function guestProgram({ mode, mac, txFrame }) {
  const init = `
    CLI
    XOR AX, AX
    MOV DS, AX
    ${out(0x00, 0x21)}          ; page 0, stop, abort DMA
    ${out(0x0e, 0x48)}          ; byte mode
    ${out(0x0a, 0)}             ; RBCR0
    ${out(0x0b, 0)}             ; RBCR1
    ${out(0x0c, 0x04)}          ; RCR: accept broadcast too
    ${out(0x0d, 0x02)}          ; internal loopback during setup
    ${out(0x01, 0x46)}          ; PSTART
    ${out(0x02, 0x80)}          ; PSTOP
    ${out(0x03, 0x46)}          ; BNRY
    ${out(0x07, 0xff)}          ; clear ISR
    ${out(0x0f, 0x0b)}          ; IMR
    ${out(0x00, 0x61)}          ; page 1
    ${mac.map((v, i) => out(0x01 + i, v)).join('\n    ')}
    ${out(0x07, 0x47)}          ; CURR
    ${out(0x00, 0x21)}          ; back to page 0, stopped
    ${out(0x0d, 0x00)}          ; normal operation
    ${out(0x00, 0x22)}          ; START
    MOV AL, 1
    MOV [0404h], AL             ; INIT marker
  `;
  const transmit = `
    ${out(0x00, 0x22)}
    ${out(0x08, 0x00)}          ; RSAR0
    ${out(0x09, 0x40)}          ; RSAR1 = card page 40h
    ${out(0x0a, REQUEST.length)}
    ${out(0x0b, 0x00)}
    ${out(0x00, 0x12)}          ; remote WRITE
    LEA SI, TXFRAME
    MOV CX, ${txFrame.length}
  COPY_${mode}:
    MOV AL, [SI]
    MOV DX, ${hx(BASE + 0x10)}
    OUT DX, AL
    INC SI
    DEC CX
    JNZ COPY_${mode}
    ${out(0x04, 0x40)}          ; TPSR
    ${out(0x05, txFrame.length & 0xff)}
    ${out(0x06, (txFrame.length >> 8) & 0xff)}
    ${out(0x00, 0x26)}          ; START | TXP
  `;
  const receive = `
  POLL_${mode}:
    ${out(0x00, 0x61)}          ; page 1, read CURR
    MOV DX, ${hx(BASE + 0x07)}
    IN AL, DX
    MOV BL, AL
    ${out(0x00, 0x22)}          ; page 0, still started
    MOV DX, ${hx(BASE + 0x03)}
    IN AL, DX                   ; BNRY
    INC AL                      ; page = BNRY + 1 (one small frame)
    CMP AL, BL
    JE POLL_${mode}             ; ring empty
    MOV BH, AL
    ; four-byte ring header
    ${out(0x08, 0x00)}
    ${out(0x09, 0x00)}
    MOV DX, ${hx(BASE + 0x09)}
    MOV AL, BH
    OUT DX, AL
    ${out(0x0a, 0x04)}
    ${out(0x0b, 0x00)}
    ${out(0x00, 0x0a)}          ; remote READ
    MOV DX, ${hx(BASE + 0x10)}
    IN AL, DX                   ; status
    IN AL, DX                   ; next page
    MOV BL, AL
    IN AL, DX                   ; length low
    MOV CL, AL
    IN AL, DX                   ; length high
    MOV CH, AL
    SUB CX, 4                   ; frame length without header
    ${out(0x08, 0x04)}          ; RSAR = data after header
    MOV DX, ${hx(BASE + 0x09)}
    MOV AL, BH
    OUT DX, AL
    MOV DX, ${hx(BASE + 0x0a)}
    MOV AL, CL
    OUT DX, AL
    MOV DX, ${hx(BASE + 0x0b)}
    MOV AL, CH
    OUT DX, AL
    ${out(0x00, 0x0a)}          ; remote READ
    MOV DI, 0500h               ; RXBUF
  READ_${mode}:
    MOV DX, ${hx(BASE + 0x10)}
    IN AL, DX
    MOV [DI], AL
    INC DI
    DEC CX
    JNZ READ_${mode}
    MOV DX, ${hx(BASE + 0x03)}
    MOV AL, BL
    DEC AL
    OUT DX, AL                  ; BNRY = next - 1
  `;
  const body = mode === 'send'
    ? `${transmit}
    MOV AL, 1
    MOV [0400h], AL             ; TXSENT
${receive}
    MOV AL, 1
    MOV [0401h], AL             ; REPLY RING CONSUMED
  DONE_send:
    JMP DONE_send
  TXFRAME: DB ${Array.from(txFrame).map((b) => hx(b)).join(',')}`
    : `${receive}
    MOV AL, 1
    MOV [0402h], AL             ; REQUEST RING CONSUMED
${transmit}
    MOV AL, 1
    MOV [0403h], AL             ; REPLY SENT
  DONE_recv:
    JMP DONE_recv
  TXFRAME: DB ${Array.from(txFrame).map((b) => hx(b)).join(',')}`;
  return `${init}\n${body}`;
}

function buildGuest({ mode, mac, txFrame }) {
  return assemble(guestProgram({ mode, mac, txFrame }), { variant: '80186' }).bytes;
}

function makePc({ lan = null, mac, mode, txFrame }) {
  const extraction = extract8086Machine(ethernetCircuit());
  assert.ok(extraction.ok, extraction.reasons.join('; '));
  const ethCfg = extraction.chips.find((c) => c.kind === 'ne2000');
  ethCfg.mac = mac.slice();
  const machine = new I8086Machine({
    clockHz: 5_000_000,
    regions: extraction.regions,
    chips: extraction.chips,
  });
  const img = buildGuest({ mode, mac, txFrame });
  machine.mem.set(img, 0x100);
  machine.cpu.cs = 0;
  machine.cpu.ip = 0x100;
  machine.cpu.ss = 0;
  machine.cpu.sp = 0xfffe;
  if (lan) lan.attach(machine.chips.eth0);
  return { extraction, machine, card: machine.chips.eth0 };
}

const byteAt = (m, a) => m.mem[a & 0xfffff];
const bytesAt = (m, a, n) => Uint8Array.from({ length: n }, (_, i) => byteAt(m, a + i));

describe('ENG-21 — offline Ethernet', () => {
  it('extracts a drawn NE2000 card at 0320h with its five address lines', () => {
    const { extraction, card } = makePc({ mac: MAC_A, mode: 'send', txFrame: REQUEST });
    const cfg = extraction.chips.find((c) => c.kind === 'ne2000');
    assert.equal(cfg.name, 'eth0');
    assert.equal(cfg.at, 0x320);
    assert.equal(cfg.span, 32);
    assert.ok(extraction.lines.some((l) => /CHIP eth0 = NE2000 AT PORT 0320h/.test(l)));
    assert.deepEqual(card.par, MAC_A, 'the guest programmed the MAC through page 1');
  });

  it('two PCs exchange a known frame and reply through the receive rings, offline', () => {
    const lan = new Lan({ name: 'offline-test' });
    const a = makePc({ lan, mac: MAC_A, mode: 'send', txFrame: REQUEST });
    const b = makePc({ lan, mac: MAC_B, mode: 'recv', txFrame: REPLY });
    assert.equal(a.card.link, lan);
    assert.equal(b.card.link, lan);

    // Bring B up before A transmits, so its NIC is started and listening.
    let bInit = 0;
    while (!byteAt(b.machine, 0x404) && bInit++ < 20_000) b.machine.step();
    assert.ok(byteAt(b.machine, 0x404), 'B finished initialising its NIC');

    let steps = 0;
    while (!(byteAt(a.machine, 0x401) && byteAt(b.machine, 0x403)) && steps++ < 200_000) {
      a.machine.step();
      b.machine.step();
    }
    assert.ok(steps < 200_000, 'the guest exchange completed');
    assert.equal(byteAt(b.machine, 0x402), 1, 'B consumed the request from its receive ring');
    assert.equal(byteAt(a.machine, 0x400), 1, 'A sent the request');
    assert.equal(byteAt(a.machine, 0x401), 1, 'A consumed the reply from its receive ring');
    assert.equal(byteAt(b.machine, 0x403), 1, 'B sent the reply');

    const gotRequest = bytesAt(b.machine, 0x500, 60);
    const gotReply = bytesAt(a.machine, 0x500, 60);
    assert.deepEqual(Array.from(gotRequest.subarray(0, REQUEST.length)), Array.from(REQUEST),
      'B received the known request frame');
    assert.deepEqual(Array.from(gotRequest.subarray(REQUEST.length)), new Array(60 - REQUEST.length).fill(0),
      'the wire padded the short frame to 60 bytes with zeros');
    assert.deepEqual(Array.from(gotReply.subarray(0, REPLY.length)), Array.from(REPLY),
      'A received the known reply frame');
    assert.deepEqual(Array.from(gotReply.subarray(REPLY.length)), new Array(60 - REPLY.length).fill(0));

    // The receive rings advanced and the cards stayed on the offline LAN.
    assert.equal(b.card.curr, 0x48);
    assert.equal(b.card.bnry, 0x47);
    assert.equal(a.card.curr, 0x48);
    assert.equal(a.card.bnry, 0x47);
    assert.ok(a.card.isr & 0x01, 'A raises PRX for the reply');
    assert.ok(b.card.isr & 0x01, 'B raises PRX for the request');
    assert.deepEqual(lan.counters, { sent: 2, delivered: 2, refused: 0 });
    assert.equal(lan.taps.length, 0);
  });

  it('a disconnected link prevents delivery to the detached PC', () => {
    const lan = new Lan();
    const a = makePc({ lan, mac: MAC_A, mode: 'send', txFrame: REQUEST });
    const b = makePc({ lan, mac: MAC_B, mode: 'recv', txFrame: REPLY });
    lan.detach(b.card);
    assert.equal(b.card.link, null, 'detached card has no link');

    let steps = 0;
    while (!byteAt(b.machine, 0x404) && steps++ < 20_000) b.machine.step();
    while (!byteAt(a.machine, 0x400) && steps++ < 40_000) a.machine.step();
    assert.equal(byteAt(a.machine, 0x400), 1, 'A still transmitted onto its wire');
    for (let i = 0; i < 5000; i++) b.machine.step();
    assert.equal(byteAt(b.machine, 0x402), 0, 'B never received a frame');
    assert.equal(byteAt(a.machine, 0x401), 0, 'A never received a reply');
    assert.deepEqual(Array.from(bytesAt(b.machine, 0x500, 8)), new Array(8).fill(0));
    assert.equal(b.card.isr & 0x01, 0, 'B PRX is clear');
    assert.equal(b.card.curr, 0x47, 'B CURR did not move');
    assert.equal(lan.counters.delivered, 0);
  });

  it('an overlapping drawn port window names both devices', () => {
    const extraction = extract8086Machine(ethernetCircuit({ extraEth: true }));
    assert.equal(extraction.ok, false);
    assert.match(extraction.reasons.join('; '), /port-space contention at port 0320h: eth0 and eth1/);
  });
});
