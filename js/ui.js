/*
 * ui.js — рендер, анимации, диалоги, звук, клавиатура.
 * Вся разметка собирается через DOM, без innerHTML со строковыми данными.
 */
(function (global) {
  'use strict';

  const Gacha = (global.Gacha = global.Gacha || {});
  const { TIERS, RARITIES, PLAYERS, PACKS } = Gacha.data;

  const rank = (tier) => TIERS.indexOf(tier);
  const h = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };
  const delay = (ms) => new Promise((resolve) => global.setTimeout(resolve, ms));
  const reducedMotion = () =>
    Boolean(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const fmt = (value) => new Intl.NumberFormat('ru-RU').format(value);
  const formatPercent = (value) => `${Number(value.toFixed(2))}%`;
  const plural = (n, one, few, many) => {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
    return many;
  };

  function create(engine) {
    const dom = {};
    const packViews = [];
    const filter = { status: 'all', rarity: 'all', query: '' };

    let busy = false;
    let lastCoins = null;
    let rescueTimer = null;
    let storageWarned = false;

    /* ----------------------------- разметка ---------------------------- */

    function cache() {
      const ids = [
        'coinsBtn', 'coinsValue', 'soundBtn', 'soundIcon', 'collectionBtn', 'collectionCount',
        'pityEpicFill', 'pityEpicText', 'pityLegendaryFill', 'pityLegendaryText',
        'packGrid', 'rescueBar', 'rescueBtn', 'oddsList',
        'pullDialog', 'pullGrid', 'pullSummary', 'pullSkipBtn',
        'collectionDialog', 'collectionCloseBtn', 'collectionGrid', 'collectionEmpty',
        'collectionProgress', 'rarityBars', 'collectionStats', 'raritySelect', 'searchInput',
        'resetBtn', 'confirmDialog', 'confirmTitle', 'confirmText', 'confirmOk',
        'toasts', 'flash', 'confetti'
      ];
      ids.forEach((id) => {
        dom[id] = document.getElementById(id);
      });
      dom.filterChips = Array.from(document.querySelectorAll('.chip--filter'));
    }

    function buildCardBody(player, options = {}) {
      const rarity = RARITIES[player.rarity];
      const locked = Boolean(options.locked);
      const card = h('div', 'card');

      card.dataset.rarity = player.rarity;
      card.style.setProperty('--tier', rarity.color);
      card.style.setProperty('--tier-glow', rarity.glow);
      if (locked) card.classList.add('is-locked');

      const secretHide = locked && player.rarity === 'secret';
      const title = locked
        ? `${rarity.name} · не собрана`
        : `${player.name} · ${player.country} · ${player.ovr} OVR`;
      card.title = title;

      const top = h('div', 'card__top');
      top.append(h('span', 'card__ovr', secretHide ? '??' : String(player.ovr)));
      top.append(h('span', 'card__pos', player.pos));

      card.append(top);
      card.append(h('div', 'card__flag', secretHide ? '🔒' : player.flag));
      card.append(h('div', 'card__name', secretHide ? '???' : player.name));
      card.append(h('div', 'card__tier', rarity.label));

      if (options.count > 1) card.append(h('span', 'card__count', `×${options.count}`));
      return card;
    }

    function buildPullCard(card, index) {
      const rarity = RARITIES[card.player.rarity];
      const wrap = h('div', 'pull-card');
      wrap.dataset.rarity = card.player.rarity;
      wrap.style.setProperty('--delay', `${index * 45}ms`);

      const inner = h('div', 'pull-card__inner');
      const back = h('div', 'pull-card__face pull-card__face--back');
      back.append(h('span', 'pull-card__q', '?'));

      const front = h('div', 'pull-card__face pull-card__face--front');
      const body = buildCardBody(card.player);
      body.style.setProperty('--tier', rarity.color);
      front.append(body);

      const badge = h(
        'div',
        `pull-badge ${card.isNew ? 'is-new' : 'is-dupe'}`,
        card.isNew ? 'Новая' : `Дубликат +${fmt(card.refund)} 🪙`
      );
      front.append(badge);

      inner.append(back, front);
      wrap.append(inner);
      return wrap;
    }

    /* ------------------------------ магазин ----------------------------- */

    function buildShop() {
      const odds = engine.odds();
      dom.packGrid.innerHTML = '';
      packViews.length = 0;

      PACKS.forEach((pack) => {
        const el = h('article', 'pack');
        el.style.setProperty('--pack-accent', pack.accent);
        if (pack.guarantee) el.classList.add('pack--highlight');
        if (pack.id === 'secret') el.classList.add('pack--secret');

        if (pack.badge) el.append(h('span', 'pack__badge', pack.badge));
        el.append(h('h3', 'pack__title', pack.name));

        const meta = pack.guarantee
          ? `${pack.count} ${plural(pack.count, 'карта', 'карты', 'карт')} · минимум ${RARITIES[pack.guarantee].label}`
          : `${pack.count} ${plural(pack.count, 'карта', 'карты', 'карт')} · LEGENDARY+ ${formatPercent(odds.legendaryPlus)}`;
        el.append(h('p', 'pack__meta', meta));
        el.append(h('p', 'pack__blurb', pack.blurb));

        const buy = h('button', 'btn pack__buy');
        buy.type = 'button';
        const coinIcon = h('span', '', '🪙');
        coinIcon.setAttribute('aria-hidden', 'true');
        buy.append(h('span', '', `Открыть · ${fmt(pack.price)}`), coinIcon);
        buy.setAttribute('aria-label', `Открыть пак «${pack.name}» за ${fmt(pack.price)} монет`);
        buy.addEventListener('click', () => buyPack(pack));
        el.append(buy);

        dom.packGrid.append(el);
        packViews.push({ pack, el, buy });
      });
    }

    async function buyPack(pack) {
      if (busy) return;
      let result;
      try {
        result = engine.openPack(pack.id);
      } catch (error) {
        Gacha.audio.error();
        toast(error.message, 'error');
        animateCoins();
        return;
      }
      Gacha.audio.buy();
      render();
      await showPulls(result);
      render();
    }

    /* ------------------------------ открытие ---------------------------- */

    function summaryText(result) {
      const parts = [`${result.cards.length} ${plural(result.cards.length, 'карта', 'карты', 'карт')}`];
      parts.push(`${result.newCount} ${plural(result.newCount, 'новая', 'новые', 'новых')}`);
      if (result.refund > 0) parts.push(`+${fmt(result.refund)} 🪙 за дубликаты`);
      return parts.join(' · ');
    }

    function showPulls(result) {
      return new Promise((resolve) => {
        busy = true;
        dom.pullGrid.innerHTML = '';
        dom.pullSummary.textContent = summaryText(result);

        const nodes = result.cards.map((card, index) => {
          const node = buildPullCard(card, index);
          dom.pullGrid.append(node);
          return node;
        });

        let skip = false;
        const revealAll = () => nodes.forEach((node) => node.classList.add('is-revealed'));

        const revealOne = (node, card) => {
          node.classList.add('is-revealed');
          if (skip) return;
          Gacha.audio.reveal(card.player.rarity);
          if (rank(card.player.rarity) >= rank('legendary')) {
            flash(RARITIES[card.player.rarity].color);
            confetti(card.player.rarity === 'secret' ? 64 : 30);
          }
        };

        const run = async () => {
          try {
            if (reducedMotion()) {
              revealAll();
              return;
            }
            for (let i = 0; i < nodes.length; i += 1) {
              await delay(i === 0 ? 280 : 175);
              if (skip) {
                revealAll();
                return;
              }
              revealOne(nodes[i], result.cards[i]);
            }
          } catch (error) {
            revealAll();
          }
        };

        dom.pullSkipBtn.onclick = () => {
          skip = true;
          revealAll();
        };

        const onClose = () => {
          busy = false;
          skip = true;
          dom.pullSkipBtn.onclick = null;
          dom.pullDialog.removeEventListener('close', onClose);
          dom.confetti.innerHTML = '';
          resolve();
        };
        dom.pullDialog.addEventListener('close', onClose);

        if (!dom.pullDialog.open) dom.pullDialog.showModal();
        run();
      });
    }

    /* ------------------------------ эффекты ----------------------------- */

    function flash(color) {
      if (reducedMotion()) return;
      dom.flash.style.setProperty('--flash-color', color || '#ffffff');
      dom.flash.classList.remove('is-on');
      void dom.flash.offsetWidth;
      dom.flash.classList.add('is-on');
      global.setTimeout(() => dom.flash.classList.remove('is-on'), 800);
    }

    function confetti(count) {
      if (reducedMotion()) return;
      const colors = ['#3ddc97', '#37c9ff', '#ffcf5c', '#ff4d6d', '#b06bff', '#ffffff'];
      const fragment = document.createDocumentFragment();
      for (let i = 0; i < count; i += 1) {
        const piece = h('i', 'confetti__piece');
        piece.style.setProperty('--x', `${Math.random() * 100}%`);
        piece.style.setProperty('--d', `${1 + Math.random() * 1.2}s`);
        piece.style.setProperty('--delay', `${Math.random() * 0.4}s`);
        piece.style.setProperty('--rot', `${Math.random() * 900 - 450}deg`);
        piece.style.setProperty('--drift', `${Math.random() * 160 - 80}px`);
        piece.style.background = colors[Math.floor(Math.random() * colors.length)];
        fragment.append(piece);
      }
      dom.confetti.append(fragment);
      global.setTimeout(() => {
        dom.confetti.innerHTML = '';
      }, 2800);
    }

    function toast(message, kind = 'info') {
      const node = h('div', `toast toast--${kind}`, message);
      dom.toasts.append(node);
      global.setTimeout(() => {
        node.classList.add('is-out');
        global.setTimeout(() => node.remove(), 320);
      }, 2600);
    }

    /* ------------------------------ индексы ----------------------------- */

    function renderWallet() {
      const state = engine.state();
      const summary = engine.collectionSummary();

      dom.coinsValue.textContent = fmt(state.coins);
      dom.collectionCount.textContent = `${summary.owned}/${summary.total}`;

      if (lastCoins !== null && lastCoins !== state.coins) animateCoins();
      lastCoins = state.coins;
    }

    function animateCoins() {
      dom.coinsBtn.classList.remove('is-bump');
      void dom.coinsBtn.offsetWidth;
      dom.coinsBtn.classList.add('is-bump');
    }

    function renderPity() {
      const pity = engine.pityInfo();
      const apply = (info, fill, text) => {
        const ratio = Math.min(1, info.current / info.limit);
        fill.style.width = `${Math.round(ratio * 100)}%`;
        text.textContent = `${info.current}/${info.limit}`;
      };
      apply(pity.epic, dom.pityEpicFill, dom.pityEpicText);
      apply(pity.legendary, dom.pityLegendaryFill, dom.pityLegendaryText);
    }

    function updateShop() {
      const state = engine.state();
      packViews.forEach(({ pack, buy }) => {
        const affordable = state.coins >= pack.price;
        buy.disabled = !affordable;
        buy.title = affordable ? '' : `Не хватает ${fmt(pack.price - state.coins)} 🪙`;
      });
    }

    function renderRescue() {
      const state = engine.state();
      const cheapest = Math.min(...PACKS.map((pack) => pack.price));
      const broke = state.coins < cheapest;
      dom.rescueBar.hidden = !broke;

      if (!broke) {
        stopRescueTimer();
        return;
      }

      const status = engine.rescueStatus();
      if (status.available) {
        dom.rescueBtn.disabled = false;
        dom.rescueBtn.textContent = `Получить ${fmt(status.amount)}`;
        stopRescueTimer();
      } else {
        dom.rescueBtn.disabled = true;
        dom.rescueBtn.textContent = `Через ${Math.ceil(status.waitMs / 1000)} с`;
        startRescueTimer();
      }
    }

    function startRescueTimer() {
      if (rescueTimer) return;
      rescueTimer = global.setInterval(() => {
        if (dom.rescueBar.hidden) {
          stopRescueTimer();
          return;
        }
        renderRescue();
      }, 1000);
    }

    function stopRescueTimer() {
      if (!rescueTimer) return;
      global.clearInterval(rescueTimer);
      rescueTimer = null;
    }

    function handleRescue() {
      const result = engine.requestRescue();
      if (result.granted) {
        Gacha.audio.coin();
        toast(`Спонсор перевёл ${fmt(result.amount)} 🪙`, 'gold');
      } else {
        toast(`Ещё рано: ${Math.ceil(result.waitMs / 1000)} с`, 'error');
      }
      render();
    }

    /* ------------------------------- индекс ----------------------------- */

    function rarityBars() {
      const summary = engine.collectionSummary();
      dom.rarityBars.innerHTML = '';
      TIERS.forEach((tier) => {
        const info = summary.byRarity[tier];
        const rarity = RARITIES[tier];
        const row = h('div', 'rarity-bar');
        row.style.setProperty('--bar-color', rarity.color);

        const head = h('div', 'rarity-bar__head');
        head.append(h('span', 'rarity-bar__name', rarity.name));
        head.append(h('span', 'rarity-bar__value', `${info.owned}/${info.total}`));

        const track = h('div', 'rarity-bar__track');
        const fill = h('i');
        fill.style.width = `${info.total ? (info.owned / info.total) * 100 : 0}%`;
        track.append(fill);

        row.append(head, track);
        dom.rarityBars.append(row);
      });
    }

    function matchesFilter(entry) {
      const { player, count } = entry;
      if (filter.status === 'owned' && count === 0) return false;
      if (filter.status === 'missing' && count > 0) return false;
      if (filter.rarity !== 'all' && player.rarity !== filter.rarity) return false;
      if (filter.query) {
        const haystack = `${player.name} ${player.country}`.toLowerCase();
        if (!haystack.includes(filter.query)) return false;
      }
      return true;
    }

    function renderCollection() {
      const summary = engine.collectionSummary();
      dom.collectionProgress.textContent =
        `${summary.owned} из ${summary.total} собрано · ${summary.percent}%`;

      rarityBars();

      const entries = engine
        .collectionList()
        .filter(matchesFilter)
        .sort(
          (a, b) =>
            rank(b.player.rarity) - rank(a.player.rarity) ||
            b.player.ovr - a.player.ovr ||
            a.player.name.localeCompare(b.player.name, 'ru')
        );

      dom.collectionGrid.innerHTML = '';
      entries.forEach(({ player, count }) => {
        dom.collectionGrid.append(buildCardBody(player, { locked: count === 0, count }));
      });
      dom.collectionEmpty.hidden = entries.length > 0;

      renderStats(summary);
    }

    function renderStats(summary) {
      const items = [
        ['Собрано', `${summary.owned}/${summary.total}`],
        ['Прокруток', fmt(summary.pulls)],
        ['Дубликатов', fmt(summary.duplicates)],
        ['Потрачено', `${fmt(summary.spent)} 🪙`],
        ['Возвращено за дубли', `${fmt(summary.refunded)} 🪙`],
        ['Лучшая карта', summary.best ? `${summary.best.name} · ${summary.best.ovr}` : '—']
      ];

      dom.collectionStats.innerHTML = '';
      items.forEach(([label, value]) => {
        const wrap = h('div', 'stats__item');
        wrap.append(h('dt', '', label));
        wrap.append(h('dd', '', value));
        dom.collectionStats.append(wrap);
      });
    }

    function openCollection() {
      Gacha.audio.click();
      renderCollection();
      if (!dom.collectionDialog.open) dom.collectionDialog.showModal();
    }

    /* --------------------------- подтверждение -------------------------- */

    function confirmAction({ title, text, okLabel }) {
      return new Promise((resolve) => {
        dom.confirmTitle.textContent = title;
        dom.confirmText.textContent = text;
        dom.confirmOk.textContent = okLabel;
        dom.confirmDialog.returnValue = 'cancel';

        const onClose = () => {
          dom.confirmDialog.removeEventListener('close', onClose);
          resolve(dom.confirmDialog.returnValue === 'ok');
        };
        dom.confirmDialog.addEventListener('close', onClose);
        if (!dom.confirmDialog.open) dom.confirmDialog.showModal();
      });
    }

    async function handleReset() {
      const confirmed = await confirmAction({
        title: 'Сбросить прогресс?',
        text: 'Коллекция, монеты, pity и статистика вернутся к старту. Отменить это нельзя.',
        okLabel: 'Сбросить'
      });
      if (!confirmed) return;
      engine.reset();
      render();
      renderCollection();
      toast('Прогресс сброшен', 'gold');
    }

    /* ------------------------------- звук ------------------------------- */

    function syncSoundButton() {
      const enabled = engine.state().settings.sound;
      dom.soundIcon.textContent = enabled ? '🔊' : '🔇';
      dom.soundBtn.setAttribute('aria-pressed', String(enabled));
      dom.soundBtn.title = enabled ? 'Выключить звук (M)' : 'Включить звук (M)';
    }

    function toggleSound() {
      const enabled = !engine.state().settings.sound;
      engine.setSound(enabled);
      Gacha.audio.setEnabled(enabled);
      syncSoundButton();
      if (enabled) Gacha.audio.click();
      toast(enabled ? 'Звук включён' : 'Звук выключен');
    }

    /* ---------------------------- шансы в UI ---------------------------- */

    function renderOdds() {
      const odds = engine.odds();
      dom.oddsList.innerHTML = '';
      odds.perTier.forEach((item) => {
        const li = h('li');
        const dot = h('span', 'odds__dot');
        dot.style.background = RARITIES[item.tier].color;
        li.append(dot);
        li.append(h('span', '', item.name));
        li.append(h('span', 'odds__num', formatPercent(item.weight)));
        li.append(h('span', 'odds__per-card', `${formatPercent(item.perCard)} за карту`));
        dom.oddsList.append(li);
      });
    }

    /* --------------------------- клавиатура ----------------------------- */

    function onKeydown(event) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target && target.closest && target.closest('input, textarea, select')) return;
      if (dom.pullDialog.open || dom.collectionDialog.open || dom.confirmDialog.open) return;

      const key = String(event.key).toLowerCase();
      if (key === 'i' || key === 'ш') {
        openCollection();
        return;
      }
      if (key === 'm' || key === 'ь') {
        toggleSound();
        return;
      }
      if (/^[1-6]$/.test(key)) {
        const pack = PACKS[Number(key) - 1];
        if (pack) buyPack(pack);
      }
    }

    /* ------------------------------ запуск ------------------------------ */

    function render() {
      renderWallet();
      renderPity();
      updateShop();
      renderRescue();
    }

    function init() {
      cache();
      Gacha.audio.setEnabled(engine.state().settings.sound);
      syncSoundButton();

      buildShop();
      renderOdds();
      render();

      const bonus = engine.claimDaily();
      if (bonus) toast(`Ежедневный бонус: +${fmt(bonus)} 🪙`, 'gold');
      render();

      if (engine.isMemoryOnly() && !storageWarned) {
        storageWarned = true;
        toast('Браузер не даёт сохранять прогресс — игра работает до перезагрузки', 'error');
      }

      dom.collectionBtn.addEventListener('click', openCollection);
      dom.coinsBtn.addEventListener('click', openCollection);
      dom.soundBtn.addEventListener('click', toggleSound);
      dom.collectionCloseBtn.addEventListener('click', () => dom.collectionDialog.close());
      dom.resetBtn.addEventListener('click', handleReset);
      dom.rescueBtn.addEventListener('click', handleRescue);

      dom.filterChips.forEach((chip) => {
        chip.addEventListener('click', () => {
          filter.status = chip.dataset.status;
          dom.filterChips.forEach((other) => other.classList.toggle('is-active', other === chip));
          renderCollection();
        });
      });

      dom.raritySelect.addEventListener('change', () => {
        filter.rarity = dom.raritySelect.value;
        renderCollection();
      });

      dom.searchInput.addEventListener('input', () => {
        filter.query = dom.searchInput.value.trim().toLowerCase();
        renderCollection();
      });

      document.addEventListener('keydown', onKeydown);

      const unlock = () => Gacha.audio.unlock();
      document.addEventListener('pointerdown', unlock, { once: true, passive: true });

      dom.pullDialog.addEventListener('cancel', () => {
        dom.confetti.innerHTML = '';
      });
    }

    return { init, render, toast };
  }

  Gacha.ui = { create };
})(typeof window !== 'undefined' ? window : globalThis);
