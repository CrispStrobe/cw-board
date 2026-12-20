import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ControllerPanel, WIDGET_TYPES, WIDGET_DEFAULTS } from '../src/controller.js';
import { WIDGET_RENDER_INFO } from '../src/controller-stage-view.js';
import { bindPanelToBoard } from '../src/controller-binding.js';

describe('ControllerPanel — audio summary widget', () => {
  it('registers as a read-only display with default state and render info', () => {
    assert.equal(WIDGET_TYPES.AUDIO, 'audio');
    assert.ok(WIDGET_DEFAULTS.audio);
    assert.ok(WIDGET_RENDER_INFO.audio && WIDGET_RENDER_INFO.audio.minSize);
    const p = new ControllerPanel();
    const w = p.addWidget('ay', 'audio');
    assert.deepEqual(w.state.voices, []);
    assert.equal(w.state.viaB, null);
    assert.deepEqual(w.state.registers, []);
  });

  it('mirrors live voices and VIA B, deduplicating identical updates', () => {
    const p = new ControllerPanel();
    p.addWidget('ay', 'audio');
    const events = [];
    p.addListener((event, detail) => { if (event === 'input') events.push(detail); });
    const registers = [71, 0, 0, 0, 0, 0, 0, 0x3e, 15, 0, 0, 0, 0, 0, 0, 0];
    p.setAudioState('ay', { voices: [{ hz: 440, on: true, vol: 15 }], viaB: 0x10, registers });
    p.setAudioState('ay', { voices: [{ hz: 440, on: true, vol: 15 }], viaB: 0x10, registers });
    assert.equal(events.length, 1, 'same state does not spam input events');
    assert.equal(p.getValue('ay'), 440);
    assert.deepEqual(p.getWidget('ay').state.registers, registers);
    p.setAudioState('ay', { voices: [{ hz: 440, on: false, vol: 0 }], viaB: 0x55,
      registers: registers.with(8, 0) });
    assert.equal(events.length, 2);
    assert.equal(p.getValue('ay'), 0);
    assert.equal(p.getWidget('ay').state.viaB, 0x55);
    assert.equal(p.getWidget('ay').state.registers[8], 0);
    p.setAudioState('ay', { voices: [], viaB: NaN, registers: null });
    assert.equal(p.getWidget('ay').state.viaB, null);
    assert.deepEqual(p.getWidget('ay').state.registers, []);
  });

  it('is display-only on part bindings and round-trips through JSON defaults', () => {
    const p = new ControllerPanel();
    p.addWidget('ay', 'audio', {}, { x: 4, y: 8 });
    p.bindToPart('ay', 'psg1');
    const calls = [];
    const binding = bindPanelToBoard(p, { setControl: (...a) => calls.push(a) });
    p.setAudioState('ay', { voices: [{ hz: 440, on: true, vol: 15 }], viaB: 1 });
    assert.equal(calls.length, 0, 'audio face does not drive a board part');
    binding.dispose();
    const restored = ControllerPanel.fromJSON(p.toJSON());
    assert.equal(restored.getWidget('ay').type, 'audio');
    assert.deepEqual(restored.getWidget('ay').config, { voices: [], viaB: null, registers: [] });
  });
});
