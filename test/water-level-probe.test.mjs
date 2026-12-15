import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BoardImpl} from '../src/board.js';
import {registerAllDevices} from '../src/register-all.js';

registerAllDevices();

test('water-level probe follows wetness and its wired supply', () => {
    const board = new BoardImpl(5);
    board.setNetlist([
        {id: 'supply', kind: 'vcc', terminals: ['vcc'], params: {volts: 5}},
        {id: 'ground', kind: 'gnd', terminals: ['gnd'], params: {}},
        {id: 'probe', kind: 'water_level_probe', terminals: ['vcc', 'gnd', 'out'], params: {}},
    ], [
        {id: 'power', terminals: [{part: 'supply', terminal: 'vcc'}, {part: 'probe', terminal: 'vcc'}]},
        {id: 'ground', terminals: [{part: 'ground', terminal: 'gnd'}, {part: 'probe', terminal: 'gnd'}]},
        {id: 'signal', terminals: [{part: 'probe', terminal: 'out'}]},
    ]);
    board.setPower(true);
    const expectVoltage = volts => assert.ok(Math.abs(board.nodeVoltage('signal') - volts) < 0.001);
    expectVoltage(0);
    board.setPartParam('probe', 'wetness', 50);
    expectVoltage(2.1);
    board.setPartParam('probe', 'wetness', 120);
    expectVoltage(4.2);
    board.setPartParam('supply', 'volts', 3.3);
    expectVoltage(2.772);
    board.setPower(false);
    expectVoltage(0);
});
