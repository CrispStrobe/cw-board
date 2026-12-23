import assert from 'node:assert/strict';

/**
 * Step until the CPU reads a real-mode exception vector. Returns its number
 * and the operand, stack and port cycles of the program before it. The tests
 * which use this keep their own data out of the first 128 bytes.
 */
export function runToException(step, limit = 12000) {
    const before = [];
    for (let phase = 0; phase < limit; phase++) {
        const receipt = step();
        if (!receipt || receipt.kind === 'code-read') continue;
        const {kind, address, width} = receipt;
        if (kind === 'memory-read' && address < 0x80 && width === 4) return {vector: address >>> 2, before};
        before.push([kind, address, width]);
    }
    assert.fail('the CPU did not enter an exception handler');
}
