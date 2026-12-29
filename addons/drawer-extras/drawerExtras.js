// The drawer's quick answers and personal results, loaded through lib/slots.js.
import {ClipboardScope, CommandScope, DesksScope, DownloadsScope, NotesScope, ShortcutsScope} from './drawerScopes.js';

export {DrawerAnswerCarousel} from './drawerAnswerCarousel.js';
export {DrawerAnswers} from './drawerAnswers.js';
export {DrawerCalculatorCard} from './drawerCalculator.js';
export {DrawerDictionary} from './drawerDictionary.js';

// Each group shows after the named one.
export function drawerScopes(options) {
    return [
        {after: 'applications', key: 'command', title: 'Command', source: new CommandScope(options)},
        {after: 'applications', key: 'desks', title: 'Desks', source: new DesksScope(options)},
        {after: 'settings', key: 'shortcuts', title: 'Keyboard shortcuts', source: new ShortcutsScope(options)},
        {after: 'web', key: 'clipboard', title: 'Clipboard', source: new ClipboardScope(options)},
        {after: 'web', key: 'notes', title: 'Notes', source: new NotesScope(options)},
        {after: 'web', key: 'downloads', title: 'Downloads', source: new DownloadsScope(options)},
    ];
}
