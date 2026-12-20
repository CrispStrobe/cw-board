import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLabwiredDebugTarget } from '../src/labwired-debug.js';

for (const mode of ['batch', 'bounded batch', 'single step']) {
    test(`LabWired debugger reports firmware exit during ${mode}`, () => {
        let retired = 0;
        let pumped = 0;
        const advance = () => { retired++; };
        const target = createLabwiredDebugTarget({adapter: {
            sim: {
                get_pc: () => 0x100 + retired * 2,
                firmware_exit_code: () => retired ? 0 : undefined,
                step_batch: advance,
                step_single: advance,
            },
            maxBatchCycles: mode === 'bounded batch' ? 16 : undefined,
            advanceNs () { advance(); pumped++; },
            pump () { pumped++; },
            timeNs: () => BigInt(retired * 20),
            resetToProgram () { retired = 0; },
        }});
        const stops = [];
        target.onHalt(event => stops.push(event));
        if (mode === 'single step') target.step('insn');
        else target.run();
        assert.equal(target.runFor(100_000n), 'halted');
        assert.equal(stops[0].cause, 'exited');
        assert.equal(stops[0].exitCode, 0);
        assert.equal(stops[0].pc, 0x102);
        assert.equal(pumped, 1, 'drain console output before the halt');
        target.run();
        assert.equal(target.runFor(100_000n), 'halted');
        assert.equal(retired, 1, 'Continue cannot step an exited guest');
        target.reset();
        target.run();
        assert.equal(target.runFor(100_000n), 'halted');
        assert.equal(retired, 1, 'reset starts a fresh guest');
    });
}
