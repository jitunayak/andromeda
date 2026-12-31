// No display, Shell or D-Bus: node tools/hold-drag-test.js
/* global require, __dirname */
const assert = require('assert/strict');
const path = require('path');

(async () => {
    const {holdScale, holdToDrag, stripTouchIntent} = await import(path.join(__dirname, '..', 'lib/holdDrag.js'));
    assert.equal(holdScale(200, 100, 1), 1.06, 'a small window is capped');
    assert.equal(holdScale(1600, 900, 1), 1.03, 'a large one grows by a fixed distance');
    assert.equal(holdScale(1600, 900, 2), 1.06, 'the distance follows the display scale');

    assert.equal(stripTouchIntent(20, 4, false), 'drag');
    assert.equal(stripTouchIntent(-20, 4, true), 'scroll');
    assert.equal(stripTouchIntent(4, 20, true), 'swipe', 'down still leaves the overview');
    assert.equal(stripTouchIntent(4, -20, false), 'swipe');
    assert.equal(stripTouchIntent(12, 12, false), 'drag', 'a diagonal is a drag');

    const calls = [], handlers = {};
    const longPress = {
        can_not_cancel: other => calls.push(['keeps', other]),
        connectObject(...args) {
            for (let i = 0; i + 1 < args.length; i += 2)
                handlers[args[i]] = args[i + 1];
        },
    };
    holdToDrag(longPress, 'drag', held => calls.push(['lift', held]), () => calls.push(['menu']), {});
    handlers.recognize();
    handlers.cancel();
    assert.deepEqual(calls.splice(0), [['keeps', 'drag'], ['lift', true], ['lift', false]], 'a drag opens no menu');
    handlers.recognize();
    handlers.end();
    assert.deepEqual(calls, [['lift', true], ['lift', false], ['menu']], 'letting go does');
    console.log('hold-drag: ok');
})();
