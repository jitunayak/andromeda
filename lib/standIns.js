// What the core uses in place of an addon this edition doesn't include (lib/slots.js).
// Each does nothing, so the core needs no checks of its own.
const nothing = () => {};
const no = () => false;

export const NO_DRAWER_EXTRAS = {
    DrawerAnswerCarousel: class {},
    DrawerAnswers: class {
        dictionaryQuery = null;
        hasBareTopic = false;
        hasLocalAnswer = false;
        isQuestion = false;
        skipWebSuggestions = false;
        allowWikipedia() {}
        cancel() {}
        card() { return null; }
        clearDisabled() {}
        destroy() {}
        search() {}
    },
    DrawerCalculatorCard: null,
    DrawerDictionary: class {
        cancel() {}
        destroy() {}
        resultFor() { return null; }
        search() { return Promise.resolve(); }
        trim() {}
    },
    drawerScopes: () => [],
};

export const NO_DRAWER_TRANSLATE = {
    DrawerTranslate: null,
    DrawerTranslateCard: null,
    TranslationVoice: class {
        destroy() {}
    },
    canRunLocalModel: no,
    checkInstalledModelReady: () => Promise.resolve(false),
};

export const NO_DICTATION = {
    RamblerFeature: null,
    clearDictationField: nothing,
    dictationAvailable: no,
    dictationContext: () => null,
    dictationHasGrab: no,
    dictationShortcutLabel: () => null,
    resumeFieldDictation: nothing,
    setDictationField: nothing,
    startDictation: nothing,
    startFieldDictation: nothing,
};

export const NO_DESK_AI = {
    DeskAi: class {
        available = false;
        beginRename() { return null; }
        canSuggest() { return false; }
        canTidy() { return false; }
        closeTidy() {}
        disable() {}
        enable() {}
        endRename() { return null; }
        openTidy() {}
        suggestName() {}
    },
};
