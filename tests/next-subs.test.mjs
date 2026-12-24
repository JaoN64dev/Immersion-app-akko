import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameRelease, seasonOf, seriesOf } from '../scripts/subtitles/match.js';

test('the next episode from the release picked last', () => {
    const files = ['[A] Show - 01.srt', '[A] Show - 02.srt', '[B] Show 02 (BD).ass', '[A] Show - 12.srt'];
    assert.equal(sameRelease(files, 2, '[A] Show - 01.srt'), '[A] Show - 02.srt');
    assert.equal(sameRelease(files, 2, '[B] Show 01 (BD).ass'), '[B] Show 02 (BD).ass');
    assert.equal(sameRelease(files, 12, '[A] Show - 01.srt'), '[A] Show - 12.srt');
});

test('nothing rather than another show, season or an unknown episode', () => {
    assert.equal(sameRelease(['Something else entirely 02.srt'], 2, '[A] Show - 01.srt'), null);
    assert.equal(sameRelease(['Show S02E02.srt'], 2, 'Show S01E01.srt'), null);
    assert.equal(sameRelease(['[A] Show - 01.srt'], 2, '[A] Show - 01.srt'), null);
    assert.equal(sameRelease(['[A] Show - 01.srt'], null, '[A] Show - 01.srt'), null);
    assert.equal(sameRelease(['[A] Show - 01.srt'], 1, 'movie.srt'), null);
});

test('episodes of one series share a name; a torrent goes by its hash', () => {
    assert.equal(seriesOf(null, '[X] Show - 01 [1080p].mkv'), seriesOf(null, '[X] Show - 02 [1080p].mkv'));
    assert.equal(seriesOf('abc', 'Show - 01.mkv'), 'abc');
    assert.equal(seasonOf('Show - 01.mkv'), 1);
    assert.equal(seasonOf('Show Season 2 - 01.mkv'), 2);
});
