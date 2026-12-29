import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const workflows = [
    'dos-package-acceptance',
    'i80386-current-at-cost',
    'i80386-dos32a-file-readback',
    'i80386-dos32a-input',
    'i80386-hdd-export'
];
const read = name => readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8');
const automatic = "github.event_name == 'pull_request' && github.event.action != 'labeled'";

for (const name of workflows) {
    test(name + ' supersedes only automatic checks on the same pull request', () => {
        const source = read(name);
        const block = source.split('\nconcurrency:\n')[1].split('\njobs:')[0];
        // github.ref stays refs/pull/<number>/merge on synchronize.
        // Label and dispatch events must never take that slot.
        assert.ok(block.includes('  group: ${{ github.workflow }}-${{ ' + automatic + ' && github.ref || github.run_id }}'));
        assert.ok(block.includes('  cancel-in-progress: ${{ ' + automatic + ' }}'));
        const control = source.split('\njobs:\n')[1].split('\n    runs-on:')[0];
        assert.match(control, /github\.event\.pull_request\.draft != true/);
        assert.match(control, /github\.event\.action != 'labeled'/);
        const label = source.match(/github\.event\.action == 'labeled' && github\.event\.label\.name == '([^']+)'/);
        assert.ok(label, 'retain explicit acceptance label');
        if (/needs: (pure|source-controls)/.test(source)) {
            assert.ok(control.includes("|| github.event.label.name == '" + label[1] + "'"));
        }
    });
}

test('the five PR concurrency groups cannot collide across workflows', () => {
    const names = workflows.map(name => read(name).match(/^name: (.+)$/m)[1]);
    assert.equal(new Set(names).size, workflows.length);
});
