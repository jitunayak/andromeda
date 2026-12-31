import {defaultDeskName, deskName, isDefaultDeskName, limitDeskName, startingDeskCount} from '../lib/desksSettings.js';

function equal(actual, expected, label) {
    if (actual !== expected)
        throw new Error(`${label}: expected ${expected}, got ${actual}`);
}

const longName = '🪐'.repeat(27) + 'e\u0301';
const names = ['', 'Desk 99', 'Desktop 99', 'Work', longName];
const wm = {get_strv: () => [...names]};
equal(defaultDeskName(15), 'Desktop 16', 'one-based default');
for (const name of ['', 'Desk 2', 'Desktop 002'])
    equal(isDefaultDeskName(name), true, name);
for (const name of ['desk 2', 'Desktop 2a', ' Desk 2', 'Desktop', 'Desktop -2', 'Work'])
    equal(isDefaultDeskName(name), false, name);
for (const [index, expected] of ['Desktop 1', 'Desktop 2', 'Desktop 3', 'Work', longName, 'Desktop 6'].entries())
    equal(deskName(wm, index), expected, `name at ${index}`);
equal(limitDeskName(longName), '🪐'.repeat(27) + 'e', 'limit counts code points');
equal(limitDeskName('🪐'.repeat(29)), '🪐'.repeat(28), 'limit preserves supplementary characters');
equal(limitDeskName('Work'), 'Work', 'short custom name');

for (const [count, lastUsed, firstRun, expected, label] of [
    [1, 0, true, 1, 'new user, no spare yet'],
    [2, 0, true, 1, 'new user, with the spare'],
    [3, 1, true, 2, 'windows on two, with the spare'],
    [2, 1, true, 2, 'windows on two, no spare yet'],
    [3, 2, true, 3, 'the last one is active or has a window'],
    [4, 0, false, 4, 'existing user keeps empty desks'],
    [2, 0, false, 2, 'existing user keeps an empty last desk'],
    [0, -1, true, 1, 'never below one'],
])
    equal(startingDeskCount(count, lastUsed, firstRun), expected, label);

print('desks-settings: PASS');
