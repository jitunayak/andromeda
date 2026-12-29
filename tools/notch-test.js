import {isAppleSilicon, notchGeometry, upsideDownConnectors} from '../lib/notchGeometry.js';

let checks = 0;
function equal(actual, expected, description) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${description}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const mac = 'apple,j314s\0apple,t6000\0apple,arm-platform\0';
const at = (width, height, scale) => ({width: Math.round(width / scale), height: Math.round(height / scale)});

for (const [name, width, full, hidden, strip, share = 0.13] of [
    ['Pro 14', 3024, 1964, 1890, 74],
    ['Pro 16', 3456, 2234, 2160, 74],
    ['Air 13', 2560, 1664, 1600, 64],
    ['Air 15', 2880, 1864, 1800, 64],
    ['Pro 14 hole punch', 3024, 1986, 1890, 96, 0.08],
    ['Pro 16 hole punch', 3472, 2266, 2170, 96, 0.08],
]) {
    for (const scale of [1, 4 / 3, 1.5, 5 / 3, 1.75, 2, 2.25]) {
        const monitor = at(width, full, scale);
        const notch = notchGeometry(monitor, scale, 1);
        equal(notch?.height, Math.ceil(strip / scale), `${name} strip at ${scale}`);
        equal(notch.x1 + notch.x2, monitor.width, `${name} notch is centered at ${scale}`);
        equal((notch.x2 - notch.x1) * scale >= width * share - 1e-6, true, `${name} reserve covers the notch at ${scale}`);
        equal(notchGeometry(at(width, hidden, scale), scale, 1), null, `${name} with the notch hidden at ${scale}`);
    }
    // Physical layout mode: stage px are physical and the theme scales instead.
    equal(notchGeometry({width, height: full}, 2, 2)?.height, strip, `${name} strip in physical layout mode`);
}
equal(isAppleSilicon(mac), true, 'a MacBook');
for (const other of ['', 'qcom,x1e80100\0', 'apple,arm-platform-other\0'])
    equal(isAppleSilicon(other), false, `not an Apple silicon Mac: ${other}`);
const logical = [0, 1, 2, 3, 4, 5, 6, 7].map(transform => [0, 0, 1, transform, false, [[`eDP-${transform}`, 'Apple', '', '']], {}]);
equal([...upsideDownConnectors(logical)], ['eDP-2', 'eDP-6'], 'only a turn by 180 degrees is upside down');
equal(notchGeometry({width: 1964, height: 3024}, 1, 1), null, 'a rotated screen');
equal(notchGeometry({width: 2560, height: 1600}, 1, 1), null, 'a 13-inch Pro without a notch');

print(`Notch: ${checks} checks passed`);
