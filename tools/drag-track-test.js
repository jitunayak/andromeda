// Display-free: gjs -m tools/drag-track-test.js
import {DragTrack, dragOpens} from '../lib/dragTrack.js';

function equal(actual, expected, title) {
    if (actual !== expected)
        throw new Error(`${title}: expected ${expected}, got ${actual}`);
}

const track = new DragTrack(1000, 0);
track.move(1050, 50);
equal(track.velocity(1050), 1, 'steady drag');
equal(track.velocity(1300), 0, 'held still before the release');
track.move(1100, 0);
track.move(1160, -60);
equal(track.velocity(1160) < 0, true, 'a drag that turns around reports the last direction');
const burst = new DragTrack(5, 0);
burst.move(5, 32);
equal(burst.velocity(5), 2, 'events sharing a timestamp stay finite');

const opens = (open, travel, velocity = 0, size = 600, scale = 1) => dragOpens({open, travel, velocity, size, scale});
equal(opens(false, 60), true, 'pulled far enough opens');
equal(opens(false, 40), false, 'short pull goes back');
equal(opens(false, 20, 0.8), true, 'flick down opens');
equal(opens(false, 300, -0.8), false, 'flick back up closes');
equal(opens(true, -60), false, 'pushed far enough closes');
equal(opens(true, -40), true, 'short push goes back');
equal(opens(true, -20, -0.8), false, 'flick up closes');
equal(opens(true, 80), true, 'a stretch stays open');
equal(opens(true, 80, -0.8), true, 'letting go of a stretch on the way back stays open');
equal(opens(false, 60, 0, 600, 2), false, 'distances grow with the scale');
equal(opens(false, 40, 0, 90), true, 'a short menu needs a third of its height');
print('drag-track: ok');
