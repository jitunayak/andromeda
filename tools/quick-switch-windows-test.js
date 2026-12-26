import {firstSelection, quickSwitchWindows} from '../lib/quickSwitchWindows.js';

const active = {};
const window = (desk, skip = false) => ({
    located_on_workspace: workspace => desk === workspace || desk === 'all',
    is_skip_taskbar: () => skip,
});
const first = window(active);
const other = window({});
const focused = window(active);
const sticky = window('all');
const mru = [first, other, window(active, true), focused, sticky];

for (const [focus, currentOnly, expected, index] of [
    [focused, false, [focused, first, other, sticky], 1],
    [other, true, [first, focused, sticky], 0],
    [window(active), false, [first, other, focused, sticky], 0],
    [null, false, [first, other, focused, sticky], 0],
    [first, true, [first, focused, sticky], 1],
]) {
    const list = quickSwitchWindows(mru, focus, active, currentOnly);
    if (list.length !== expected.length || list.some((item, i) => item !== expected[i]) ||
        firstSelection(list, focus, false) !== index || firstSelection(list, focus, true) !== list.length - 1)
        throw new Error('Quick Switch order or selection');
}
for (const list of [[first], []]) {
    const windows = quickSwitchWindows(list, first, active, true);
    if (firstSelection(windows, first, false) !== list.length - 1 ||
        firstSelection(windows, first, true) !== list.length - 1)
        throw new Error('Quick Switch single or empty selection');
}
print('Quick Switch windows PASS');
