import {glanceLine} from '../lib/screenSaver/glanceLine.js';

function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const empty = {text: '', title: '', place: '', status: '', icon: ''};
const event = {text: 'Stand-up · Studio in 10 min', title: 'Stand-up', place: 'Studio',
    status: 'in 10 min', icon: 'x-office-calendar-symbolic'};
const below = {text: 'Phone at 15%', title: 'Phone', place: '', status: 'at 15%', icon: 'phone-symbolic'};
equal(glanceLine({lockLine: event, lockBelow: below}),
    {title: 'Stand-up · Studio', status: event.status, icon: event.icon}, 'The first lock line wins');
equal(glanceLine({lockLine: empty, lockBelow: below}),
    {title: 'Phone', status: below.status, icon: below.icon}, 'The second line fills in');
equal(glanceLine({lockLine: empty, lockBelow: empty}), null, 'No lock lines');

const redacted = {...empty, text: 'Event in 24 min', status: 'Event in 24 min', icon: 'x-office-calendar-symbolic'};
for (const lines of [{lockLine: redacted, lockBelow: event}, {lockLine: empty, lockBelow: redacted}]) {
    equal(glanceLine({...lines, clockLine: event, title: event.title}),
        {title: '', status: redacted.status, icon: redacted.icon}, 'Keep the redacted status and calendar icon');
}
print('PASS: Screen Saver At a Glance lock lines and privacy');
