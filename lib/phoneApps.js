// Where a phone notification can open on this computer. Pure: callers pass the installed apps in.
// The phone sends no tap target, only Android's notification key: user|package|id|tag|uid.
const APPS = {
    'com.amazon.mShop.android.shopping': ['Amazon', 'https://www.amazon.com/'],
    'com.anthropic.claude': ['Claude', 'https://claude.ai/'],
    'com.discord': ['Discord', 'https://discord.com/app'],
    'com.dropbox.android': ['Dropbox', 'https://www.dropbox.com/home'],
    'com.ebay.mobile': ['eBay', 'https://www.ebay.com/'],
    'com.facebook.katana': ['Facebook', 'https://www.facebook.com/notifications'],
    'com.facebook.orca': ['Messenger', 'https://www.facebook.com/messages/'],
    'com.github.android': ['GitHub', 'https://github.com/notifications'],
    'com.google.android.apps.bard': ['Gemini', 'https://gemini.google.com/app'],
    'com.google.android.apps.chromecast.app': ['Google Home', 'https://home.google.com/'],
    'com.google.android.apps.docs': ['Google Drive', 'https://drive.google.com/'],
    'com.google.android.apps.docs.editors.docs': ['Google Docs', 'https://docs.google.com/document/'],
    'com.google.android.apps.docs.editors.sheets': ['Google Sheets', 'https://docs.google.com/spreadsheets/'],
    'com.google.android.apps.docs.editors.slides': ['Google Slides', 'https://docs.google.com/presentation/'],
    'com.google.android.apps.dynamite': ['Google Chat', 'https://chat.google.com/'],
    'com.google.android.apps.googlevoice': ['Google Voice', 'https://voice.google.com/'],
    'com.google.android.apps.maps': ['Google Maps', 'https://www.google.com/maps'],
    'com.google.android.apps.messaging': ['Google Messages', 'https://messages.google.com/web/conversations'],
    'com.google.android.apps.photos': ['Google Photos', 'https://photos.google.com/'],
    'com.google.android.apps.tachyon': ['Google Meet', 'https://meet.google.com/'],
    'com.google.android.apps.tasks': ['Google Tasks', 'https://tasks.google.com/'],
    'com.google.android.apps.youtube.music': ['YouTube Music', 'https://music.youtube.com/'],
    'com.google.android.calendar': ['Google Calendar', 'https://calendar.google.com/'],
    'com.google.android.gm': ['Gmail', 'https://mail.google.com/'],
    'com.google.android.keep': ['Google Keep', 'https://keep.google.com/'],
    'com.google.android.youtube': ['YouTube', 'https://www.youtube.com/'],
    'com.instagram.android': ['Instagram', 'https://www.instagram.com/'],
    'com.instagram.barcelona': ['Threads', 'https://www.threads.com/'],
    'com.linkedin.android': ['LinkedIn', 'https://www.linkedin.com/notifications/'],
    'com.microsoft.office.outlook': ['Outlook', 'https://outlook.live.com/mail/'],
    'com.microsoft.teams': ['Microsoft Teams', 'https://teams.microsoft.com/'],
    'com.netflix.mediaclient': ['Netflix', 'https://www.netflix.com/'],
    'com.openai.chatgpt': ['ChatGPT', 'https://chatgpt.com/'],
    'com.paypal.android.p2pmobile': ['PayPal', 'https://www.paypal.com/'],
    'com.pinterest': ['Pinterest', 'https://www.pinterest.com/'],
    'com.reddit.frontpage': ['Reddit', 'https://www.reddit.com/notifications'],
    'com.Slack': ['Slack', 'https://app.slack.com/client'],
    'com.snapchat.android': ['Snapchat', 'https://web.snapchat.com/'],
    'com.spotify.music': ['Spotify', 'https://open.spotify.com/'],
    'com.todoist': ['Todoist', 'https://app.todoist.com/'],
    'com.trello': ['Trello', 'https://trello.com/'],
    'com.twitter.android': ['X', 'https://x.com/notifications'],
    'com.valvesoftware.android.steam.community': ['Steam', 'https://store.steampowered.com/'],
    'com.whatsapp': ['WhatsApp', 'https://web.whatsapp.com/'],
    'com.zhiliaoapp.musically': ['TikTok', 'https://www.tiktok.com/'],
    'ai.x.grok': ['Grok', 'https://grok.com/'],
    'ch.protonmail.android': ['Proton Mail', 'https://mail.proton.me/'],
    'notion.id': ['Notion', 'https://www.notion.so/'],
    'org.telegram.messenger': ['Telegram', 'https://web.telegram.org/'],
    'tv.twitch.android.app': ['Twitch', 'https://www.twitch.tv/'],
    'xyz.blueskyweb.app': ['Bluesky', 'https://bsky.app/notifications'],
    // Only an installed app: these have no website with the same content.
    'com.viber.voip': ['Viber'],
    'im.vector.app': ['Element'],
    'md.obsidian': ['Obsidian'],
    'net.thunderbird.android': ['Thunderbird'],
    'org.thoughtcrime.securesms': ['Signal'],
    'us.zoom.videomeetings': ['Zoom'],
};
// These send a sender's or channel's picture, not their own logo (spec 39 I).
const PHOTO_APPS = new Set([
    'com.google.android.gm', 'com.google.android.youtube', 'com.instagram.android', 'com.twitter.android',
]);
const PHONE_ID = /^([^|]+)\|([\s\S]+)$/;
const REPLY_TAIL = /\|[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const fold = name => (name ?? '').trim().toLowerCase();

// `<device>|<remote>` or `<device>|<remote>|<reply token>`, as the daemon posts them.
export function parsePhoneNotificationId(id) {
    const match = PHONE_ID.exec((id ?? '').replace(REPLY_TAIL, ''));
    return match ? {deviceId: match[1], remoteId: match[2]} : null;
}

export function phonePackage(remoteId) {
    const [user, name, id] = (remoteId ?? '').split('|');
    return /^-?\d+$/.test(user) && id !== undefined && /^[A-Za-z][\w]*(?:\.[\w]+)*$/.test(name) ? name : '';
}

export function phoneAppSendsPhotos(packageName) {
    return PHOTO_APPS.has(packageName);
}

export function phoneAppName(packageName) {
    return Object.hasOwn(APPS, packageName) ? APPS[packageName][0] : '';
}

// installed: [{id, name}]. Returns {name, desktopId}, {name, uri} or null.
// Only listed packages match. The name an app gives itself on the phone never picks an app here.
export function phoneAppTarget(packageName, installed) {
    if (!Object.hasOwn(APPS, packageName))
        return null;
    const [name, uri] = APPS[packageName];
    const app = installed.find(item => fold(item.name) === fold(name) && !item.id.startsWith('org.gnome.'));
    if (app)
        return {name: app.name, desktopId: app.id};
    return uri ? {name, uri} : null;
}
