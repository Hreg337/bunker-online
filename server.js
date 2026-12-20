const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2_000_000 });

app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();

const RECONNECT_GRACE_MS = 60_000;
const CHARACTER_FIELDS = ["age", "sex", "profession", "health", "trait", "hobby", "luggage", "bio", "body", "phobia", "inventory", "extra"];
// Способности, для применения которых нужно выбрать цель (и, для обмена, характеристику).
const TARGETED_ABILITIES = ["inspect", "silence", "swap"];

const basePack = {
  name: "Классическая катастрофа",
  apocalypse: "На Землю упал астероид. В космосе образовалась радиация, которая сделает поверхность непригодной для жизни на 20 лет.",
  bunker: "Небольшой бункер рассчитан на 8 человек. В хранилище есть провизия, фильтры и семена.",
  population: "600 409 196 человек",
  bunkerSize: "97 м²",
  stayTime: "2 года 3 месяца",
  foodWater: "На год и 6 месяцев",
  rooms: ["Был построен 37 лет назад", "Имеется запечатанный хранилище", "Кладовая с едой на 3 месяца", "Книги по медицине и психологии", "Пожарный щит"],
  durationSeconds: 3600,
  threats: ["Недостаток кислорода", "Разрушенная система связи", "В хранилище обнаружена утечка"]
};

const professions = ["Инженер", "Врач", "Химик", "Программист", "Фермер", "Учитель", "Военный", "Строитель", "Повар", "Актёр"];
const bios = ["Любит логику и порядок", "Умеет убеждать людей", "Хорошо работает в команде", "Долгое время жил вдали от города", "Коллекционирует редкие вещи", "Всегда проверяет факты"];
const health = ["Абсолютно здоров", "Лёгкая астма", "Аллергия", "Короткое зрение", "Бывший спортсмен", "Хроническая усталость"];
const traits = ["Тяга к лидерству", "Спокойный характер", "Развитая интуиция", "Склонность к риску", "Отличная память", "Панические реакции"];
const hobbies = ["Знает основы электротехники", "Умеет выращивать грибы", "Занимается радиоспортом", "Читает карты местности", "Собирал вещи для выживания", "Умеет ремонтировать технику"];
const luggageFallback = ["Аптечка", "Радиоприёмник", "Нож", "Семена", "Фильтр для воды", "Книга", "Топор", "Генератор"];
const bodyFallback = ["Крепкое (Рост 183 см)", "Среднее телосложение", "Атлетическое телосложение", "Хрупкое телосложение"];
const inventoryFallback = ["Крепкое (Рост 183 см)", "Рюкзак с инструментами", "Валеное масло (10 кг)", "Боксёрская груша", "Боксерская группа"];
const extraFallback = ["Не умеет читать", "Боксерская группа с перчатками", "Раковинный вид без вести пропавший"];
const phobiaFallback = ["Клаустрофобия", "Дерматофобия", "Акрофобия", "Страх темноты", "Арахнофобия"];

const defaultAbilities = [
  {id:"silence",title:"Радио молчания",description:"Игрок пропускает ответ соперника на два хода."},
  {id:"swap",title:"Обмен характеристиками",description:"Игрок меняется одной характеристикой с другим участником."},
  {id:"protect",title:"Защита от изгнания",description:"Игрок не может быть изгнан в ближайшем голосовании."},
  {id:"inspect",title:"Запрос информации",description:"Игрок раскрывает одну случайную характеристику соперника."},
  {id:"double",title:"Двойной голос",description:"Голос игрока засчитывается дважды."}
];

function shuffle(items) {
  return [...items].sort(() => Math.random() - 0.5);
}

function pickPackCard(pack, field, fallback) {
  const cards = pack?.playerCards?.[field];
  const available = Array.isArray(cards)
    ? cards.filter(card => (typeof card === "string" && card.trim()) || (typeof card === "number" && Number.isFinite(card)))
    : [];
  const pool = available.length ? available : fallback;
  return pool[Math.floor(Math.random() * pool.length)];
}

function packAbilities(pack) {
  const custom = Array.isArray(pack?.abilities)
    ? pack.abilities.map((ability, index) => ({
        id: String(ability?.id || `pack-${index}`).slice(0, 40),
        title: String(ability?.title || "").trim().slice(0, 60),
        description: String(ability?.description || "").trim().slice(0, 180)
      })).filter(ability => ability.title && ability.description)
    : [];
  return custom.length ? custom : defaultAbilities;
}

// Приводим присланный клиентом пак к безопасной и предсказуемой форме:
// ограничиваем длины, убираем мусор и не даём неизвестным полям попасть в комнату.
const PACK_CARD_FIELDS = ["sex", "age", "body", "profession", "health", "hobby", "trait", "phobia", "luggage", "inventory", "extra"];
const PACK_EFFECT_IDS = ["inspect", "silence", "swap", "protect", "double"];
const PACK_BACKGROUND_LIMIT = 900_000;
const PACK_BACKGROUND_RE = /^data:image\/(?:jpeg|png|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/;

// Фон пака — только картинка в data URL, которую подготовил редактор.
// Ссылки на внешние сайты и произвольные строки не принимаем.
function sanitizePackBackground(value) {
  if (typeof value !== "string") return "";
  if (value.length > PACK_BACKGROUND_LIMIT) return "";
  return PACK_BACKGROUND_RE.test(value) ? value : "";
}

function sanitizePack(pack) {
  const source = pack && typeof pack === "object" ? pack : {};
  const text = (value, max) => String(value ?? "").trim().slice(0, max);
  const list = (value, maxItems, maxLen) => Array.isArray(value)
    ? value.map(item => text(item, maxLen)).filter(Boolean).slice(0, maxItems)
    : [];
  const playerCards = {};
  for (const field of PACK_CARD_FIELDS) {
    const raw = Array.isArray(source.playerCards?.[field]) ? source.playerCards[field] : [];
    const values = [];
    for (const item of raw) {
      if (field === "age") {
        const age = Number(item);
        if (Number.isInteger(age) && age >= 1 && age <= 120) values.push(age);
      } else {
        const value = text(item, 120);
        if (value) values.push(value);
      }
      if (values.length >= 200) break;
    }
    if (values.length) playerCards[field] = values;
  }
  const usedEffects = new Set();
  const abilities = [];
  for (const ability of Array.isArray(source.abilities) ? source.abilities : []) {
    const title = text(ability?.title, 60);
    const description = text(ability?.description, 180);
    if (!title || !description) continue;
    const rawId = text(ability?.id, 40);
    let id = rawId;
    if (!PACK_EFFECT_IDS.includes(rawId) || usedEffects.has(rawId)) id = `pack-${abilities.length}`;
    else usedEffects.add(rawId);
    abilities.push({ id, title, description });
    if (abilities.length >= 12) break;
  }
  const duration = Number(source.durationSeconds);
  return {
    id: text(source.id, 60) || "classic",
    name: text(source.name, 60) || "Классическая катастрофа",
    apocalypse: text(source.apocalypse, 1200),
    population: text(source.population, 80) || "неизвестно",
    bunker: text(source.bunker, 800) || "Описание бункера не указано.",
    bunkerSize: text(source.bunkerSize, 40),
    stayTime: text(source.stayTime, 60),
    foodWater: text(source.foodWater, 60),
    durationSeconds: Number.isFinite(duration) ? Math.max(60, Math.min(21600, Math.round(duration))) : 3600,
    rooms: list(source.rooms, 40, 120),
    threats: list(source.threats, 30, 160),
    playerCards,
    abilities,
    backgroundImage: sanitizePackBackground(source.backgroundImage)
  };
}

function makeCharacter(index, pack) {
  return {
    id: `p${index}-${Date.now()}`,
    sex: pickPackCard(pack, "sex", ["Женщина", "Мужчина"]),
    age: Number(pickPackCard(pack, "age", Array.from({length:48}, (_, age) => age + 18))),
    profession: pickPackCard(pack, "profession", professions),
    health: pickPackCard(pack, "health", health),
    trait: pickPackCard(pack, "trait", traits),
    hobby: pickPackCard(pack, "hobby", hobbies),
    luggage: pickPackCard(pack, "luggage", luggageFallback),
    phobia: pickPackCard(pack, "phobia", phobiaFallback),
    body: pickPackCard(pack, "body", bodyFallback),
    inventory: pickPackCard(pack, "inventory", inventoryFallback),
    extra: pickPackCard(pack, "extra", extraFallback)
  };
}

/* ---------- Сериализация с учётом того, кому отправляем данные ---------- */

// Скрытые характеристики уходят только владельцу карточки. Остальные (включая
// ведущего) получают лишь уже открытые поля — ведущий открывает их через host:reveal.
function visibleCharacter(player, viewerId) {
  if (!player.character) return null;
  if (viewerId && player.id === viewerId) return { ...player.character };
  const result = {};
  for (const field of player.revealed || []) {
    if (Object.prototype.hasOwnProperty.call(player.character, field)) result[field] = player.character[field];
  }
  return result;
}

function ballotWeight(room, ballot) {
  const voter = room.players.find(player => player.id === ballot.voterId);
  return voter?.doubleVote ? 2 : 1;
}

function voteCountsMap(room) {
  const counts = new Map();
  for (const ballot of room.vote?.ballots || []) {
    counts.set(ballot.targetId, (counts.get(ballot.targetId) || 0) + ballotWeight(room, ballot));
  }
  return counts;
}

function publicRoom(room, viewerId = null, includeBackground = true) {
  const counts = room.vote ? voteCountsMap(room) : new Map();
  const myBallot = viewerId ? room.vote?.ballots.find(ballot => ballot.voterId === viewerId) : null;
  // Тяжёлую картинку фона отправляем только при входе в комнату, а в
  // регулярных обновлениях состояния отдаём пустую строку — клиент сохраняет
  // уже полученный фон у себя.
  const pack = includeBackground ? room.pack : { ...room.pack, backgroundImage: "" };
  return {
    code: room.code,
    name: room.name,
    phase: room.phase,
    round: room.round,
    hostId: room.hostId,
    players: room.players.map(player => ({
      id: player.id,
      name: player.name,
      ready: player.ready,
      character: visibleCharacter(player, viewerId),
      eliminated: player.eliminated,
      revealed: player.revealed || [],
      disconnected: Boolean(player.disconnected),
      silenced: player.silenced || 0,
      protected: Boolean(player.protected),
      doubleVote: Boolean(player.doubleVote),
      hasAbility: Boolean(player.ability),
      ability: player.ability?.used ? {
        id: player.ability.id,
        title: player.ability.title,
        description: player.ability.description,
        used: true
      } : null
    })),
    pack,
    seats: room.seats,
    timerSeconds: room.timerSeconds,
    timerRunning: room.timerRunning,
    gameSeconds: room.gameSeconds,
    gameDurationSeconds: room.gameDurationSeconds,
    lastRoll: room.lastRoll || null,
    survivorLimit: Math.floor(room.seats / 2),
    vote: room.vote ? {
      active: room.vote.active,
      counts: room.players.map(player => ({
        id: player.id,
        name: player.name,
        votes: counts.get(player.id) || 0
      })),
      ballotsClosed: room.vote.ballots.length,
      myVote: myBallot?.targetId || null
    } : null,
    chat: room.chat.slice(-50),
    actions: room.actions?.slice(-20) || [],
    log: room.log.slice(-30)
  };
}

function publicRoomList() {
  return [...rooms.values()].map(room => ({
    code: room.code,
    name: room.name,
    phase: room.phase,
    players: room.players.length,
    seats: room.seats,
    packName: room.pack?.name || "Классический пак",
    mode: room.mode || "host"
  }));
}

function roomRecipients(room) {
  return [...new Set([room.hostId, ...room.players.map(player => player.id)])]
    .filter(id => io.sockets.sockets.has(id));
}

function sendRoom(room, event) {
  for (const id of roomRecipients(room)) {
    io.to(id).emit(event, publicRoom(room, id, false));
  }
}

function broadcast(room) {
  sendRoom(room, "room:update");
}

function broadcastTimers(room) {
  io.to(room.code).emit("room:timers", {
    timerSeconds: room.timerSeconds,
    timerRunning: room.timerRunning,
    gameSeconds: room.gameSeconds
  });
}

function addLog(room, text, hostAction = false) {
  room.log.push({ text, time: new Date().toISOString() });
  broadcast(room);
  if (hostAction) io.to(room.code).emit("room:host-action", { text });
}

/* ---------- Жизненный цикл комнат и таймеров ---------- */

function clearRoomTimers(room) {
  if (room.timerId) { clearInterval(room.timerId); room.timerId = null; }
  if (room.gameTimerId) { clearInterval(room.gameTimerId); room.gameTimerId = null; }
  if (room.hostGraceTimer) { clearTimeout(room.hostGraceTimer); room.hostGraceTimer = null; }
  for (const player of room.players) {
    if (player.disconnectTimer) { clearTimeout(player.disconnectTimer); player.disconnectTimer = null; }
  }
}

function closeRoom(room, message) {
  if (!rooms.has(room.code)) return;
  rooms.delete(room.code);
  clearRoomTimers(room);
  io.to(room.code).emit("room:closed", message);
}

function removeSocketFromOldRoom(socket) {
  const oldCode = socket.data.roomCode;
  if (!oldCode) return;
  const oldRoom = rooms.get(oldCode);
  socket.data.roomCode = null;
  if (!oldRoom) return;
  socket.leave(oldCode);
  if (oldRoom.hostId === socket.id) {
    closeRoom(oldRoom, "Ведущий открыл другую комнату");
    return;
  }
  const player = oldRoom.players.find(item => item.id === socket.id);
  if (!player) return;
  if (player.disconnectTimer) { clearTimeout(player.disconnectTimer); player.disconnectTimer = null; }
  oldRoom.players = oldRoom.players.filter(item => item.id !== socket.id);
  if (oldRoom.vote) {
    oldRoom.vote.ballots = oldRoom.vote.ballots.filter(ballot => ballot.voterId !== socket.id);
  }
  addLog(oldRoom, `${player.name} покинул комнату`);
}

function tickSilence(room) {
  for (const player of room.players) {
    if ((player.silenced || 0) > 0) player.silenced -= 1;
  }
}

function makeCode() {
  let code;
  do {
    code = String(Math.floor(100000 + Math.random() * 900000));
  } while (rooms.has(code));
  return code;
}

function makePlayer(socket, name) {
  return {
    id: socket.id,
    name: String(name || "Игрок").trim().slice(0, 24) || "Игрок",
    ready: false,
    host: false,
    character: null,
    eliminated: false,
    revealed: [],
    ability: null,
    disconnected: false,
    silenced: 0,
    protected: false,
    doubleVote: false,
    disconnectTimer: null
  };
}

io.on("connection", socket => {
  socket.on("room:create", ({ name, seats, pack } = {}) => {
    removeSocketFromOldRoom(socket);
    const code = makeCode();
    const cleanPack = pack && pack.name ? sanitizePack(pack) : basePack;
    const room = {
      code,
      name: `${String(name || "Комната").slice(0, 20)} · убежище`,
      hostId: socket.id,
      phase: "lobby",
      round: 0,
      seats: Math.max(4, Math.min(8, Number(seats) || 8)),
      pack: cleanPack,
      timer: null,
      timerId: null,
      gameTimerId: null,
      hostGraceTimer: null,
      log: [{ text: "Комната создана", time: new Date().toISOString() }],
      timerSeconds: 0,
      timerRunning: false,
      gameSeconds: Number(cleanPack.durationSeconds) || 3600,
      gameDurationSeconds: Number(cleanPack.durationSeconds) || 3600,
      lastRoll: null,
      chat: [],
      actions: [],
      vote: null,
      players: []
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.emit("room:created", publicRoom(room, socket.id));
  });

  socket.on("room:join", ({ code, name } = {}) => {
    const room = rooms.get(String(code || "").trim());
    if (!room) return socket.emit("error:message", "Комната не найдена");
    if (room.phase !== "lobby") return socket.emit("error:message", "Игра уже началась");
    if (room.players.length >= room.seats) return socket.emit("error:message", "В комнате нет свободных мест");
    if (room.players.some(player => player.id === socket.id)) return;
    removeSocketFromOldRoom(socket);
    const player = makePlayer(socket, name);
    room.players.push(player);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    socket.emit("room:joined", publicRoom(room, socket.id));
    addLog(room, `${player.name} вошёл в комнату`);
  });

  socket.on("room:rejoin", ({ code, playerId } = {}) => {
    const room = rooms.get(String(code || "").trim());
    if (!room) return socket.emit("error:message", "Комната не найдена");
    if (room.hostId === playerId) {
      if (room.hostGraceTimer) { clearTimeout(room.hostGraceTimer); room.hostGraceTimer = null; }
      room.hostId = socket.id;
      socket.join(room.code);
      socket.data.roomCode = room.code;
      socket.emit("room:joined", publicRoom(room, socket.id));
      addLog(room, "Ведущий вернулся в игру");
      return;
    }
    const player = room.players.find(item => item.id === playerId && item.disconnected);
    if (!player) return socket.emit("error:message", "Не удалось восстановить подключение к комнате");
    if (player.disconnectTimer) { clearTimeout(player.disconnectTimer); player.disconnectTimer = null; }
    player.id = socket.id;
    player.disconnected = false;
    socket.join(room.code);
    socket.data.roomCode = room.code;
    socket.emit("room:joined", publicRoom(room, socket.id));
    if (player.ability) socket.emit("player:ability", player.ability);
    addLog(room, `${player.name} вернулся в игру`);
  });

  socket.on("player:ready", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const player = room.players.find(item => item.id === socket.id);
    if (player) {
      player.ready = !player.ready;
      broadcast(room);
    }
  });

  socket.on("host:start", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    if (room.phase !== "lobby") return;
    if (room.players.length < room.seats) {
      return socket.emit("error:message", `Для начала нужно заполнить все места: ${room.players.length}/${room.seats}`);
    }
    const abilities = packAbilities(room.pack);
    room.players.forEach((player, index) => {
      player.character = makeCharacter(index, room.pack);
      player.ready = true;
      player.eliminated = false;
      player.revealed = [];
      player.silenced = 0;
      player.protected = false;
      player.doubleVote = false;
      player.ability = {...abilities[Math.floor(Math.random() * abilities.length)], used:false};
      io.sockets.sockets.get(player.id)?.emit("player:ability", player.ability);
    });
    room.phase = "discussion";
    room.round = 1;
    room.gameSeconds = room.gameDurationSeconds;
    if (room.gameTimerId) clearInterval(room.gameTimerId);
    room.gameTimerId = setInterval(() => {
      room.gameSeconds -= 1;
      if (room.gameSeconds <= 0) {
        room.gameSeconds = 0;
        room.phase = "result";
        clearInterval(room.gameTimerId);
        room.gameTimerId = null;
        addLog(room, "Время игры завершилось", true);
      } else {
        broadcastTimers(room);
      }
    }, 1000);
    sendRoom(room, "room:started");
    addLog(room, "Игра началась", true);
  });

  socket.on("host:eliminate", ({ playerId } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    const player = room.players.find(item => item.id === playerId);
    if (player && !player.eliminated) {
      player.eliminated = true;
      addLog(room, `Ведущий исключил ${player.name}`, true);
    }
  });

  socket.on("host:kick", ({ playerId } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    if (playerId === room.hostId) return;
    const playerIndex = room.players.findIndex(player => player.id === playerId);
    if (playerIndex < 0) return;
    const [kicked] = room.players.splice(playerIndex, 1);
    if (kicked.disconnectTimer) { clearTimeout(kicked.disconnectTimer); kicked.disconnectTimer = null; }
    const kickedSocket = io.sockets.sockets.get(kicked.id);
    kickedSocket?.leave(room.code);
    if (kickedSocket) {
      kickedSocket.data.roomCode = null;
      kickedSocket.emit("room:closed", "Вас исключил ведущий");
    }
    if (room.vote) room.vote.ballots = room.vote.ballots.filter(ballot => ballot.voterId !== kicked.id);
    addLog(room, `${kicked.name} исключён ведущим`, true);
  });

  socket.on("chat:send", ({ text } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const player = room.players.find(item => item.id === socket.id);
    const cleanText = String(text || "").trim().slice(0, 500);
    if (!player || !cleanText) return;
    if ((player.silenced || 0) > 0) {
      return socket.emit("error:message", `Вы не можете писать: «Радио молчания» действует ещё ${player.silenced} ход.`);
    }
    room.chat.push({ playerId: player.id, name: player.name, text: cleanText, time: new Date().toISOString() });
    broadcast(room);
  });

  socket.on("player:reveal", ({ field } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    if (!CHARACTER_FIELDS.includes(field)) return;
    const player = room.players.find(item => item.id === socket.id);
    if (!player || player.eliminated || !player.character) return;
    player.revealed ||= [];
    if (!player.revealed.includes(field)) {
      player.revealed.push(field);
      addLog(room, `${player.name} раскрывает характеристику`);
    }
  });

  // Применение спецвозможности. payload: { targetId?, field? }
  socket.on("player:ability:use", (payload = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const player = room.players.find(item => item.id === socket.id);
    if (!player || player.eliminated) return;
    const ability = player.ability;
    if (!ability || ability.used) {
      socket.emit("error:message", "Спецвозможность недоступна");
      return;
    }
    const id = ability.id;
    const { targetId, field } = payload || {};

    if (TARGETED_ABILITIES.includes(id)) {
      const target = room.players.find(item => item.id === targetId && !item.eliminated && item.id !== socket.id);
      if (!target?.character) {
        socket.emit("error:message", "Выберите другого живого игрока");
        return;
      }
      if (id === "inspect") {
        const hiddenFields = Object.keys(target.character).filter(item => item !== "id" && !(target.revealed || []).includes(item));
        if (!hiddenFields.length) {
          socket.emit("error:message", "У этого игрока не осталось скрытых характеристик");
          return;
        }
        const chosen = hiddenFields[Math.floor(Math.random() * hiddenFields.length)];
        target.revealed ||= [];
        target.revealed.push(chosen);
        addLog(room, `${player.name} использует «Запрос информации» против ${target.name}: раскрыта характеристика`);
      } else if (id === "silence") {
        target.silenced = 2;
        addLog(room, `${player.name} использует «Радио молчания» против ${target.name}: тот пропустит два хода`);
      } else if (id === "swap") {
        const allowed = CHARACTER_FIELDS.filter(item => item !== "id");
        const chosen = allowed.includes(field) ? field : allowed[Math.floor(Math.random() * allowed.length)];
        [player.character[chosen], target.character[chosen]] = [target.character[chosen], player.character[chosen]];
        addLog(room, `${player.name} использует «Обмен характеристиками» с ${target.name}`);
      }
    } else if (id === "protect") {
      player.protected = true;
      addLog(room, `${player.name} активировал «Защиту от изгнания»: голосование не сможет его изгнать`);
    } else if (id === "double") {
      player.doubleVote = true;
      addLog(room, `${player.name} активировал «Двойной голос»: его голос будет учтён дважды`);
    } else {
      addLog(room, `${player.name} использовал спецвозможность «${ability.title}»`);
    }

    ability.used = true;
    socket.emit("player:ability", ability);
    broadcast(room);
  });

  socket.on("host:character", ({ playerId, field, value, random } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    const player = room.players.find(item => item.id === playerId);
    if (!player?.character) return;
    if (!CHARACTER_FIELDS.includes(field)) return;
    if (random) {
      const defaults = {
        age:Array.from({length:48},(_,age)=>age+18),
        sex:["Женщина","Мужчина"],
        profession:professions,
        health,
        trait:traits,
        hobby:hobbies,
        luggage:luggageFallback,
        bio:bios,
        body:bodyFallback,
        phobia:phobiaFallback,
        inventory:inventoryFallback,
        extra:extraFallback
      };
      const picked=pickPackCard(room.pack,field,defaults[field]);
      player.character[field]=field==="age"?Number(picked):picked;
    } else {
      const cleanValue = String(value || "").trim().slice(0, 80);
      if (!cleanValue) return socket.emit("error:message", "Введите новое значение характеристики");
      if (field === "age") {
        const age = Number(cleanValue);
        if (!Number.isFinite(age) || age < 1 || age > 120) return socket.emit("error:message", "Возраст должен быть числом от 1 до 120");
        player.character.age = Math.round(age);
      } else {
        player.character[field] = cleanValue;
      }
    }
    addLog(room, `Ведущий изменил характеристику «${field}» игрока ${player.name}`, true);
  });

  socket.on("host:swap-character", ({ firstId, secondId, field } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id || firstId === secondId) return;
    if (!CHARACTER_FIELDS.includes(field)) return;
    const first = room.players.find(player => player.id === firstId && !player.eliminated);
    const second = room.players.find(player => player.id === secondId && !player.eliminated);
    if (!first?.character || !second?.character) return;
    [first.character[field], second.character[field]] = [second.character[field], first.character[field]];
    addLog(room, `Ведущий обменял характеристику «${field}» игроков ${first.name} и ${second.name}`, true);
  });

  socket.on("host:inventory", ({ playerId, targetId, field, action } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id || !["luggage", "inventory"].includes(field)) return;
    const player = room.players.find(item => item.id === playerId && !item.eliminated);
    if (!player?.character) return;
    if (action === "remove") {
      player.character[field] = "Нет";
      addLog(room, `Ведущий удалил предмет «${field}» игрока ${player.name}`, true);
      return;
    }
    if (action !== "transfer" || targetId === playerId) return;
    const target = room.players.find(item => item.id === targetId && !item.eliminated);
    const item = String(player.character[field] || "").trim();
    if (!target?.character || !item || item === "Нет") return;
    const current = String(target.character[field] || "").trim();
    target.character[field] = (current && current !== "Нет" ? `${current}; ${item}` : item).slice(0, 120);
    player.character[field] = `Передано игроку ${target.name}`;
    addLog(room, `Ведущий перенёс предмет «${field}» от ${player.name} игроку ${target.name}`, true);
  });

  socket.on("host:bunker", ({ field, value, roomIndex } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    const cleanValue = String(value || "").trim().slice(0, 120);
    if (!cleanValue) return;
    if (field === "room") {
      const index = Number(roomIndex);
      if (!Number.isInteger(index) || index < 0 || index >= (room.pack.rooms || []).length) return;
      room.pack.rooms[index] = cleanValue;
    } else if (["bunkerSize", "stayTime", "foodWater"].includes(field)) {
      room.pack[field] = cleanValue;
    } else {
      return;
    }
    addLog(room, "Ведущий изменил параметры бункера", true);
  });

  socket.on("host:seats", ({ delta } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    const change = Number(delta);
    if (![-1, 1].includes(change)) return;
    room.seats = Math.max(4, Math.min(8, room.seats + change));
    if (room.seats < room.players.length) room.seats = room.players.length;
    addLog(room, `Ведущий изменил количество мест в бункере: ${room.seats}`, true);
  });

  socket.on("host:ability", ({ playerId, abilityId, title, description, random } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    const player = room.players.find(item => item.id === playerId);
    if (!player) return;
    const abilities = packAbilities(room.pack);
    let ability = null;
    if (random) {
      ability = {...abilities[Math.floor(Math.random() * abilities.length)]};
    }
    if (!random && abilityId === "custom") {
      const customTitle = String(title || "").trim().slice(0, 60);
      const customDescription = String(description || "").trim().slice(0, 180);
      ability = { id: "custom", title: customTitle || "Особая возможность", description: customDescription || "Ведущий определяет действие этой карты." };
    } else if (!random) {
      const selected=abilities.find(item=>item.id===abilityId);
      if(selected)ability={...selected};
    }
    if (!ability) return;
    player.ability = { ...ability, used: false };
    io.sockets.sockets.get(player.id)?.emit("player:ability", player.ability);
    addLog(room, `Ведущий выдал карточку «${ability.title}» игроку ${player.name}`, true);
  });

  socket.on("host:ability:clear", ({ playerId } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    const player = room.players.find(item => item.id === playerId);
    if (!player?.ability) return;
    player.ability = null;
    io.sockets.sockets.get(player.id)?.emit("player:ability", null);
    addLog(room, `Ведущий аннулировал спецвозможность игрока ${player.name}`, true);
  });

  socket.on("host:reveal", ({ playerId, field, hidden } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    const player = room.players.find(item => item.id === playerId);
    if (!player?.character) return;
    player.revealed ||= [];
    const revealed = player.revealed;
    let targets;
    if (field === "random") {
      // «Скрыть случайную» выбирает только из уже открытых, «открыть» — только из закрытых.
      targets = CHARACTER_FIELDS.filter(item => hidden
        ? revealed.includes(item)
        : !revealed.includes(item) && Object.prototype.hasOwnProperty.call(player.character, item));
    } else {
      targets = CHARACTER_FIELDS.filter(item => item === field && Object.prototype.hasOwnProperty.call(player.character, item));
    }
    const chosen = targets[Math.floor(Math.random() * targets.length)];
    if (!chosen) return;
    if (hidden) {
      if (!revealed.includes(chosen)) return;
      player.revealed = revealed.filter(item => item !== chosen);
      addLog(room, `Ведущий скрыл характеристику «${chosen}» игрока ${player.name}`, true);
    } else if (!revealed.includes(chosen)) {
      player.revealed.push(chosen);
      addLog(room, `Ведущий открыл характеристику «${chosen}» игрока ${player.name}`, true);
    }
  });

  socket.on("host:timer", ({ seconds } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    if (room.timerId) clearInterval(room.timerId);
    room.timerSeconds = Math.max(0, Math.min(600, Number(seconds) || 0));
    room.timerRunning = room.timerSeconds > 0;
    if (room.timerRunning) {
      room.timerId = setInterval(() => {
        room.timerSeconds -= 1;
        if (room.timerSeconds <= 0) {
          room.timerSeconds = 0;
          room.timerRunning = false;
          clearInterval(room.timerId);
          room.timerId = null;
          addLog(room, "Время вышло", true);
        } else {
          broadcastTimers(room);
        }
      }, 1000);
    } else {
      room.timerId = null;
    }
    broadcastTimers(room);
    addLog(room, room.timerRunning
      ? `Ведущий запустил таймер на ${room.timerSeconds} секунд`
      : "Ведущий сбросил таймер", true);
  });

  socket.on("host:timer:stop", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    room.timerRunning = false;
    if (room.timerId) clearInterval(room.timerId);
    room.timerId = null;
    broadcastTimers(room);
    addLog(room, "Ведущий поставил таймер на паузу", true);
  });

  socket.on("host:roll", ({ sides } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    const dice = Number(sides);
    if (dice !== 6 && dice !== 20) return;
    const value = Math.floor(Math.random() * dice) + 1;
    room.lastRoll = { sides: dice, value, at: Date.now() };
    addLog(room, `Ведущий бросил d${dice}: ${value}`, true);
  });

  socket.on("host:vote:open", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    if (room.phase === "lobby") return;
    room.phase = "vote";
    room.vote = { active: true, ballots: [] };
    addLog(room, "Ведущий открывает голосование", true);
  });

  socket.on("player:vote", ({ targetId } = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.vote?.active) return;
    const voter = room.players.find(player => player.id === socket.id);
    if (!voter || voter.eliminated) return;
    // Пустой targetId — игрок отменяет свой голос.
    if (targetId === null || targetId === undefined || targetId === "") {
      room.vote.ballots = room.vote.ballots.filter(ballot => ballot.voterId !== socket.id);
      broadcast(room);
      return;
    }
    if (targetId === socket.id) return socket.emit("error:message", "Нельзя голосовать против себя");
    const target = room.players.find(player => player.id === targetId && !player.eliminated);
    if (!target) return;
    room.vote.ballots = room.vote.ballots.filter(ballot => ballot.voterId !== socket.id);
    room.vote.ballots.push({ voterId: socket.id, targetId });
    broadcast(room);
  });

  socket.on("host:vote:close", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id || !room.vote) return;
    room.vote.active = false;
    tickSilence(room);
    const totals = room.players
      .filter(player => !player.eliminated)
      .map(player => ({ player, votes: room.vote.ballots.filter(ballot => ballot.targetId === player.id).reduce((sum, ballot) => sum + ballotWeight(room, ballot), 0) }))
      .sort((a, b) => b.votes - a.votes);
    // Защищённые от изгнания игроки не могут быть исключены этим голосованием.
    const eligible = totals.filter(item => !item.player.protected);
    const winner = eligible[0];
    const runnerUp = eligible[1];
    const clearEffects = () => room.players.forEach(player => { player.protected = false; player.doubleVote = false; });
    if (winner && winner.votes > 0 && (!runnerUp || winner.votes > runnerUp.votes)) {
      winner.player.eliminated = true;
      clearEffects();
      addLog(room, `${winner.player.name} покинул бункер по итогам голосования`);
    } else if (totals.some(player => player.votes > 0)) {
      clearEffects();
      addLog(room, "Голосование не дало однозначного результата");
    } else {
      clearEffects();
      addLog(room, "Голосование завершено без голосов");
    }
    const survivors = room.players.filter(player => !player.eliminated).length;
    if (survivors <= Math.floor(room.seats / 2)) {
      room.phase = "result";
      if (room.gameTimerId) { clearInterval(room.gameTimerId); room.gameTimerId = null; }
      broadcastTimers(room);
      addLog(room, "Группа сформирована: место в бункере определено", true);
    } else {
      room.phase = "discussion";
      addLog(room, "Ведущий завершил голосование", true);
    }
  });

  socket.on("host:reset", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    if (room.timerId) { clearInterval(room.timerId); room.timerId = null; }
    if (room.gameTimerId) { clearInterval(room.gameTimerId); room.gameTimerId = null; }
    room.phase = "lobby";
    room.round = 0;
    room.timerSeconds = 0;
    room.timerRunning = false;
    room.gameSeconds = room.gameDurationSeconds;
    room.lastRoll = null;
    room.vote = null;
    room.chat = [];
    room.actions = [];
    room.players.forEach(player => {
      player.ready = false;
      player.character = null;
      player.eliminated = false;
      player.revealed = [];
      player.ability = null;
      player.silenced = 0;
      player.protected = false;
      player.doubleVote = false;
    });
    room.log = [{ text: "Комната сброшена", time: new Date().toISOString() }];
    broadcast(room);
    io.to(room.code).emit("room:host-action", { text: "Ведущий сбросил игру" });
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    socket.data.roomCode = null;
    if (!room) return;
    if (room.hostId === socket.id) {
      // Даём ведущему минуту на переподключение (обрыв сети, перезагрузка страницы).
      if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
      room.hostGraceTimer = setTimeout(() => closeRoom(room, "Ведущий не вернулся в игру"), RECONNECT_GRACE_MS);
      addLog(room, "Ведущий потерял соединение. Ожидаем переподключения…");
      return;
    }
    const player = room.players.find(item => item.id === socket.id);
    if (!player) return;
    player.disconnected = true;
    if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
    player.disconnectTimer = setTimeout(() => {
      player.disconnectTimer = null;
      if (!rooms.has(room.code)) return;
      room.players = room.players.filter(item => item.id !== player.id);
      if (room.vote) room.vote.ballots = room.vote.ballots.filter(ballot => ballot.voterId !== player.id);
      addLog(room, `${player.name} отключился и не вернулся в игру`);
    }, RECONNECT_GRACE_MS);
    addLog(room, `${player.name} потерял соединение. Ожидаем переподключения…`);
  });
});

app.get("/api/pack", (_req, res) => res.json(basePack));
app.get("/api/rooms", (_req, res) => res.json(publicRoomList()));

const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", () => {
  console.log(`Bunker running on port ${port}`);
  console.log(`LAN: http://26.102.119.160:${port}`);
});
