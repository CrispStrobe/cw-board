import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ControllerPanel, WIDGET_TYPES, WIDGET_DEFAULTS } from '../src/controller.js';
import { WIDGET_RENDER_INFO } from '../src/controller-stage-view.js';
import { bindPanelToBoard } from '../src/controller-binding.js';

describe('ControllerPanel — status summary widget', () => {
  it('registers as a read-only display with default state and render info', () => {
    assert.equal(WIDGET_TYPES.STATUS, 'status');
    assert.ok(WIDGET_DEFAULTS.status);
    assert.ok(WIDGET_RENDER_INFO.status && WIDGET_RENDER_INFO.status.minSize);
    const p = new ControllerPanel();
    const w = p.addWidget('machine_status', 'status', {title: 'CRTC'});
    assert.equal(w.config.title, 'CRTC');
    assert.deepEqual(w.state.lines, []);
  });

  it('mirrors host status lines and deduplicates identical updates', () => {
    const p = new ControllerPanel();
    p.addWidget('machine_status', 'status', {title: 'CRTC'});
    const events = [];
    p.addListener((event, detail) => { if (event === 'input') events.push(detail); });
    p.setStatusState('machine_status', {lines: ['CRTC 40×25', 'PS/2 $32']});
    p.setStatusState('machine_status', {lines: ['CRTC 40×25', 'PS/2 $32']});
    assert.equal(events.length, 1, 'same state does not spam input events');
    assert.deepEqual(p.getWidget('machine_status').state.lines, ['CRTC 40×25', 'PS/2 $32']);
    assert.equal(p.getWidget('machine_status').state.title, 'CRTC');
    p.setStatusState('machine_status', {title: 'Machine', lines: 'one\ntwo'});
    assert.equal(events.length, 2);
    assert.equal(p.getWidget('machine_status').state.title, 'Machine');
    assert.deepEqual(p.getWidget('machine_status').state.lines, ['one', 'two']);
  });

  it('is display-only on part bindings and round-trips through JSON defaults', () => {
    const p = new ControllerPanel();
    p.addWidget('machine_status', 'status', {}, {x: 6, y: 10});
    p.bindToPart('machine_status', 'crtc1');
    const calls = [];
    const binding = bindPanelToBoard(p, {setControl: (...a) => calls.push(a)});
    p.setStatusState('machine_status', {lines: ['CRTC 40×25']});
    assert.equal(calls.length, 0, 'status face does not drive a board part');
    binding.dispose();
    const restored = ControllerPanel.fromJSON(p.toJSON());
    assert.equal(restored.getWidget('machine_status').type, 'status');
    assert.deepEqual(restored.getWidget('machine_status').config, {title: '', lines: []});
  });
});
