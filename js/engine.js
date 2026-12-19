/*
 * engine.js — вся игровая логика: экономика, роллы, pity-система, коллекция,
 * сохранение. Ни одной ссылки на DOM: движок можно запустить в Node и прогнать
 * симуляцию шансов (см. Gacha.engine.debug.simulate).
 */
(function (global) {
  'use strict';

  const Gacha = (global.Gacha = global.Gacha || {});
  const { TIERS, RARITIES, PLAYERS, PACKS } = Gacha.data;

  const STORAGE_KEY = 'fifa-gacha:v2';
  const START_COINS = 3000;
  const DAILY_BONUS = 500;
  const RESCUE_AMOUNT = 500;
  const RESCUE_COOLDOWN = 60 * 1000;
  const PITY = { epic: 10, legendary: 40 };
  const HISTORY_LIMIT = 40;

  const rank = (tier) => TIERS.indexOf(tier);

  /** Детерминированный ГПСЧ (mulberry32) — чтобы роллы можно было воспроизвести. */
  function createRng(seed) {
    let a = seed >>> 0;
    return function rng() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomSeed() {
    if (global.crypto && global.crypto.getRandomValues) {
      const buf = new Uint32Array(1);
      global.crypto.getRandomValues(buf);
      return buf[0];
    }
    return (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  }

  function todayKey(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function defaultState() {
    return {
      version: 2,
      coins: START_COINS,
      pulls: 0,
      spent: 0,
      refunded: 0,
      duplicates: 0,
      collection: {},
      history: [],
      pity: { epic: 0, legendary: 0 },
      stats: TIERS.reduce((acc, tier) => ((acc[tier] = 0), acc), {}),
      settings: { sound: true },
      lastDaily: null,
      lastRescue: 0
    };
  }

  /** Приводим что угодно из localStorage к валидному состоянию — без падений. */
  function normalize(raw) {
    const state = defaultState();
    if (!raw || typeof raw !== 'object') return state;

    const num = (value, fallback) =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;

    state.coins = Math.floor(num(raw.coins, START_COINS));
    state.pulls = Math.floor(num(raw.pulls, 0));
    state.spent = Math.floor(num(raw.spent, 0));
    state.refunded = Math.floor(num(raw.refunded, 0));
    state.duplicates = Math.floor(num(raw.duplicates, 0));
    state.lastRescue = Math.floor(num(raw.lastRescue, 0));

    if (raw.collection && typeof raw.collection === 'object') {
      const known = new Set(PLAYERS.map((p) => p.id));
      Object.keys(raw.collection).forEach((id) => {
        const count = raw.collection[id];
        if (known.has(id) && Number.isFinite(count) && count > 0) {
          state.collection[id] = Math.floor(count);
        }
      });
    }

    if (raw.pity && typeof raw.pity === 'object') {
      state.pity.epic = Math.min(Math.floor(num(raw.pity.epic, 0)), PITY.epic);
      state.pity.legendary = Math.min(Math.floor(num(raw.pity.legendary, 0)), PITY.legendary);
    }

    TIERS.forEach((tier) => {
      state.stats[tier] = Math.floor(num(raw.stats && raw.stats[tier], 0));
    });

    if (Array.isArray(raw.history)) {
      state.history = raw.history
        .filter((item) => item && typeof item.id === 'string' && TIERS.includes(item.rarity))
        .slice(0, HISTORY_LIMIT)
        .map((item) => ({
          id: item.id,
          rarity: item.rarity,
          isNew: Boolean(item.isNew),
          ts: Number(item.ts) || 0
        }));
    }

    state.settings.sound = !(raw.settings && raw.settings.sound === false);
    state.lastDaily = typeof raw.lastDaily === 'string' ? raw.lastDaily : null;
    return state;
  }

  function gameError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function createEngine() {
    let state = defaultState();
    let memoryOnly = false;
    let rng = createRng(randomSeed());

    function persist() {
      if (memoryOnly) return;
      try {
        global.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (error) {
        // приватный режим / переполнение / отключённое хранилище
        memoryOnly = true;
      }
    }

    function load() {
      try {
        const raw = global.localStorage.getItem(STORAGE_KEY);
        state = normalize(raw ? JSON.parse(raw) : null);
      } catch (error) {
        memoryOnly = true;
        state = defaultState();
      }
      return state;
    }

    /** Взвешенный выбор редкости с ограничением «не хуже minRank». */
    function rollTier(minRank) {
      const allowed = TIERS.filter((tier) => rank(tier) >= minRank);
      const total = allowed.reduce((sum, tier) => sum + RARITIES[tier].weight, 0);
      let roll = rng() * total;
      for (const tier of allowed) {
        const weight = RARITIES[tier].weight;
        if (roll < weight) return tier;
        roll -= weight;
      }
      return allowed[allowed.length - 1];
    }

    /** Один ролл: pity, выбор редкости, выбор карты внутри редкости, дубликат. */
    function rollCard(forceTier) {
      state.pity.epic += 1;
      state.pity.legendary += 1;

      let minRank = forceTier ? rank(forceTier) : 0;
      if (state.pity.legendary >= PITY.legendary) {
        minRank = Math.max(minRank, rank('legendary'));
      } else if (state.pity.epic >= PITY.epic) {
        minRank = Math.max(minRank, rank('epic'));
      }

      const tier = rollTier(minRank);
      const tierRank = rank(tier);

      if (tierRank >= rank('legendary')) state.pity.legendary = 0;
      if (tierRank >= rank('epic')) state.pity.epic = 0;

      const pool = PLAYERS.filter((player) => player.rarity === tier);
      const player = pool[Math.floor(rng() * pool.length)];

      const ownedBefore = state.collection[player.id] || 0;
      let refund = 0;

      if (ownedBefore === 0) {
        state.collection[player.id] = 1;
      } else {
        state.collection[player.id] = ownedBefore + 1;
        refund = RARITIES[tier].refund;
        state.refunded += refund;
        state.duplicates += 1;
        state.coins += refund;
      }

      state.pulls += 1;
      state.stats[tier] += 1;
      state.history.unshift({ id: player.id, rarity: tier, isNew: ownedBefore === 0, ts: Date.now() });
      if (state.history.length > HISTORY_LIMIT) state.history.length = HISTORY_LIMIT;

      return {
        player,
        isNew: ownedBefore === 0,
        refund,
        guaranteed: minRank > 0 && tierRank >= minRank
      };
    }

    function openPack(packId) {
      const pack = PACKS.find((item) => item.id === packId);
      if (!pack) throw gameError('unknown-pack', 'Такого пака не существует');
      if (state.coins < pack.price) {
        throw gameError('no-coins', `Не хватает ${pack.price - state.coins} монет`);
      }

      state.coins -= pack.price;
      state.spent += pack.price;

      const cards = [];
      for (let i = 0; i < pack.count; i += 1) {
        const forceTier = pack.guarantee && i === pack.count - 1 ? pack.guarantee : null;
        cards.push(rollCard(forceTier));
      }

      persist();

      return {
        pack,
        cards,
        balance: state.coins,
        newCount: cards.filter((card) => card.isNew).length,
        refund: cards.reduce((sum, card) => sum + card.refund, 0)
      };
    }

    function claimDaily() {
      const today = todayKey();
      if (state.lastDaily === today) return 0;
      state.lastDaily = today;
      state.coins += DAILY_BONUS;
      persist();
      return DAILY_BONUS;
    }

    function rescueStatus() {
      const cheapest = Math.min(...PACKS.map((pack) => pack.price));
      const waitMs = Math.max(0, state.lastRescue + RESCUE_COOLDOWN - Date.now());
      return {
        available: state.coins < cheapest && waitMs === 0,
        waitMs,
        amount: RESCUE_AMOUNT
      };
    }

    function requestRescue() {
      const status = rescueStatus();
      if (!status.available) return status;
      state.lastRescue = Date.now();
      state.coins += RESCUE_AMOUNT;
      persist();
      return { available: false, waitMs: RESCUE_COOLDOWN, amount: RESCUE_AMOUNT, granted: true };
    }

    function collectionList() {
      return PLAYERS.map((player) => ({ player, count: state.collection[player.id] || 0 }));
    }

    function collectionSummary() {
      const byRarity = {};
      TIERS.forEach((tier) => {
        const pool = PLAYERS.filter((player) => player.rarity === tier);
        byRarity[tier] = {
          total: pool.length,
          owned: pool.filter((player) => (state.collection[player.id] || 0) > 0).length
        };
      });

      const ownedCards = collectionList().filter((entry) => entry.count > 0);
      const best = ownedCards.reduce(
        (acc, entry) => (!acc || entry.player.ovr > acc.ovr ? entry.player : acc),
        null
      );
      const duplicates = Object.values(state.collection).reduce(
        (sum, count) => sum + Math.max(0, count - 1),
        0
      );

      return {
        owned: ownedCards.length,
        total: PLAYERS.length,
        percent: Math.round((ownedCards.length / PLAYERS.length) * 100),
        byRarity,
        best,
        duplicates,
        pulls: state.pulls,
        spent: state.spent,
        refunded: state.refunded,
        coins: state.coins
      };
    }

    function pityInfo() {
      return {
        epic: { current: state.pity.epic, limit: PITY.epic },
        legendary: { current: state.pity.legendary, limit: PITY.legendary }
      };
    }

    /** Таблица шансов, посчитанная из данных, а не вписанная руками в разметку. */
    function odds() {
      const legendaryPlus = TIERS.filter((tier) => rank(tier) >= rank('legendary')).reduce(
        (sum, tier) => sum + RARITIES[tier].weight,
        0
      );
      const epicPlus = TIERS.filter((tier) => rank(tier) >= rank('epic')).reduce(
        (sum, tier) => sum + RARITIES[tier].weight,
        0
      );
      return {
        perTier: TIERS.map((tier) => ({
          tier,
          name: RARITIES[tier].name,
          weight: RARITIES[tier].weight,
          perCard: RARITIES[tier].weight / PLAYERS.filter((p) => p.rarity === tier).length
        })),
        legendaryPlus,
        epicPlus
      };
    }

    function setSound(enabled) {
      state.settings.sound = Boolean(enabled);
      persist();
    }

    function reset() {
      const sound = state.settings.sound;
      state = defaultState();
      state.settings.sound = sound;
      persist();
    }

    /** Прогон N роллов без изменения прогресса — проверка шансов. */
    function simulate(iterations = 10000) {
      const snapshot = JSON.parse(JSON.stringify(state));
      const counts = TIERS.reduce((acc, tier) => ((acc[tier] = 0), acc), {});
      const n = Math.max(1, Math.floor(iterations));
      for (let i = 0; i < n; i += 1) counts[rollCard(null).player.rarity] += 1;
      state = snapshot;
      return {
        iterations: n,
        counts,
        percent: TIERS.reduce((acc, tier) => {
          acc[tier] = Number(((counts[tier] / n) * 100).toFixed(3));
          return acc;
        }, {})
      };
    }

    return {
      load,
      persist,
      state: () => state,
      openPack,
      claimDaily,
      rescueStatus,
      requestRescue,
      collectionList,
      collectionSummary,
      pityInfo,
      odds,
      setSound,
      reset,
      isMemoryOnly: () => memoryOnly,
      debug: { simulate, createRng, rollTier, rank }
    };
  }

  /** Хранилище-заглушка для Node и приватного режима. */
  function createMemoryStorage() {
    const map = new Map();
    return {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, String(value)),
      removeItem: (key) => map.delete(key),
      clear: () => map.clear()
    };
  }

  Gacha.engine = { create: createEngine, normalize, createRng, createMemoryStorage, PITY, STORAGE_KEY };
})(typeof window !== 'undefined' ? window : globalThis);
