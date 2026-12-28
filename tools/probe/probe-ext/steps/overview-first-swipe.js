import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {desksTouchpadSwipe, featureReady, paintFrame, poll, probeScale, shot} from '../common.js';

// Runs before anything else opens the overview: the first swipe of a session must land like every later one.
async function overviewFirstSwipe(ext, check) {
    const name = 'overviewFirstSwipe';
    await featureReady(ext, 'desks');
    await probeScale(check);
    const ui = ext.stateObj._features.get('desks')._overview;
    const controls = ui._controls;
    const adjustment = ui._adjustment;
    const {primaryIndex} = Main.layoutManager;
    const measure = () => {
        const data = [...ui._cards.values()].find(card => card.workspace.monitorIndex === primaryIndex &&
            card.workspace.metaWorkspace === global.workspace_manager.get_active_workspace());
        const names = [...ui._names.values()].filter(item => item.box === controls._thumbnailsBox).map(item => {
            const [, y] = item.button.get_transformed_position();
            return y + item.button.get_transformed_size()[1];
        });
        return {shift: controls._thumbnailsBox.translation_y,
            gap: Math.round(data.background.get_transformed_position()[1] - Math.max(...names))};
    };
    // The Shell is still finishing its startup work here, so a loaded machine needs seconds to settle.
    const swipe = async open => {
        const progress = [];
        await desksTouchpadSwipe(ui, 3, Array(8).fill([open ? 30 : -30, 60]), {
            update: () => {
                progress.push(adjustment.value);
            },
        });
        const done = await poll(() => adjustment.value === Number(open) && !adjustment.get_transition('value') &&
            !Main.overview.animationInProgress && Main.overview.visible === open && (!open || ui._chrome.value === 1), 20000, 20);
        await paintFrame();
        return {done, progress};
    };

    check(`${name}: the overview has not been opened yet`, !Main.overview.visible && !ui._collect);
    check(`${name}: a closed overview rests at 0`, adjustment.value === 0, {value: adjustment.value}, true, {fatal: false});
    const first = await swipe(true);
    const cold = measure();
    await shot('overview-first-swipe', global.stage, 0);
    check(`${name}: the first swipe follows the fingers`, first.done && first.progress[0] > 0 && first.progress[0] < 0.5,
        first, true, {fatal: false});
    check(`${name}: the strip is raised`, cold.shift === -ui._thumbnailRaise(primaryIndex), cold, true, {fatal: false});
    const closed = await swipe(false);
    const second = await swipe(true);
    const warm = measure();
    check(`${name}: the second swipe opens with the same spacing`, closed.done && second.done &&
        cold.gap === warm.gap && cold.shift === warm.shift, {cold, warm}, true, {fatal: false});
    await swipe(false);

    // Stock may have finished startup before Andromeda loaded in the headless shell.
    const {DesktopStartup} = await import(`file://${ext.path}/lib/desktopStartup.js`);
    adjustment.value = 1;
    Main.layoutManager._startingUp = true;
    try {
        const startup = new DesktopStartup();
        startup.enable();
        startup.disable();
    } finally {
        Main.layoutManager._startingUp = false;
    }
    check(`${name}: a skipped GNOME startup leaves the overview closed`, adjustment.value === 0,
        {value: adjustment.value}, true, {fatal: false});
    const afterStartup = await swipe(true);
    const raised = measure();
    check(`${name}: the swipe after skipped startup follows the fingers`, afterStartup.done &&
        afterStartup.progress[0] > 0 && afterStartup.progress[0] < 0.5, afterStartup, true, {fatal: false});
    check(`${name}: the strip is raised after skipped startup`, raised.shift === -ui._thumbnailRaise(primaryIndex),
        raised, true, {fatal: false});
    await swipe(false);
}

export {overviewFirstSwipe};
