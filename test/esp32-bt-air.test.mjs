import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resetAir, joinAir, airSend, leaveAir } from '../src/air.js';
import {
    Esp32BtAirAdapter,
    MouldKingVirtualReceiver,
    VirtualGattNusPeer,
    VirtualEv3BrickPeer,
    LINK_EVENT,
    LINK_ACTION,
    ADV_EVENT_TYPE,
    LE_HANDLE_MIN,
    LE_HANDLE_MAX,
    BREDR_HANDLE_MIN,
    L2CAP_CID_SIGNALING,
    L2CAP_CID_ATT,
    L2CAP_PSM_SDP,
    L2CAP_PSM_RFCOMM,
    BRICKWRIGHT_NUS,
    MOULD_KING_COMPANY_ID,
    encodeLinkEvent,
    decodeLinkEvent,
    encodeLinkAction,
    decodeLinkAction,
    encodeMouldKingAdv,
    decodeMouldKingAdv,
    parseBleAdStructures,
    buildRfcommFrame,
    parseRfcommFrame,
    formatBtAddr,
    parseBtAddr,
} from '../src/esp32-bt-air.js';

/** Minimal mock esp32sim Wasm BT bridge (JS queue form). */
function createMockWasmBridge() {
    const outQueue = []; // LinkEvent binary frames from controller -> host
    const inQueue = [];  // LinkAction binary frames from host -> controller
    return {
        outQueue,
        inQueue,
        pushEvent(ev) {
            outQueue.push(ev instanceof Uint8Array ? ev : encodeLinkEvent(ev));
        },
        drainActions() {
            const items = inQueue.splice(0, inQueue.length);
            return items.map((raw) => decodeLinkAction(raw));
        },
        wasm: {
            esp32sim_bt_take() {
                return outQueue.shift() ?? null;
            },
            esp32sim_bt_inject(bytes) {
                inQueue.push(new Uint8Array(bytes));
                return 0;
            },
        },
    };
}

/** Raw Wasm linear-memory ABI mock verifying esp32sim_bt_take/ptr/alloc/inject/free. */
function createLinearMemoryWasmBridge() {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const view = new Uint8Array(memory.buffer);
    const outQueue = [];
    const inQueue = [];
    let lastTakePtr = 1024;
    let allocCursor = 4096;
    const freed = [];

    return {
        outQueue,
        inQueue,
        freed,
        pushEvent(ev) {
            outQueue.push(ev instanceof Uint8Array ? ev : encodeLinkEvent(ev));
        },
        drainActions() {
            return inQueue.splice(0, inQueue.length).map((raw) => decodeLinkAction(raw));
        },
        wasm: {
            memory,
            esp32sim_bt_take(_emuPtr) {
                const next = outQueue.shift();
                if (!next) return 0;
                view.set(next, lastTakePtr);
                return next.length;
            },
            esp32sim_bt_ptr(_emuPtr) {
                return lastTakePtr;
            },
            esp32sim_alloc(len) {
                const ptr = allocCursor;
                allocCursor += (len + 7) & ~7;
                return ptr;
            },
            esp32sim_free(ptr, len) {
                freed.push({ ptr, len });
            },
            esp32sim_bt_inject(_emuPtr, ptr, len) {
                inQueue.push(view.slice(ptr, ptr + len));
                return 0;
            },
        },
    };
}

function u16le(b, off) {
    return b[off] | (b[off + 1] << 8);
}

describe('Esp32BtAirAdapter — wire codec & Wasm linear-memory ABI', () => {
    it('roundtrips LinkEvent and LinkAction binary frames cleanly', () => {
        const adv = encodeMouldKingAdv({ version: '4.0', channels: { A: 1, B: -1, C: 0, D: 0.5 } });
        const ev = decodeLinkEvent(encodeLinkEvent({ type: LINK_EVENT.ADVERTISING, adv, scanResponse: [1, 2, 3] }));
        assert.equal(ev.type, LINK_EVENT.ADVERTISING);
        assert.deepEqual(ev.adv, adv);
        assert.deepEqual(ev.scanResponse, new Uint8Array([1, 2, 3]));

        const act = decodeLinkAction(encodeLinkAction({
            type: LINK_ACTION.ADV_REPORT,
            eventType: ADV_EVENT_TYPE.ADV_NONCONN_IND,
            addrType: 1,
            addr: 'AA:BB:CC:DD:EE:FF',
            rssi: -62,
            adv,
            scanResponse: [],
        }));
        assert.equal(act.type, LINK_ACTION.ADV_REPORT);
        assert.equal(act.eventType, ADV_EVENT_TYPE.ADV_NONCONN_IND);
        assert.equal(formatBtAddr(act.addr), 'AA:BB:CC:DD:EE:FF');
        assert.equal(act.rssi, -62);
        assert.deepEqual(act.adv, adv);
    });

    it('supports raw Wasm linear-memory esp32sim_bt_take/ptr/alloc/inject/free', () => {
        const band = 'wasm-abi';
        resetAir(`ble:adv:${band}`);
        resetAir(`ble:gatt:${band}`);
        resetAir(`btc:rfcomm:${band}`);

        const bridge = createLinearMemoryWasmBridge();
        const adapter = new Esp32BtAirAdapter({ wasm: bridge.wasm, emuPtr: 0x100, band });
        const peer = new VirtualGattNusPeer({ addr: '11:22:33:44:55:66', name: 'MemPeer', band });

        bridge.pushEvent({ type: LINK_EVENT.SCAN, active: true });
        assert.equal(adapter.poll(), 1);

        const actions = bridge.drainActions();
        assert.equal(actions.length, 1);
        assert.equal(actions[0].type, LINK_ACTION.ADV_REPORT);
        assert.equal(formatBtAddr(actions[0].addr), '11:22:33:44:55:66');
        assert.equal(bridge.freed.length, 1, 'allocated Wasm buffer is freed after inject');

        peer.dispose();
        adapter.dispose();
    });
});

describe('Esp32BtAirAdapter — ble:adv & Mould King 4.0/6.0 0xFFF0', () => {
    it('delivers Mould King 4.0 and 6.0 0xFFF0 BLE advertisements over air.js', () => {
        const band = 'mk-test';
        resetAir(`ble:adv:${band}`);
        resetAir(`ble:gatt:${band}`);
        resetAir(`btc:rfcomm:${band}`);

        const bridge = createMockWasmBridge();
        const adapter = new Esp32BtAirAdapter({ wasm: bridge.wasm, addr: 'E5:32:00:00:00:01', band });
        const updates = [];
        const mkHub = new MouldKingVirtualReceiver({
            addr: 'MK:40:00:00:00:01',
            band,
            onMotorUpdate: (u) => updates.push(u),
        });

        // 1) Mould King 4.0 (4 channels A..D)
        const mk4Adv = encodeMouldKingAdv({
            version: '4.0',
            channels: { A: 1.0, B: -1.0, C: 0.0, D: 4 / 7 },
        });
        assert.ok(mk4Adv.length <= 31, 'BLE ADV fits in 31 bytes');
        bridge.pushEvent({ type: LINK_EVENT.ADVERTISING, adv: mk4Adv, scanResponse: [] });
        assert.equal(adapter.poll(), 1);

        assert.equal(updates.length, 1);
        assert.equal(mkHub.version, '4.0');
        assert.equal(updates[0].companyId, MOULD_KING_COMPANY_ID);
        assert.equal(updates[0].fromAddr, 'E5:32:00:00:00:01');
        assert.ok(Math.abs(mkHub.channels.A - 1.0) < 1e-6);
        assert.ok(Math.abs(mkHub.channels.B - (-1.0)) < 1e-6);
        assert.equal(mkHub.channels.C, 0);
        assert.ok(Math.abs(mkHub.channels.D - (4 / 7)) < 1e-6);

        // 2) Mould King 6.0 (6 channels A..F)
        const mk6Adv = encodeMouldKingAdv({
            version: '6.0',
            channels: { A: 3 / 7, B: -2 / 7, C: 1.0, D: 0, E: -1.0, F: 5 / 7 },
        });
        assert.ok(mk6Adv.length <= 31);
        bridge.pushEvent({ type: LINK_EVENT.ADVERTISING, adv: mk6Adv, scanResponse: [] });
        adapter.poll();

        assert.equal(mkHub.version, '6.0');
        assert.ok(Math.abs(mkHub.channels.A - (3 / 7)) < 1e-6);
        assert.ok(Math.abs(mkHub.channels.B - (-2 / 7)) < 1e-6);
        assert.ok(Math.abs(mkHub.channels.C - 1.0) < 1e-6);
        assert.equal(mkHub.channels.D, 0);
        assert.ok(Math.abs(mkHub.channels.E - (-1.0)) < 1e-6);
        assert.ok(Math.abs(mkHub.channels.F - (5 / 7)) < 1e-6);

        // Non-Mould-King ADV is ignored by decodeMouldKingAdv
        assert.equal(decodeMouldKingAdv(new Uint8Array([0x02, 0x01, 0x06])), null);

        mkHub.dispose();
        adapter.dispose();
    });

    it('routes virtual peripheral ADV_IND and ADV_NONCONN_IND packets into esp32sim as AdvReport', () => {
        const band = 'adv-scan';
        resetAir(`ble:adv:${band}`);
        resetAir(`ble:gatt:${band}`);
        resetAir(`btc:rfcomm:${band}`);

        const bridge = createMockWasmBridge();
        const adapter = new Esp32BtAirAdapter({ wasm: bridge.wasm, band });
        const beaconMember = joinAir(`ble:adv:${band}`, {
            addr: () => 'DE:AD:BE:EF:00:01',
            state: {},
            deliver: () => {},
        });

        // While not scanning, advertisements are not injected
        airSend(beaconMember, {
            type: 'ble-adv',
            eventType: ADV_EVENT_TYPE.ADV_NONCONN_IND,
            addr: parseBtAddr('DE:AD:BE:EF:00:01'),
            rssi: -70,
            adv: new Uint8Array([0x02, 0x01, 0x06]),
        });
        assert.equal(bridge.drainActions().length, 0);

        // Start active scan
        bridge.pushEvent({ type: LINK_EVENT.SCAN, active: true });
        adapter.poll();

        // Broadcast ADV_NONCONN_IND and ADV_IND
        airSend(beaconMember, {
            type: 'ble-adv',
            eventType: ADV_EVENT_TYPE.ADV_NONCONN_IND,
            addr: parseBtAddr('DE:AD:BE:EF:00:01'),
            rssi: -68,
            adv: new Uint8Array([0x02, 0x01, 0x06, 0x05, 0x09, 0x42, 0x45, 0x41, 0x43]),
        });
        const nusPeer = new VirtualGattNusPeer({ addr: 'DE:AD:BE:EF:00:02', name: 'NUS-A', band });
        nusPeer.advertise(ADV_EVENT_TYPE.ADV_IND);

        const reports = bridge.drainActions();
        assert.equal(reports.length, 2);
        assert.equal(reports[0].type, LINK_ACTION.ADV_REPORT);
        assert.equal(reports[0].eventType, ADV_EVENT_TYPE.ADV_NONCONN_IND);
        assert.equal(formatBtAddr(reports[0].addr), 'DE:AD:BE:EF:00:01');
        assert.equal(reports[0].rssi, -68);

        assert.equal(reports[1].type, LINK_ACTION.ADV_REPORT);
        assert.equal(reports[1].eventType, ADV_EVENT_TYPE.ADV_IND);
        assert.equal(formatBtAddr(reports[1].addr), 'DE:AD:BE:EF:00:02');
        assert.ok(reports[1].scanResponse.length > 0, 'active scan includes scanResponse');

        // Stop scan -> further broadcasts ignored
        bridge.pushEvent({ type: LINK_EVENT.SCAN_STOPPED });
        adapter.poll();
        nusPeer.advertise(ADV_EVENT_TYPE.ADV_IND);
        assert.equal(bridge.drainActions().length, 0);

        leaveAir(beaconMember);
        nusPeer.dispose();
        adapter.dispose();
    });
});

describe('Esp32BtAirAdapter — ble:gatt multi-handle NUS ATT/L2CAP (0x0001..0x0004)', () => {
    it('routes concurrent ATT/L2CAP PDUs across 4 LE handles against Brickwright NUS peers', () => {
        const band = 'gatt-multi';
        resetAir(`ble:adv:${band}`);
        resetAir(`ble:gatt:${band}`);
        resetAir(`btc:rfcomm:${band}`);

        const bridge = createMockWasmBridge();
        const adapter = new Esp32BtAirAdapter({ wasm: bridge.wasm, addr: 'E5:32:10:00:00:01', band });

        // Spawn 4 concurrent virtual Brickwright NUS GATT peripherals
        const peers = [0, 1, 2, 3].map((i) => new VirtualGattNusPeer({
            addr: `B0:00:00:00:00:0${i + 1}`,
            name: `BW-NUS-${i + 1}`,
            band,
            onRx: (bytes, _handle, self) => {
                // Echo back prefixed with peer index via ATT Handle Value Notification
                const reply = new Uint8Array([0x30 + i, 0x3a, ...bytes]);
                self.notify(reply);
            },
        }));

        // Connect all 4 handles (0x0001 .. 0x0004)
        for (const p of peers) {
            bridge.pushEvent({ type: LINK_EVENT.LE_CREATE_CONN, addrType: 0, addr: p.addrBytes });
        }
        assert.equal(adapter.poll(), 4);
        const connActions = bridge.drainActions();
        assert.equal(connActions.length, 4);
        assert.deepEqual(
            connActions.map((a) => a.handle),
            [0x0001, 0x0002, 0x0003, 0x0004],
        );

        // A 5th concurrent LE connection must not allocate beyond 0x0004
        const peer5 = new VirtualGattNusPeer({ addr: 'B0:00:00:00:00:05', name: 'BW-NUS-5', band });
        bridge.pushEvent({ type: LINK_EVENT.LE_CREATE_CONN, addrType: 0, addr: peer5.addrBytes });
        adapter.poll();
        assert.equal(bridge.drainActions().length, 0, '5th LE handle refused when 0x0001..0x0004 are full');

        // 1) Primary Service Discovery on handle 0x0001 -> Brickwright NUS 6e400001-...
        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: 0x0001,
            cid: L2CAP_CID_ATT,
            pdu: new Uint8Array([0x10, 0x01, 0x00, 0xff, 0xff, 0x00, 0x28]),
        });
        // 2) Characteristic Discovery on handle 0x0002 -> RX(6e400002), TX(6e400003), CTRL(6e400004)
        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: 0x0002,
            cid: L2CAP_CID_ATT,
            pdu: new Uint8Array([0x08, 0x01, 0x00, 0x08, 0x00, 0x03, 0x28]),
        });
        adapter.poll();

        const discActions = bridge.drainActions();
        assert.equal(discActions.length, 2);
        assert.equal(discActions[0].handle, 0x0001);
        assert.equal(discActions[0].cid, L2CAP_CID_ATT);
        assert.equal(discActions[0].pdu[0], 0x11, 'ATT Read By Group Type Response');
        // Verify 128-bit UUID starts with little-endian tail of 6e400001-b5a3-f393-e0a9-e50e24dcca9e
        assert.equal(discActions[0].pdu[6], 0x9e);
        assert.equal(discActions[0].pdu[21], 0x6e);

        assert.equal(discActions[1].handle, 0x0002);
        assert.equal(discActions[1].pdu[0], 0x09, 'ATT Read By Type Response');
        assert.equal(discActions[1].pdu[1], 21, '21-byte entries for 128-bit characteristic UUIDs');
        assert.equal((discActions[1].pdu.length - 2) / 21, 3, '3 NUS characteristics (RX, TX, CTRL)');

        // 3) Enable TX notifications (CCCD 0x0006 = 0x0001) on all 4 handles, then write distinct payloads
        for (let i = 0; i < 4; i++) {
            const h = LE_HANDLE_MIN + i;
            bridge.pushEvent({
                type: LINK_EVENT.DATA,
                handle: h,
                cid: L2CAP_CID_ATT,
                pdu: new Uint8Array([0x12, 0x06, 0x00, 0x01, 0x00]), // Write Req CCCD=1
            });
            bridge.pushEvent({
                type: LINK_EVENT.DATA,
                handle: h,
                cid: L2CAP_CID_ATT,
                pdu: new Uint8Array([0x52, 0x03, 0x00, ...new TextEncoder().encode(`PING${i}`)]), // Write Cmd RX
            });
        }
        adapter.poll();

        const dataActions = bridge.drainActions();
        // Each handle produced 1 Write Response (0x13) + 1 Handle Value Notification (0x1B)
        assert.equal(dataActions.length, 8);
        const notifications = dataActions.filter((a) => a.pdu[0] === 0x1b);
        assert.equal(notifications.length, 4);
        for (let i = 0; i < 4; i++) {
            const ntf = notifications.find((a) => a.handle === LE_HANDLE_MIN + i);
            assert.ok(ntf, `notification received on handle 0x000${i + 1}`);
            assert.equal(u16le(ntf.pdu, 1), 0x0005, 'TX value handle 0x0005');
            assert.equal(new TextDecoder().decode(ntf.pdu.slice(3)), `${i}:PING${i}`);
        }

        // Disconnect handle 0x0002 -> frees slot so peer5 can connect on 0x0002
        bridge.pushEvent({ type: LINK_EVENT.DISCONNECTED, handle: 0x0002, reason: 0x16 });
        bridge.pushEvent({ type: LINK_EVENT.LE_CREATE_CONN, addrType: 0, addr: peer5.addrBytes });
        adapter.poll();
        const reconn = bridge.drainActions();
        assert.equal(reconn.length, 1);
        assert.equal(reconn[0].type, LINK_ACTION.CONNECT);
        assert.equal(reconn[0].handle, 0x0002);
        assert.equal(formatBtAddr(reconn[0].addr), 'B0:00:00:00:00:05');
        assert.equal(BRICKWRIGHT_NUS.CTRL_UUID, '6e400004-b5a3-f393-e0a9-e50e24dcca9e');

        for (const p of peers) p.dispose();
        peer5.dispose();
        adapter.dispose();
    });
});

describe('Esp32BtAirAdapter — btc:rfcomm Classic BT BR/EDR + EV3 Direct Command', () => {
    it('completes Inquiry -> Connect -> L2CAP/SDP -> RFCOMM ch1 -> EV3 Direct Command roundtrip', () => {
        const band = 'ev3-rfcomm';
        resetAir(`ble:adv:${band}`);
        resetAir(`ble:gatt:${band}`);
        resetAir(`btc:rfcomm:${band}`);

        const bridge = createMockWasmBridge();
        const adapter = new Esp32BtAirAdapter({ wasm: bridge.wasm, addr: 'E5:32:20:00:00:01', band });

        // Virtual EV3 brick on btc:rfcomm responding with battery level 0x5A (90%)
        const ev3 = new VirtualEv3BrickPeer({
            addr: '00:16:53:40:12:34',
            name: 'EV3',
            brickType: 'ev3',
            band,
            onDirectCommand: (rec) => {
                // Return 1 global byte (0x5A = 90% battery)
                return new Uint8Array([0x5a]);
            },
        });

        // 1) BR/EDR Inquiry -> Extended Inquiry Result + Inquiry Complete
        bridge.pushEvent({ type: LINK_EVENT.BREDR_INQUIRY, lap: [0x33, 0x8b, 0x9e], inquiryLength: 4, numResponses: 0 });
        adapter.poll();
        const inqActions = bridge.drainActions();
        assert.equal(inqActions.length, 2);
        assert.equal(inqActions[0].type, LINK_ACTION.BREDR_INQUIRY_RESULT);
        assert.equal(formatBtAddr(inqActions[0].addr), '00:16:53:40:12:34');
        const eirStructs = parseBleAdStructures(inqActions[0].eir);
        const nameStruct = eirStructs.find((s) => s.type === 0x09);
        assert.equal(new TextDecoder().decode(nameStruct.data), 'EV3');
        assert.equal(inqActions[1].type, LINK_ACTION.BREDR_INQUIRY_COMPLETE);
        assert.equal(inqActions[1].status, 0x00);

        // 2) BR/EDR Remote Name Request
        bridge.pushEvent({ type: LINK_EVENT.BREDR_REMOTE_NAME_REQ, addr: ev3.addrBytes });
        adapter.poll();
        const nameActions = bridge.drainActions();
        assert.equal(nameActions.length, 1);
        assert.equal(nameActions[0].type, LINK_ACTION.BREDR_REMOTE_NAME_COMPLETE);
        assert.equal(nameActions[0].name, 'EV3');

        // 3) BR/EDR Connect -> handle 0x0080
        bridge.pushEvent({ type: LINK_EVENT.BREDR_CONNECT, addr: ev3.addrBytes });
        adapter.poll();
        const connActions = bridge.drainActions();
        assert.equal(connActions.length, 1);
        assert.equal(connActions[0].type, LINK_ACTION.BREDR_CONNECT_COMPLETE);
        assert.equal(connActions[0].status, 0x00);
        const aclHandle = connActions[0].handle;
        assert.equal(aclHandle, BREDR_HANDLE_MIN);

        // 4) L2CAP Connect + Config for SDP (PSM 0x0001, SCID 0x0050)
        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: aclHandle,
            cid: L2CAP_CID_SIGNALING,
            pdu: new Uint8Array([0x02, 0x01, 0x04, 0x00, L2CAP_PSM_SDP, 0x00, 0x50, 0x00]),
        });
        adapter.poll();
        const sdpConnRsp = bridge.drainActions()[0];
        assert.equal(sdpConnRsp.cid, L2CAP_CID_SIGNALING);
        assert.equal(sdpConnRsp.pdu[0], 0x03, 'L2CAP Connection Response');
        const sdpDcid = u16le(sdpConnRsp.pdu, 4);
        assert.equal(u16le(sdpConnRsp.pdu, 8), 0x0000, 'SDP L2CAP connect success');

        // SDP ServiceSearchAttributeRequest (txId=0x0001) -> verify RFCOMM channel 1 in response
        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: aclHandle,
            cid: sdpDcid,
            pdu: new Uint8Array([0x06, 0x00, 0x01, 0x00, 0x05, 0x35, 0x03, 0x19, 0x11, 0x01]),
        });
        adapter.poll();
        const sdpRsp = bridge.drainActions()[0];
        assert.equal(sdpRsp.cid, 0x0050);
        assert.equal(sdpRsp.pdu[0], 0x07, 'SDP_ServiceSearchAttributeResponse');
        // Verify RFCOMM UUID (0x0003) followed by uint8(1) channel descriptor
        const sdpBytes = [...sdpRsp.pdu];
        const rfcommIdx = sdpBytes.findIndex((_, i) =>
            sdpBytes[i] === 0x19 && sdpBytes[i + 1] === 0x00 && sdpBytes[i + 2] === 0x03
        );
        assert.ok(rfcommIdx > 0, 'SDP response contains RFCOMM protocol UUID 0x0003');
        assert.equal(sdpBytes[rfcommIdx + 3], 0x08, 'uint8 tag');
        assert.equal(sdpBytes[rfcommIdx + 4], 0x01, 'RFCOMM channel 1');

        // 5) L2CAP Connect + Config for RFCOMM (PSM 0x0003, SCID 0x0051)
        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: aclHandle,
            cid: L2CAP_CID_SIGNALING,
            pdu: new Uint8Array([0x02, 0x02, 0x04, 0x00, L2CAP_PSM_RFCOMM, 0x00, 0x51, 0x00]),
        });
        adapter.poll();
        const rfConnRsp = bridge.drainActions()[0];
        const rfDcid = u16le(rfConnRsp.pdu, 4);
        assert.equal(u16le(rfConnRsp.pdu, 8), 0x0000);

        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: aclHandle,
            cid: L2CAP_CID_SIGNALING,
            pdu: new Uint8Array([0x04, 0x03, 0x04, 0x00, rfDcid & 0xff, rfDcid >> 8, 0x00, 0x00]),
        });
        adapter.poll();
        const cfgActions = bridge.drainActions();
        assert.equal(cfgActions[0].pdu[0], 0x05, 'L2CAP Config Response');
        assert.equal(cfgActions[1].pdu[0], 0x04, 'Peer L2CAP Config Request');

        // 6) RFCOMM Mux open (SABM DLCI 0) -> PN -> Open SPP Channel 1 (SABM DLCI 2) -> MSC
        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: aclHandle,
            cid: rfDcid,
            pdu: buildRfcommFrame({ dlci: 0, cr: 1, control: 0x3f }), // SABM DLCI 0
        });
        adapter.poll();
        const ua0 = parseRfcommFrame(bridge.drainActions()[0].pdu);
        assert.equal(ua0.fcsOk, true);
        assert.equal(ua0.dlci, 0);
        assert.equal(ua0.control, 0x73, 'UA for DLCI 0');

        // Parameter Negotiation (PN) for DLCI 2
        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: aclHandle,
            cid: rfDcid,
            pdu: buildRfcommFrame({
                dlci: 0,
                cr: 1,
                control: 0xef,
                info: new Uint8Array([0x83, 0x11, 0x02, 0xf0, 0x00, 0x00, 0x7f, 0x00, 0x00, 0x07]),
            }),
        });
        // SABM on DLCI 2 (RFCOMM SPP Channel 1)
        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: aclHandle,
            cid: rfDcid,
            pdu: buildRfcommFrame({ dlci: 2, cr: 1, control: 0x3f }),
        });
        adapter.poll();
        const rfOpenActions = bridge.drainActions();
        assert.equal(rfOpenActions.length, 2);
        const pnRsp = parseRfcommFrame(rfOpenActions[0].pdu);
        assert.equal(pnRsp.info[0], 0x81, 'PN response');
        assert.equal(pnRsp.info[3] & 0xf0, 0xe0, 'credit-based flow confirmed');
        const ua2 = parseRfcommFrame(rfOpenActions[1].pdu);
        assert.equal(ua2.dlci, 2);
        assert.equal(ua2.control, 0x73, 'UA for SPP channel 1 (DLCI 2)');

        // 7) Send uint16le-framed EV3 Direct Command (DIRECT_COMMAND_REPLY, msgCounter=0x0042)
        // Body: [0x42, 0x00 (counter), 0x00 (DIRECT_COMMAND_REPLY), 0x01, 0x00 (1 global byte), 0x81, 0x12 (opUI_Read)]
        const ev3CmdBody = new Uint8Array([0x42, 0x00, 0x00, 0x01, 0x00, 0x81, 0x12]);
        const ev3Framed = new Uint8Array(2 + ev3CmdBody.length);
        ev3Framed[0] = ev3CmdBody.length & 0xff;
        ev3Framed[1] = (ev3CmdBody.length >> 8) & 0xff;
        ev3Framed.set(ev3CmdBody, 2);

        bridge.pushEvent({
            type: LINK_EVENT.DATA,
            handle: aclHandle,
            cid: rfDcid,
            pdu: buildRfcommFrame({ dlci: 2, cr: 1, control: 0xef, info: ev3Framed }),
        });
        adapter.poll();

        assert.equal(ev3.commands.length, 1);
        assert.equal(ev3.commands[0].msgCounter, 0x0042);
        assert.equal(ev3.commands[0].cmdType, 0x00);
        assert.equal(ev3.commands[0].globalBytes, 1);

        const ev3ReplyActions = bridge.drainActions();
        assert.equal(ev3ReplyActions.length, 1);
        assert.equal(ev3ReplyActions[0].handle, aclHandle);
        assert.equal(ev3ReplyActions[0].cid, 0x0051);
        const rfReply = parseRfcommFrame(ev3ReplyActions[0].pdu);
        assert.equal(rfReply.fcsOk, true);
        assert.equal(rfReply.dlci, 2);
        // Verify uint16le-framed EV3 DIRECT_REPLY: [len=4, 0x00, counter=0x42, 0x00, 0x02 (DIRECT_REPLY), 0x5A]
        assert.deepEqual(rfReply.info, new Uint8Array([0x04, 0x00, 0x42, 0x00, 0x02, 0x5a]));

        // Clean disconnect
        bridge.pushEvent({ type: LINK_EVENT.BREDR_DISCONNECT, handle: aclHandle, reason: 0x13 });
        adapter.poll();
        assert.equal(adapter.bredrConnections.size, 0);

        ev3.dispose();
        adapter.dispose();
    });
});
