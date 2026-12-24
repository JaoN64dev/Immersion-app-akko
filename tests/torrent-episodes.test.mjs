// Which episode of a season torrent opens (scripts/player/torrent-episodes.js): the one you watched
// last, the next one if you finished it, the first one if you never started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickEpisode, watchingOrder } from '../scripts/player/torrent-episodes.js';

const H = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const files = [
    { index: 2, name: 'Show - 01.mkv' },
    { index: 0, name: 'Show - 02.mkv' },
    { index: 1, name: 'Show - 03.mkv' },
];
const rec = (hash, index, time, duration, updated) => ({ url: `/api/torrent/${hash}/${index}/x.mkv`, time, duration, updated });

test('never watched: the first episode', () => {
    assert.equal(pickEpisode([], H, files).name, 'Show - 01.mkv');
    assert.equal(pickEpisode([rec(OTHER, 0, 100, 1400, 9)], H, files).name, 'Show - 01.mkv', 'another torrent does not count');
    assert.equal(pickEpisode([{ url: 'https://example.com/a.mp4', time: 1 }], H, files).name, 'Show - 01.mkv');
});

test('half-way through an episode: that episode again', () => {
    assert.equal(pickEpisode([rec(H, 0, 600, 1400, 5)], H, files).name, 'Show - 02.mkv');
});

test('finished an episode: the next one', () => {
    assert.equal(pickEpisode([rec(H, 0, 1350, 1400, 5)], H, files).name, 'Show - 03.mkv');
});

test('the most recent record wins', () => {
    const records = [rec(H, 2, 1390, 1400, 1), rec(H, 1, 200, 1400, 7), rec(H, 0, 1390, 1400, 3)];
    assert.equal(pickEpisode(records, H, files).name, 'Show - 03.mkv');
});

test('finished the last episode: stays on it, and an unknown file index is skipped', () => {
    assert.equal(pickEpisode([rec(H, 1, 1390, 1400, 5)], H, files).name, 'Show - 03.mkv');
    assert.equal(pickEpisode([rec(H, 9, 10, 1400, 8), rec(H, 0, 10, 1400, 2)], H, files).name, 'Show - 02.mkv');
    assert.equal(pickEpisode([], H, []), null);
});

test('a batch with several seasons: season by season, OVAs after theirs, openings and endings last', () => {
    const root = '[Group] Show (S01+S02+S03+OVA) [Batch]';
    const paths = [
        'Show Season 2 OVA.mkv', 'Show Season 3 PV.mkv',
        'Show/NC/ED 01.mkv', 'Show/Show - 02.mkv', 'Show/Show - 01.mkv', 'Show/Show - 10.mkv',
        'Show Season 02/Show Season 2 - 02.mkv', 'Show Season 02/Show Season 2 - 01.mkv', 'Show Season 02/NC/OP.mkv',
        'Show Season 03/Show Season 03 - 01.mkv',
    ];
    const list = paths.map((p, index) => ({ index, name: p.split('/').pop(), path: `${root}/${p}` }));
    assert.deepEqual(watchingOrder(list).map((f) => f.name), [
        'Show - 01.mkv', 'Show - 02.mkv', 'Show - 10.mkv',
        'Show Season 2 - 01.mkv', 'Show Season 2 - 02.mkv', 'Show Season 2 OVA.mkv',
        'Show Season 03 - 01.mkv',
        'ED 01.mkv', 'OP.mkv', 'Show Season 3 PV.mkv',
    ]);
});

test('the season comes from the folder when the file only has a number', () => {
    const list = ['Pack/Season 2/01.mkv', 'Pack/Season 1/02.mkv', 'Pack/Season 1/01.mkv', 'Pack/S03E01.mkv'].map((path, index) => ({ index, path, name: path.split('/').pop() }));
    assert.deepEqual(watchingOrder(list).map((f) => f.path), ['Pack/Season 1/01.mkv', 'Pack/Season 1/02.mkv', 'Pack/Season 2/01.mkv', 'Pack/S03E01.mkv']);
});
