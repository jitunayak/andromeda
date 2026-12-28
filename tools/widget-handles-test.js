import {nearestHandle} from '../lib/widgetHandles.js';

const centers = [[10, 10], [18, 10]];
function check(name, points, x, y, expected) {
    const actual = nearestHandle(points, x, y, 5);
    if (actual !== expected)
        throw new Error(`${name} expected ${expected}, got ${actual}`);
}

check('Inside', centers, 11, 12, 0);
check('At reach', centers, 7, 14, 0);
check('Outside', centers, 6, 14, -1);
check('Between two dots', centers, 15, 10, 1);
check('Equidistant', centers, 14, 10, 0);
check('Empty', [], 10, 10, -1);
print('Widget handle tests passed');
