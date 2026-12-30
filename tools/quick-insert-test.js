// Run without a display or session bus: gjs -m tools/quick-insert-test.js
import {fold, searchWords, startsWords} from '../lib/quickInsertSources.js';
import {steadyHeight, steadyTop} from '../lib/rect.js';

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

for (const [query, words] of [['report 2026', 'report 2026'], ['main.js', 'main js'], ['foo_bar', 'foo_bar'], ['CAFÉ', 'cafe'],
    ['a" } ; DROP', 'a drop'], ['*?', '']])
    assert(searchWords(fold(query)).join(' ') === words, `file search words for ${query}`);
for (const [query, name, found] of [['q rep', 'Q4 report.pdf', true], ['q rep', 'Liquidity report.pdf', false],
    ['main.js', 'main.js', true], ['foo_bar', 'foo_bar.txt', true], ['private', '_private.txt', true], ['cafe', 'Café.txt', true]])
    assert(startsWords(fold(name), searchWords(fold(query))) === found, `file search: ${query} and ${name}`);

const sheetArea = {x: 0, y: 32, width: 1512, height: 900};
for (const [pointer, above, top] of [[100, false, 108], [500, true, 48], [700, true, 132], [900, true, 332]]) {
    const placement = {area: sheetArea, y: pointer};
    const tops = [330, 560, 430, 330].map(height => steadyTop(placement, 1, height, 560));
    assert(placement.above === above && tops.every(value => value === top), `sheet top stays at ${top} for pointer ${pointer}: ${tops}`);
}
for (const [pointer, expected] of [[100, [330, 560, 330]], [500, [560, 560, 560]], [900, [560, 560, 560]]]) {
    const placement = {area: sheetArea, y: pointer};
    const heights = [330, 560, 330].map(height => {
        const total = steadyHeight(placement, 1, height, 560);
        steadyTop(placement, 1, total, 560);
        return total;
    });
    assert(heights.join() === expected.join(), `sheet heights for pointer ${pointer}: ${heights}`);
}
const tall = {area: sheetArea, y: 300};
assert(steadyTop(tall, 1, 330, 560) === 308 && steadyTop(tall, 1, 700, 700) === 216 && steadyTop(tall, 1, 330, 560) === 216,
    'a sheet taller than planned moves up to fit, then stays');
print(`${checks} assertions passed (no display / D-Bus).`);
