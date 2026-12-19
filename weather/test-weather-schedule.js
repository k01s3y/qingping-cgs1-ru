'use strict';
// Pure schedule tests: no service startup, credentials, HTTP or device access.
var assert = require('assert');
var scheduler = require('./weather-schedule');
var DAY = 86400, MONTH = 31 * DAY, ZONE = 19800;
var schedule = scheduler.withOffset(ZONE);
var START = Date.UTC(2026, 0, 1) / 1000 - ZONE;
var passed = 0;
function test(name, fn) { fn(); passed++; process.stdout.write('PASS: ' + name + '\n'); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function empty() { return {last_attempt: 0, attempts: []}; }
function record(meta, when) { meta.last_attempt = when; meta.attempts.push(when); }
function dayStart(ts) { return Math.floor((ts + ZONE) / DAY) * DAY - ZONE; }
function expectedSlots(start) {
    var out = [], i;
    for (i = 0; i < 5; i++) out.push(start + i * 4320);
    for (i = 0; i < 25; i++) out.push(start + 21600 + i * 2592);
    return out;
}
function expectedSlot(ts) {
    var all = expectedSlots(dayStart(ts)), i;
    for (i = all.length - 1; i >= 0; i--) if (all[i] <= ts) return all[i];
    throw new Error('Independent slot fixture failed');
}
function expectedNextSlot(ts) {
    var all = expectedSlots(dayStart(ts)), i;
    for (i = 0; i < all.length; i++) if (all[i] > ts) return all[i];
    return dayStart(ts) + DAY;
}
function due(meta, now) {
    var value = schedule.nextAttempt(meta, now);
    assert.strictEqual(typeof value, 'number');
    assert(isFinite(value) && value % 1 === 0 && value >= now, 'Invalid next attempt: ' + value);
    return value;
}
function countWindow(values, now, duration) {
    return values.filter(function(t) { return t > now - duration && t <= now; }).length;
}

test('Offset grid: 5 night + 25 daytime slots, exact boundaries', function() {
    var expected = expectedSlots(START), actual = schedule.slotsForDay(START);
    assert.deepStrictEqual(actual, expected);
    assert.strictEqual(actual.length, 30);
    assert.strictEqual(actual.filter(function(t) { return t < START + 21600; }).length, 5);
    assert.strictEqual(actual[4] - START, 17280); // 04:48
    assert.strictEqual(actual[5] - START, 21600); // 06:00
    assert.strictEqual(actual[29] - START, 83808); // 23:16:48
    assert.deepStrictEqual(schedule.slotsForDay(START + DAY), expected.map(function(t) { return t + DAY; }));
});

test('slot lookup before, exactly at, and after every boundary', function() {
    expectedSlots(START).concat([START + DAY]).forEach(function(t) {
        [t - 1, t, t + 1].forEach(function(now) {
            assert.strictEqual(schedule.slotAtOrBefore(now), expectedSlot(now));
        });
    });
});

test('midnight and next slot follow the configured offset, including non-hour zones', function() {
    [-720, -210, 0, 330, 345, 840].forEach(function(minutes) {
        var grid = scheduler.withOffset(minutes * 60);
        var midnight = Date.UTC(2026,0,1)/1000 - minutes * 60;
        assert.strictEqual(grid.localDayStart(midnight - 1),midnight - DAY);
        assert.strictEqual(grid.localDayStart(midnight),midnight);
        assert.strictEqual(grid.slotAtOrBefore(midnight + 21600),midnight + 21600);
        assert.strictEqual(grid.slotAfter(midnight + 21600),midnight + 21600 + 2592);
    });
    [NaN, 1, '3600', -721 * 60, 841 * 60].forEach(function(s) {
        assert.throws(function(){scheduler.withOffset(s);},/offset/);
    });
    expectedSlots(START).forEach(function(t) {
        assert.strictEqual(schedule.slotAfter(t), expectedNextSlot(t));
        assert.strictEqual(schedule.slotAfter(t + 1), expectedNextSlot(t));
    });
});

test('empty state starts once within the current slot', function() {
    [START, START + 21600, START + 17 * 3600 + 1234].forEach(function(now) {
        var meta = empty();
        assert.strictEqual(due(meta, now), now);
        record(meta, now);
        assert.strictEqual(due(clone(meta), now), expectedNextSlot(now));
        assert.strictEqual(due(clone(meta), now + 1), expectedNextSlot(now));
    });
});

test('31 complete local days: exactly 930 attempts, 5/25 each day, rolling guards', function() {
    var meta = empty(), calls = [], counts = {}, now = START, next, day, i;
    for (i = 0; i < 1000; i++) {
        next = due(meta, now);
        if (next >= START + MONTH) break;
        assert.strictEqual(next, expectedSlot(next), 'Normal calls must stay on the grid');
        calls.push(next); record(meta, next);
        day = String(dayStart(next));
        if (!counts[day]) counts[day] = {night: 0, daytime: 0};
        counts[day][next - dayStart(next) < 21600 ? 'night' : 'daytime']++;
        assert(countWindow(calls, next, DAY) <= 30, 'Exceeded rolling 24 hours');
        assert(countWindow(calls, next, MONTH) <= 1000, 'Exceeded rolling 31 days');
        // Every attempt is persisted, including failures; emulate restart each time.
        meta = clone(meta); now = next;
    }
    assert.strictEqual(calls.length, 930);
    assert.strictEqual(Object.keys(counts).length, 31);
    Object.keys(counts).forEach(function(key) { assert.deepStrictEqual(counts[key], {night: 5, daytime: 25}); });
    assert.strictEqual(next, START + MONTH);
});

test('failed attempts consume the slot and survive restarts', function() {
    var meta = empty(), now = START + 21600 + 300;
    record(meta, now); // Failure and success use the same durable attempt accounting.
    var restarted = clone(meta);
    assert.strictEqual(due(restarted, now), expectedNextSlot(now));
    assert.strictEqual(due(restarted, now + 1), expectedNextSlot(now));
});

test('offline gaps skip missed slots instead of catching up', function() {
    var meta = empty(); record(meta, START);
    var now = START + 9 * DAY + 14 * 3600 + 37;
    assert.strictEqual(due(meta, now), now);
    record(meta, now);
    assert.strictEqual(due(clone(meta), now), expectedNextSlot(now));
    assert.strictEqual(meta.attempts.length, 2);
});

test('clock rollback does not repeat a previously consumed slot', function() {
    var meta = empty(), last = START + 21600 + 100;
    record(meta, last);
    [last - 1, START + 7200, START - DAY].forEach(function(now) {
        var next = due(clone(meta), now);
        assert(next > last, 'Rollback duplicated an already attempted slot');
        assert.strictEqual(schedule.slotAtOrBefore(next), expectedSlot(next));
    });
});

test('newest attempt wins when legacy metadata is inconsistent or unsorted', function() {
    var latest = START + 21600 + 200, earlier = latest - 5000;
    var fromArray = {last_attempt: earlier, attempts: [latest, earlier - 1000, earlier]};
    var fromLast = {last_attempt: latest, attempts: [earlier - 1000, earlier]};
    assert.strictEqual(due(fromArray, latest - 100), expectedNextSlot(latest));
    assert.strictEqual(due(fromLast, latest - 100), expectedNextSlot(latest));
    assert.strictEqual(due({last_attempt: 0, attempts: [latest]}, latest), expectedNextSlot(latest));
});

test('hourly metadata migrates without resetting attempts or duplicating its current slot', function() {
    var now = START + 21600 + 900, meta = empty(), i, latest;
    for (i = 23; i >= 0; i--) record(meta, now - i * 3600);
    var original = clone(meta);
    latest = due(meta, now);
    assert.strictEqual(latest, expectedNextSlot(now));
    assert.deepStrictEqual(meta, original, 'Migration must not rewrite quota history');
    for (i = 0; i < 100; i++) {
        record(meta, latest);
        assert(countWindow(meta.attempts, latest, DAY) <= 30);
        assert(countWindow(meta.attempts, latest, MONTH) <= 1000);
        latest = due(clone(meta), latest);
    }
});

test('rolling 24-hour quota blocks immediately before the oldest cutoff', function() {
    var meta = empty(), now = START + 10 * DAY + 21600, oldest = now - DAY + 10, i;
    for (i = 0; i < 30; i++) record(meta, oldest + i);
    var next = due(meta, now);
    assert(next >= oldest + DAY);
    assert(countWindow(meta.attempts, next, DAY) < 30);
    assert(due(clone(meta), oldest + DAY - 1) >= oldest + DAY);
    assert.strictEqual(due(clone(meta), oldest + DAY), oldest + DAY, 'Exact 24-hour cutoff must release one attempt');
    record(meta, next);
    assert(countWindow(meta.attempts, next, DAY) <= 30);
    assert(due(clone(meta), next) > next, 'Quota release duplicated its current slot');
});

test('rolling 31-day quota blocks until a timestamp actually expires', function() {
    var meta = empty(), now = START + 40 * DAY + 21600, oldest = now - MONTH + 100, i;
    // This congested history is outside the daily window but within the monthly one.
    for (i = 0; i < 1000; i++) record(meta, oldest + i);
    var next = due(meta, now);
    assert(next >= oldest + MONTH);
    assert(countWindow(meta.attempts, next, MONTH) < 1000);
    assert.strictEqual(due(clone(meta), oldest + MONTH), oldest + MONTH, 'Exact 31-day cutoff must release one attempt');
    record(meta, next);
    assert(countWindow(meta.attempts, next, MONTH) <= 1000);
});

test('combined quotas and future timestamps stay conservative after rollback', function() {
    var meta = empty(), now = START + 50 * DAY, i;
    for (i = 0; i < 970; i++) record(meta, now - 2 * DAY + i);
    for (i = 0; i < 30; i++) record(meta, now - 100 + i);
    var next = due(meta, now);
    assert(countWindow(meta.attempts, next, DAY) < 30);
    assert(countWindow(meta.attempts, next, MONTH) < 1000);
    record(meta, next);
    assert(due(clone(meta), now - DAY) > next);
});

test('service metadata rejects malformed timestamps and oversized histories', function() {
    var valid = require('./weather-service').validMeta;
    assert.strictEqual(valid(empty()), true);
    var existing = {last_attempt: START, attempts: [START - 3600, START]};
    assert.strictEqual(valid(existing), true);
    [null, {}, {last_attempt: 0, attempts: ['secret']}, {last_attempt: NaN, attempts: []},
     {last_attempt: Infinity, attempts: []}, {last_attempt: -1, attempts: []},
     {last_attempt: 0, attempts: [Infinity]}, {last_attempt: 0, attempts: [-1]},
     {last_attempt: 0, attempts: [0]}, {last_attempt: 0, attempts: 'not-an-array'}].forEach(function(value) {
        assert(!valid(value), 'Malformed metadata was accepted');
    });
    var large = [], i; for (i = 0; i < 1101; i++) large.push(START + i);
    assert(!valid({last_attempt: START + 1100, attempts: large}));
});
process.stdout.write('PASS: ' + passed + ' weather schedule suites; no external I/O\n');
