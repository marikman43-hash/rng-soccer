/*
 * main.js — точка входа: поднять движок, проверить окружение, запустить UI.
 */
(function (global) {
  'use strict';

  const Gacha = global.Gacha;

  function boot() {
    if (!Gacha || !Gacha.data || !Gacha.engine || !Gacha.ui) {
      console.error('[FIFA Gacha] не загрузились модули: проверьте порядок script-тегов');
      return;
    }

    const engine = Gacha.engine.create();
    engine.load();

    const ui = Gacha.ui.create(engine);
    ui.init();

    // Небольшой API для консоли и отладки шансов.
    global.FIFA_GACHA = {
      engine,
      ui,
      odds: () => engine.odds(),
      simulate: (n) => engine.debug.simulate(n),
      state: () => engine.state()
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})(typeof window !== 'undefined' ? window : globalThis);
