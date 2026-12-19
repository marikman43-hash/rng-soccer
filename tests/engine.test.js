/*
 * Тесты движка без браузера и без зависимостей:  node tests/engine.test.js
 * Проверяют данные, математику шансов, pity, экономику и устойчивость к битому localStorage.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

function makeSandbox() {
  const store = new Map();
  const sandbox = {
    console,
    Math,
    Date,
    JSON,
    Intl,
    Number,
    Object,
    Array,
    Set,
    Map,
    String,
    Boolean,
    Error,
    isFinite,
    parseInt,
    parseFloat,
    setTimeout,
    clearTimeout,
    crypto,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key)
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  ['data', 'engine'].forEach((file) => {
    const code = fs.readFileSync(path.join(ROOT, 'js', `${file}.js`), 'utf8');
    vm.runInContext(code, sandbox, { filename: `${file}.js` });
  });
  return { sandbox, store, core: sandbox.Gacha };
}

let failures = 0;
let passed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`  ✗ ${name}\n      ${error.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message || 'условие не выполнено');
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message || 'значения не равны'}: получено ${actual}, ожидалось ${expected}`);
}

const { sandbox, store, core } = makeSandbox();
const { TIERS, RARITIES, PLAYERS, PACKS } = core.data;
const STORAGE_KEY = core.engine.STORAGE_KEY;

function newEngine() {
  // каждый тест стартует с чистого хранилища
  store.clear();
  const engine = core.engine.create();
  engine.load();
  return engine;
}

function engineFromStorage() {
  const engine = core.engine.create();
  engine.load();
  return engine;
}

console.log('\nДанные');
test('веса редкостей в сумме дают ровно 100', () => {
  const sum = TIERS.reduce((acc, tier) => acc + RARITIES[tier].weight, 0);
  assertEqual(sum, 100, 'сумма весов');
});
test('у каждой карты уникальный id и имя', () => {
  assertEqual(new Set(PLAYERS.map((p) => p.id)).size, PLAYERS.length, 'уникальные id');
  assertEqual(new Set(PLAYERS.map((p) => p.name)).size, PLAYERS.length, 'уникальные имена');
});
test('все карты ссылаются на существующую редкость', () => {
  PLAYERS.forEach((player) => assert(TIERS.includes(player.rarity), `${player.name}: редкость ${player.rarity}`));
});
test('в каждой редкости есть карты', () => {
  TIERS.forEach((tier) => {
    const count = PLAYERS.filter((player) => player.rarity === tier).length;
    assert(count > 0, `пустая редкость: ${tier}`);
  });
});
test('паки дороже нуля и ссылаются на валидные гарантии', () => {
  PACKS.forEach((pack) => {
    assert(pack.price > 0, `${pack.id}: цена`);
    if (pack.guarantee) assert(TIERS.includes(pack.guarantee), `${pack.id}: гарантия`);
  });
});
test('скидка на больших паках реальна', () => {
  const perCard = PACKS.filter((pack) => !pack.guarantee).map((pack) => pack.price / pack.count);
  for (let i = 1; i < perCard.length; i += 1) {
    assert(perCard[i] < perCard[i - 1], `цена за карту должна падать: ${perCard.join(', ')}`);
  }
});

console.log('\nЭкономика');
test('стартовый баланс и ежедневный бонус', () => {
  const engine = newEngine();
  const start = engine.state().coins;
  assert(start >= 3000, `стартовые монеты: ${start}`);
  assertEqual(engine.claimDaily(), 500, 'бонус дня');
  assertEqual(engine.claimDaily(), 0, 'бонус дня повторно');
});
test('нельзя купить пак без денег', () => {
  const engine = newEngine();
  engine.state().coins = 0;
  let code = null;
  try {
    engine.openPack('ultra');
  } catch (error) {
    code = error.code;
  }
  assertEqual(code, 'no-coins', 'код ошибки');
  assertEqual(engine.state().coins, 0, 'баланс не ушёл в минус');
});
test('спонсор работает с кулдауном', () => {
  const engine = newEngine();
  engine.state().coins = 0;
  const first = engine.requestRescue();
  assert(first.granted, 'первая помощь должна пройти');
  assertEqual(engine.state().coins, 500, 'начисление');
  assertEqual(engine.requestRescue().granted, undefined, 'второй раз — отказ');
});
test('дубликаты возвращают монеты и не выходят в плюс', () => {
  const engine = newEngine();
  engine.state().coins = 1_000_000;
  const before = engine.state().coins;
  const result = engine.openPack('ultra');
  const refund = result.cards.reduce((sum, card) => sum + card.refund, 0);
  assertEqual(engine.state().coins, before - 850 + refund, 'баланс после пака');
  const totalRefund = TIERS.reduce((sum, tier) => sum + (RARITIES[tier].weight / 100) * RARITIES[tier].refund, 0);
  assert(totalRefund < 85, `возврат за карту (${totalRefund.toFixed(1)}) должен быть меньше цены карты (85)`);
});

console.log('\nРоллы и pity');
test('новые карты попадают в коллекцию, повторные — нет', () => {
  const engine = newEngine();
  engine.state().coins = 100_000;
  const pack = engine.openPack('ultra');
  const owned = Object.keys(engine.state().collection).length;
  assert(owned <= pack.cards.length, 'в коллекции не больше карт, чем выпало');
  pack.cards.forEach((card) => assert(engine.state().collection[card.player.id] >= 1, card.player.name));
});
test('серия без EPIC+ не превышает 10 прокруток', () => {
  const engine = newEngine();
  engine.state().coins = 1e9;
  let dry = 0;
  let maxDry = 0;
  for (let i = 0; i < 3000; i += 1) {
    engine.state().coins += 100;
    const [card] = engine.openPack('single').cards;
    if (TIERS.indexOf(card.player.rarity) >= TIERS.indexOf('epic')) dry = 0;
    else {
      dry += 1;
      maxDry = Math.max(maxDry, dry);
    }
  }
  assert(maxDry <= 10, `максимальная серия: ${maxDry}`);
});
test('гарантия EPIC+ в элитном паке соблюдается', () => {
  const engine = newEngine();
  engine.state().coins = 1e6;
  for (let i = 0; i < 200; i += 1) {
    const pack = engine.openPack('elite');
    const best = Math.max(...pack.cards.map((card) => TIERS.indexOf(card.player.rarity)));
    assert(best >= TIERS.indexOf('epic'), `пак ${i}: нет EPIC+`);
  }
});
test('секретный пак даёт только MYTHIC+', () => {
  const engine = newEngine();
  engine.state().coins = 1e6;
  for (let i = 0; i < 50; i += 1) {
    const [card] = engine.openPack('secret').cards;
    const tier = card.player.rarity;
    assert(tier === 'mythic' || tier === 'secret', `выпало ${tier}`);
  }
});
test('симуляция не меняет прогресс', () => {
  const engine = newEngine();
  const before = JSON.stringify(engine.state());
  const report = engine.debug.simulate(5000);
  assertEqual(JSON.stringify(engine.state()), before, 'состояние не должно меняться');
  assertEqual(Object.keys(report.percent).length, TIERS.length, 'все редкости в отчёте');
  const total = TIERS.reduce((sum, tier) => sum + report.percent[tier], 0);
  assert(Math.abs(total - 100) < 0.5, `сумма процентов: ${total}`);
});
test('шансы совпадают с весами (с поправкой на pity)', () => {
  const engine = newEngine();
  const report = engine.debug.simulate(200000);
  TIERS.forEach((tier) => {
    const nominal = RARITIES[tier].weight;
    const measured = report.percent[tier];
    assert(measured > nominal * 0.5 && measured < nominal * 2.5, `${tier}: ожидали ~${nominal}%, получили ${measured}%`);
  });
});

console.log('\nСохранение');
test('прогресс переживает перезагрузку', () => {
  const engine = newEngine();
  engine.state().coins = 50000;
  engine.openPack('ultra');
  const coins = engine.state().coins;
  const cards = Object.keys(engine.state().collection).length;
  const reloaded = engineFromStorage();
  assertEqual(reloaded.state().coins, coins, 'монеты');
  assertEqual(Object.keys(reloaded.state().collection).length, cards, 'коллекция');
});
test('битый JSON не ломает игру', () => {
  newEngine();
  store.set(STORAGE_KEY, '{это не json');
  const engine = engineFromStorage();
  assertEqual(engine.state().coins, 3000, 'монеты по умолчанию');
  assertEqual(Object.keys(engine.state().collection).length, 0, 'пустая коллекция');
});
test('мусор в сохранении отфильтровывается', () => {
  store.set(
    STORAGE_KEY,
    JSON.stringify({
      coins: -100,
      collection: { messi: 2, ghost: 10, zidane: 'три' },
      pity: { epic: 999, legendary: 'x' },
      stats: { common: 'много' }
    })
  );
  const engine = engineFromStorage();
  assertEqual(engine.state().coins, 3000, 'отрицательный баланс заменён');
  assertEqual(Object.keys(engine.state().collection).length, 1, 'неизвестные карты выкинуты');
  assertEqual(engine.state().collection.messi, 2, 'валидный дубль сохранён');
  assert(engine.state().pity.epic <= 10, 'pity ограничен');
  assertEqual(engine.state().pity.legendary, 0, 'нечисловой pity сброшен');
  assertEqual(engine.state().stats.common, 0, 'мусорная статистика сброшена');
});
test('reset чистит прогресс, но не настройки', () => {
  const engine = newEngine();
  engine.setSound(false);
  engine.state().coins = 777;
  engine.reset();
  assertEqual(engine.state().coins, 3000, 'монеты');
  assertEqual(Object.keys(engine.state().collection).length, 0, 'коллекция');
  assertEqual(engine.state().settings.sound, false, 'звук сохранён');
});

console.log('\nСводка');
console.log(`  пройдено: ${passed}, провалено: ${failures}`);
if (failures > 0) process.exit(1);
console.log('  всё зелёное\n');
