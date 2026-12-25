import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withMine } from '../scripts/core/records.js';

test('what another device or window saved is kept next to the video playing here', () => {
    const saved = { phone: { time: 700, updated: 5 }, here: { time: 10, updated: 1 } };
    const memory = { here: { time: 90, updated: 4 }, gone: { time: 3, updated: 2 } };
    assert.deepEqual(withMine(saved, memory, 'here'), { phone: { time: 700, updated: 5 }, here: { time: 90, updated: 4 } });
});

test('the newer place wins, also for the video playing here', () => {
    const saved = { here: { time: 200, updated: 9 } };
    assert.equal(withMine(saved, { here: { time: 90, updated: 4 } }, 'here').here.time, 200);
});

test('with nothing playing, what is saved counts', () => {
    assert.deepEqual(withMine({ a: { updated: 1 } }, { b: { updated: 2 } }, null), { a: { updated: 1 } });
});
