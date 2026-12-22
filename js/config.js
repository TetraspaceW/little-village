/* config.js — the player's settings: what they are, how they persist, and
   the call configurations other modules derive from them.

   Everything that needs to know the village language, the API key or the
   model reads it from here rather than from the game module, so that a
   conversation or a save doesn't have to depend on the main loop just to
   find out which language it's in. How the settings are *edited* (the
   settings panel, the front-door gate, keys arriving from .env) is still
   game.js's business; this module only owns the values and their storage.

   `settings` is a single shared object, mutated in place, so a reference
   taken once stays current. */
window.LG = window.LG || {};

LG.config = (function () {
  const KEY = 'lg-settings';

  const settings = {
    lang: 'ru', level: 'beginner', autorun: false,
    apiKey: '', model: 'deepseek/deepseek-v4.1-flash', helper: '',
    voices: false, ttsKey: ''
  };

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) Object.assign(settings, JSON.parse(raw));
    } catch (e) { /* ignore */ }
    /* OpenRouter used to be one provider of several, each with its own key
       in `keys`. Settings saved on another one (Anthropic, Logfare) hold a
       key and model ids that mean nothing to OpenRouter -- keep only the
       OpenRouter key, if there was one, rather than send it the other. */
    const old = settings.provider || 'openrouter';
    if (old !== 'openrouter') {
      settings.apiKey = '';
      settings.model = LG.llm.MODELS[0].id;
      settings.helper = '';
    }
    settings.apiKey = (settings.keys && settings.keys.openrouter) || settings.apiKey;
    delete settings.provider;
    delete settings.keys;
    /* Settings that are no longer choices: villagers always gossip,
       translations always start blurred, voices are always cast from the
       curated library at a pace set by difficulty, and the decision model
       is always used (the last two keys are from an older version). Dropped from an older browser's stored settings. */
    ['npcChatter', 'showTranslation', 'voiceQuality', 'voiceSpeed', 'jevMovement', 'jevValidation']
      .forEach(k => { delete settings[k]; });
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (e) {}
  }

  /* What LG.llm's calls take. */
  function llm() {
    return { apiKey: settings.apiKey.trim(), model: settings.model,
             helper: settings.helper };
  }

  // What LG.tts takes. Talking speed follows difficulty.
  function tts() {
    const speed = (LG.LEVELS[settings.level] || {}).speed || 0.85;
    return { key: settings.ttsKey.trim(), speed: speed, lang: settings.lang };
  }

  /* The village language's entry in LG.LANGUAGES — the thing nearly every
     caller actually wants from `settings.lang`. */
  function language() { return LG.LANGUAGES[settings.lang]; }

  return { settings, load, save, llm, tts, language };
})();
