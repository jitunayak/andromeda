// Run without a display or session bus: gjs -m tools/notification-history-test.js
import {dayLabel, groupHistory, HISTORY_TTL_MS, keepsNotification, MAX_ENTRIES, NotificationHistory, plainBody,
    searchHistory} from '../lib/notificationHistory.js';
import {findCode} from '../lib/copyCode.js';
import {parsePhoneNotificationId, phoneAppTarget, phonePackage} from '../lib/phoneApps.js';
import {HIDDEN_PHONE_CODE_BODY} from '../lib/phoneNotificationSections.js';

let checks = 0;
function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

// Phone notification ids and packages.
const key = '0|com.reddit.frontpage|12|tag|10234';
const token = '12345678-1234-4123-8123-123456789abc';
equal(parsePhoneNotificationId(`dev|${key}`), {deviceId: 'dev', remoteId: key}, 'plain id');
equal(parsePhoneNotificationId(`dev|${key}|${token}`), {deviceId: 'dev', remoteId: key}, 'reply id');
equal(parsePhoneNotificationId('nothing'), null, 'not a phone id');
equal(parsePhoneNotificationId(undefined), null, 'no id');
equal(phonePackage(key), 'com.reddit.frontpage', 'package');
equal(phonePackage('-1|com.example.app|1|null|1000'), 'com.example.app', 'all-users package');
for (const id of ['call', 'pair-request', '1234', '0|bad name|1', '0|com.example', undefined])
    equal(phonePackage(id), '', `no package in ${id}`);

// Where they open.
const installed = [{id: 'org.gnome.Calendar.desktop', name: 'Calendar'}, {id: 'org.gnome.Weather.desktop', name: 'Weather'},
    {id: 'brave-x.desktop', name: 'Gmail'}, {id: 'signal.desktop', name: 'Signal'}, {id: 'messages.desktop', name: 'Messages'}];
equal(phoneAppTarget('com.google.android.gm', installed), {name: 'Gmail', desktopId: 'brave-x.desktop'}, 'installed web app');
equal(phoneAppTarget('com.google.android.gm', []), {name: 'Gmail', uri: 'https://mail.google.com/'}, 'website');
equal(phoneAppTarget('com.google.android.calendar', installed),
    {name: 'Google Calendar', uri: 'https://calendar.google.com/'}, 'Google Calendar is not GNOME Calendar');
equal(phoneAppTarget('org.thoughtcrime.securesms', installed), {name: 'Signal', desktopId: 'signal.desktop'}, 'a known package');
equal(phoneAppTarget('org.thoughtcrime.securesms', []), null, 'an app without a website that is not installed');
for (const name of ['com.samsung.android.messaging', 'com.example.signal', '', 'constructor'])
    equal(phoneAppTarget(name, installed), null, `no match for ${name}`);

// What is kept.
equal(keepsNotification('Sam', 'Dinner at 7?'), true, 'message');
equal(keepsNotification('Bank', 'Your verification code is 482913'), false, 'code');
equal(keepsNotification('Bank', HIDDEN_PHONE_CODE_BODY), false, 'hidden body');
equal(keepsNotification('Bank', 'Sensitive notification content hidden'), false, 'phone hidden body');
equal(keepsNotification(' ', ''), false, 'empty');
const markup = 'Your code is <a href="https://example.com/?q=1>0">4&#x38;2913</a>';
equal(keepsNotification('Bank', plainBody(markup, true), markup), false, 'a code inside markup');
const two = 'Your verification codes are 482913 and 771204';
equal([findCode('Bank', two), keepsNotification('Bank', two)], [null, false], 'two codes');
equal(plainBody('<b>A &amp; B</b> 1 < 2', true), 'A & B 1 < 2', 'markup');
equal(plainBody('<b>A</b>', false), '<b>A</b>', 'plain text');

const now = new Date(2026, 11, 29, 12).getTime();
const phone = {phone: true, key, appKey: 'phone:com.reddit.frontpage', app: 'Reddit', title: 'r/gnome', body: 'New post'};
const computer = {appKey: 'org.example.App', app: 'App', title: 'Done', body: ''};
const history = new NotificationHistory();
const first = history.record({...phone, time: now - 1000}, now);
equal(history.record({...phone, time: now}, now), first, 'a reconnect does not add it again');
const second = history.record({...phone, body: 'Another post', time: now}, now);
equal(history.entries.map(entry => entry.body), ['New post', 'Another post'], 'a new message with the same key is added');
equal(history.record({...phone, id: second, body: 'Edited', time: now}, now), second, 'an update keeps its entry');
equal(history.entries.at(-1).body, 'Edited', 'updated text');
equal(history.record({...phone, id: second, body: 'Your verification code is 482913', time: now}, now), null, 'an update to a code');
equal(history.entries.length, 1, 'which removes the entry');
history.record({...computer, time: now}, now);
equal(history.match({...computer, time: now - 400}), history.entries.at(-1).id, 'a restored notification finds its entry');
equal(history.match({...computer, title: 'Else', time: now}), null, 'one that is not in there does not');
equal(history.match({...phone, body: 'New post', time: now}), first, 'nor by time for the phone, only by its key');
history.record({...computer, time: now + 400}, now);
equal(history.entries.length, 3, 'and is not added, a repeated one is');

const since = now - 9000;
const saved = history.serialize(since);
const later = new NotificationHistory();
later.load(saved, since, now);
equal(later.record({...phone, time: now + 5}, now), first, 'what the phone sends again after a restart is the saved entry');
equal(later.entries.length, 3, 'and not added twice');
later.removeApp('org.example.App');
equal(later.entries.map(entry => entry.app), ['Reddit'], 'excluding an app removes it');
equal(later.prune(now + HISTORY_TTL_MS), true, 'expires');
equal([later.entries.length, later.nextExpiry()], [0, Infinity], 'after seven days');
equal(history.nextExpiry(), now - 1000 + HISTORY_TTL_MS, 'next expiry');
for (const bad of ['', '{}', '{"schema":2,"since":1,"entries":[]}']) {
    let failed = false;
    try { new NotificationHistory().load(bad, 1, now); } catch { failed = true; }
    equal(failed, true, `rejects ${bad}`);
}
const partial = new NotificationHistory();
partial.load(JSON.stringify({schema: 1, since: 1, entries: [null, {id: 'x'}, history.entries[0]]}), 1, now);
equal(partial.entries.length, 1, 'skips broken entries');
const full = new NotificationHistory();
for (let i = 0; i < MAX_ENTRIES + 5; i++)
    full.record({...computer, title: `${i}`, time: now + i}, now);
equal([full.entries.length, full.entries[0].title], [MAX_ENTRIES, '5'], 'keeps the newest');
full.record({...computer, title: 'x'.repeat(300), body: '😀'.repeat(600), time: now + 9999}, now);
equal([[...full.entries.at(-1).title].length, [...full.entries.at(-1).body].length], [200, 500], 'text limits');

// Showing it.
equal([dayLabel(now, now), dayLabel(now - 86400000, now), dayLabel(now - 2 * 86400000, now)],
    ['Today', 'Yesterday', 'Sunday, December 27'], 'days');
const list = new NotificationHistory();
list.record({...phone, body: 'Old', time: now - 86400000}, now);
list.record({...phone, body: 'One', time: now - 3}, now);
list.record({...computer, title: 'Café', time: now - 2}, now);
list.record({...phone, body: 'Two', time: now - 1}, now);
const groups = groupHistory(list.entries, {now});
equal(groups.map(day => [day.label, day.apps.map(({app, entries}) => [app, entries.map(entry => entry.body || entry.title)])]),
    [['Today', [['Reddit', ['Two', 'One']], ['App', ['Café']]]], ['Yesterday', [['Reddit', ['Old']]]]], 'by day and app');
equal(groupHistory(list.entries, {limit: 1, now}).length, 1, 'limit');
equal(searchHistory(list.entries, 'cafe').length, 1, 'search ignores accents');
equal(searchHistory(list.entries, 'reddit TWO').length, 1, 'search needs every word');
equal(searchHistory(list.entries, ' ').length, 4, 'empty search');
// Live notifications that look the same stay apart, and new text moves an entry to its own time.
const twins = new NotificationHistory();
const [left, right] = [0, 1].map(offset => twins.record({...computer, time: now + offset}, now));
equal(left !== right, true, 'two at once');
twins.record({...computer, id: left, body: 'Your verification code is 482913', time: now}, now);
equal(twins.entries.map(entry => entry.id), [right], 'a code in one leaves the other');
twins.record({...phone, time: now + 10}, now);
equal(twins.record({...computer, id: right, body: 'Changed', time: now + 20}, now), right, 'an update keeps its id');
equal(twins.entries.map(({body, time}) => [body, time - now]), [['New post', 10], ['Changed', 20]], 'and moves to its new time');
const restoredTwins = new NotificationHistory();
restoredTwins.load(JSON.stringify({schema: 1, since: 1, entries: [0, 1].map(i => ({...twins.entries[1], id: `t${i}`, body: '', time: now + i}))}), 1, now);
const claimed = restoredTwins.match({...computer, time: now});
equal([claimed, restoredTwins.match({...computer, time: now}, new Set([claimed]))], ['t0', 't1'],
    'restored ones that look the same each find their own entry');

// Links: one that the kept text shows in full, and only for the web.
const linked = new NotificationHistory();
const uriOf = (body, id = null) => {
    linked.record({...phone, id, key: `${key}${linked._nextId}`, body, time: now}, now);
    return linked.entries.at(-1).uri;
};
equal(uriOf('See https://example.com/a'), 'https://example.com/a', 'a link');
equal(uriOf(`${'x '.repeat(260)}https://example.com/a`), '', 'one past the kept text');
equal(uriOf(`${'x '.repeat(240)}https://example.com/${'a'.repeat(60)}`), '', 'one cut off');
equal(uriOf('See https://example.com/a and https://example.org/b'), '', 'two');
const tampered = entry => {
    const store = new NotificationHistory();
    store.load(JSON.stringify({schema: 1, since: 1, entries: [{...linked.entries[0], ...entry}]}), 1, now);
    return store.entries.map(({uri, desktopId}) => [uri, desktopId]);
};
equal(tampered({}), [['https://example.com/a', '']], 'a reload keeps the link');
equal(tampered({uri: 'file:///etc/passwd', desktopId: 'x.desktop'}), [['', '']], 'the file cannot choose a target');
equal(tampered({body: 'No link', uri: 'https://evil.example/'}), [['', '']], 'or a link that is not shown');
equal(tampered({body: 'Your verification code is 482913'}), [], 'or bring a code back');

// The second link is past the kept text: a reload must not turn the first one into the target.
const several = new NotificationHistory();
several.record({...phone, body: `https://example.com/a ${'x '.repeat(260)}https://example.org/b`, time: now}, now);
const reloaded = new NotificationHistory();
reloaded.load(several.serialize(1), 1, now);
equal([several.entries[0].uri, reloaded.entries.length, reloaded.entries[0].uri], ['', 1, ''], 'a reload adds no link');

// Clear, and off and on again.
const other = new NotificationHistory();
other.load(saved, since + 1, now);
equal(other.entries.length, 0, 'a file from before the last Clear or Turn on is ignored');
other.load(JSON.stringify({schema: 1, entries: history.entries}), since, now);
equal(other.entries.length, 0, 'and so is one without a time');

// An expired entry must not stand in for a new notification.
const old = new NotificationHistory();
old.record({...phone, time: now}, now);
const muchLater = now + HISTORY_TTL_MS + 1000;
equal([old.record({...phone, time: muchLater}, muchLater) !== null, old.entries.map(({time}) => time)], [true, [muchLater]], 'expired twin');
print(`Notification history: ${checks} checks PASS`);
