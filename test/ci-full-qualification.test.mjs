import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const jobs = ['test', 'vectors', 'corpus', 'vectors186', 'vectors-full'];
const conditions = new Map();
let currentJob;
let inJobs = false;
for (const line of workflow.split('\n')) {
    if (line === 'jobs:') inJobs = true;
    if (!inJobs) continue;
    const job = /^  ([a-z][a-z0-9-]*):\s*$/.exec(line);
    if (job) currentJob = job[1];
    const condition = /^    if:\s*(.+)$/.exec(line);
    // A condition may be YAML-quoted ("${{ ... }}") so that a leading
    // expression delimiter does not start a flow mapping; unquote it before
    // stripping the delimiters, or the whole string would read as truthy.
    if (condition && jobs.includes(currentJob)) conditions.set(currentJob, condition[1].replace(/^"(.*)"$/, '$1'));
}
assert.deepEqual([...conditions.keys()], jobs, 'read the actual conditions of all qualification jobs');

function selectedJobs({eventName, ref = 'refs/pull/1/merge', fork = false, draft = false, action = 'opened', labels = [], addedLabel = ''}) {
    const github = {
        event_name: eventName,
        ref,
        repository: 'CrispStrobe/cw-board',
        event: {
            action,
            label: {name: addedLabel},
            pull_request: {
                head: {repo: {full_name: fork ? 'contributor/cw-board' : 'CrispStrobe/cw-board'}},
                draft,
                labels: labels.map(name => ({name}))
            }
        }
    };
    return jobs.filter(job => {
        // These production conditions use string equality, Boolean operators
        // and contains(array, string). Evaluate their actual expressions;
        // only GitHub's array projection needs a JavaScript spelling.
        const expression = conditions.get(job).replace(/^\$\{\{\s*|\s*\}\}$/g, '')
            .replaceAll('github.event.pull_request.labels.*.name', 'labelNames');
        return Boolean(runInNewContext(expression, {
            github,
            labelNames: labels,
            contains: (values, value) => values.includes(value)
        }, {timeout: 1000}));
    });
}

for (const [name, event, expected] of [
    ['branch push keeps the ordinary source tier',
        {eventName: 'push', ref: 'refs/heads/feature/example'}, ['test']],
    ['master push keeps its complete required qualification',
        {eventName: 'push', ref: 'refs/heads/master'}, jobs.slice(0, 4)],
    ['nightly includes every source and vector job',
        {eventName: 'schedule', ref: 'refs/heads/master'}, jobs],
    ['manual qualification includes every job on an evidence branch',
        {eventName: 'workflow_dispatch', ref: 'refs/heads/evidence/example'}, jobs],
    ['ordinary same-repository PR reuses its branch source verdict',
        {eventName: 'pull_request'}, []],
    ['local-only PR does not select full qualification',
        {eventName: 'pull_request', labels: ['ci:local']}, []],
    ['an unrelated label cannot resemble the full label',
        {eventName: 'pull_request', labels: ['not-ci:full']}, []],
    ['full same-repository PR opening selects source and vectors together',
        {eventName: 'pull_request', labels: ['ci:full']}, jobs],
    ['full same-repository PR update selects source and vectors together',
        {eventName: 'pull_request', action: 'synchronize', labels: ['ci:full']}, jobs],
    ['full same-repository PR review readiness selects complete qualification',
        {eventName: 'pull_request', action: 'ready_for_review', labels: ['ci:full']}, jobs],
    ['adding the full label selects source and vectors together',
        {eventName: 'pull_request', action: 'labeled', labels: ['ci:full'], addedLabel: 'ci:full'}, jobs],
    ['adding an unrelated label does not restart a full same-repository PR',
        {eventName: 'pull_request', action: 'labeled', labels: ['ci:full', 'docs'], addedLabel: 'docs'}, []],
    ['ordinary fork PR retains its source qualification',
        {eventName: 'pull_request', fork: true}, ['test']],
    ['ordinary fork PR update retains its source qualification',
        {eventName: 'pull_request', fork: true, action: 'synchronize'}, ['test']],
    ['full fork PR opening includes all jobs',
        {eventName: 'pull_request', fork: true, labels: ['ci:full']}, jobs],
    ['adding the full label to a fork PR includes its source tests',
        {eventName: 'pull_request', fork: true, action: 'labeled', labels: ['ci:full'], addedLabel: 'ci:full'}, jobs],
    ['unrelated fork label does not restart complete qualification',
        {eventName: 'pull_request', fork: true, action: 'labeled', labels: ['ci:full', 'docs'], addedLabel: 'docs'}, []],
    ['a draft full same-repository PR waits for review readiness',
        {eventName: 'pull_request', draft: true, labels: ['ci:full']}, []],
    ['a draft fork PR waits for review readiness',
        {eventName: 'pull_request', fork: true, draft: true}, []]
]) {
    test(name, () => assert.deepEqual(selectedJobs(event), expected));
}
