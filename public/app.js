const socket = io();
const app = document.querySelector("#app");
const toast = document.querySelector("#toast");

let state = null;
let selfId = null;
let activeTab = "create";
let customPacks = loadCustomPacks();
let selectedPackId = localStorage.getItem("bunker-selected-pack") || "classic";
let profileName = localStorage.getItem("bunker-name") || "Рустам";
let characteristicMode = "random";
let privateAbility = null;
let hostDrawerOpen = localStorage.getItem("bunker-host-drawer") !== "closed";
let hostDrawerScrollTop = 0;
let hostActionToastTimeout = null;
let hostActionToastQueue = [];
let pendingCode = null;

// Пришли по приглашению вида "…#123456" — сразу открываем вкладку входа и подставляем код.
const hashCode = location.hash.match(/^#(\d{6})$/);
if (hashCode) { activeTab = "join"; pendingCode = hashCode[1]; }

const SESSION_KEY = "bunker-session";
const TARGETED_ABILITIES = ["inspect", "silence", "swap"];
const SWAP_FIELDS = [["sex","Пол"],["age","Возраст"],["body","Телосложение"],["profession","Профессия"],["health","Здоровье"],["hobby","Хобби"],["trait","Человеческая черта"],["phobia","Фобия/страх"],["luggage","Рюкзак"],["inventory","Крупный инвентарь"],["extra","Дополнительное сведение"]];

const profileNameElement=document.querySelector("#profileName");
if(profileNameElement)profileNameElement.textContent=profileName;

function readSession() {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
}
function rememberSession(room) {
  if (!room || !room.code || !selfId) return;
  const participantId = room.hostId === selfId ? selfId : room.players.find(p => p.id === selfId)?.id;
  if (participantId) sessionStorage.setItem(SESSION_KEY, JSON.stringify({ code: room.code, playerId: participantId }));
}
function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
  pendingCode = null;
}
// Сервер не гоняет картинку фона в каждом обновлении комнаты — если в
// очередном снимке её нет, оставляем ту, что уже пришла при входе в комнату.
function preservePackBackground(room) {
  if (room?.pack && state?.code === room.code && !room.pack.backgroundImage && state.pack?.backgroundImage) {
    room.pack.backgroundImage = state.pack.backgroundImage;
  }
  return room;
}
function acceptRoom(room) {
  preservePackBackground(room);
  state = room;
  pendingCode = null;
  rememberSession(room);
  render();
}

socket.on("connect", () => {
  selfId = socket.id;
  // После обрыва связи или перезагрузки страницы возвращаемся в ту же комнату.
  const session = readSession();
  if (session?.code && session?.playerId && session.playerId !== socket.id) {
    socket.emit("room:rejoin", { code: session.code, playerId: session.playerId });
  }
});
socket.on("room:created", acceptRoom);
socket.on("room:joined", acceptRoom);
socket.on("room:update", room => {
  if (!state || !room || state.code !== room.code) return;
  preservePackBackground(room);
  const timerOnly=isTimerOnlyUpdate(state,room);
  state=room;
  rememberSession(state);
  if(timerOnly)updateHostTimerDisplay();
  else render();
});
socket.on("room:timers", timers => {
  if(!state)return;
  state.timerSeconds=Number(timers.timerSeconds)||0;
  state.timerRunning=Boolean(timers.timerRunning);
  state.gameSeconds=Number(timers.gameSeconds)||0;
  updateHostTimerDisplay();
});
socket.on("room:host-action", action => showHostActionToast(action.text));
socket.on("room:started", acceptRoom);
socket.on("error:message", message => { showToast(message); if (!state) clearSession(); });
socket.on("room:closed", message => { state = null; privateAbility = null; clearSession(); showToast(message); render(); });
socket.on("player:ability", ability => {
  privateAbility = ability;
  render();
});

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 2600);
}

function showHostActionToast(message) {
  const toast=document.querySelector("#hostActionToast");
  if(!toast||!message)return;
  hostActionToastQueue.push(message);
  if(hostActionToastTimeout)return;
  const showNext=()=>{
    const nextMessage=hostActionToastQueue.shift();
    if(!nextMessage){hostActionToastTimeout=null;return;}
    toast.textContent=nextMessage;
    toast.classList.remove("show");
    void toast.offsetWidth;
    toast.classList.add("show");
    hostActionToastTimeout=setTimeout(()=>{
      toast.classList.remove("show");
      hostActionToastTimeout=setTimeout(showNext,120);
    },2600);
  };
  showNext();
}

function isTimerOnlyUpdate(previous,next) {
  if(!previous||previous.code!==next.code)return false;
  const {timerSeconds:previousTimer,timerRunning:previousRunning,gameSeconds:previousGame,...previousState}=previous;
  const {timerSeconds:nextTimer,timerRunning:nextRunning,gameSeconds:nextGame,...nextState}=next;
  return JSON.stringify(previousState)===JSON.stringify(nextState)&&
    (previousTimer!==nextTimer||previousRunning!==nextRunning||previousGame!==nextGame);
}

function updateHostTimerDisplay() {
  const timer=document.querySelector("#hostTimerValue");
  const status=document.querySelector("#hostTimerStatus");
  const gameTimer=document.querySelector("#hostGameTimerValue");
  const endTimer=document.querySelector("#gameEndTimerValue");
  const endStatus=document.querySelector("#gameEndTimerStatus");
  const publicTimer=document.querySelector("#publicActionTimerValue");
  const publicStatus=document.querySelector("#publicActionTimerStatus");
  if(timer)timer.textContent=formatTime(state?.timerSeconds);
  if(status)status.textContent=state?.timerRunning?"Идёт":state?.timerSeconds?"На паузе":"Остановлен";
  if(gameTimer)gameTimer.textContent=formatDuration(state?.gameSeconds);
  if(endTimer)endTimer.textContent=formatDuration(state?.gameSeconds);
  if(endStatus)endStatus.textContent=gameEndStatusText();
  if(publicTimer)publicTimer.textContent=formatTime(state?.timerSeconds);
  if(publicStatus)publicStatus.textContent=state?.timerRunning?"Идёт":state?.timerSeconds?"На паузе":"Остановлен";
}

function gameEndStatusText() {
  if(state?.phase==="result")return "Игра завершена";
  if((Number(state?.gameSeconds)||0)<=0)return "Время вышло";
  return "Осталось до конца";
}

function formatTime(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function formatDuration(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const secs = value % 60;
  return `${String(hours).padStart(2,"0")}:${String(minutes).padStart(2,"0")}:${String(secs).padStart(2,"0")}`;
}

function saveProfile(name) {
  profileName = name.trim() || "Игрок";
  localStorage.setItem("bunker-name", profileName);
  const profileNameElement=document.querySelector("#profileName");
  if(profileNameElement)profileNameElement.textContent=profileName;
}

function homeScreen() {
  const packs = allPacks();
  if (!packs.length) packs.push({ id: "classic", name: "Классическая катастрофа" });
  if (!packs.some(pack => pack.id === selectedPackId)) selectedPackId = packs[0].id;
  app.innerHTML = `
    <section class="home-page">
      <div class="hero">
        <div>
          <div class="eyebrow">СЕКТОР 07 · ИГРА НА ВЫЖИВАНИЕ</div>
          <h1>Докажи всем,<br>что именно <span>ты</span> должен попасть в бункер</h1>
          <p>Обсуждайте карты, раскрывайте секреты и принимайте решения о том, кому достанется место в убежище.</p>
        </div>
        <div class="home-actions">
          <div class="room-panel">
            <div class="tabs">
              <button class="tab ${activeTab==="create"?"active":""}" data-tab="create">Создать игру</button>
              <button class="tab ${activeTab==="join"?"active":""}" data-tab="join">Быстрый вход</button>
            </div>
            ${activeTab==="create" ? `
              <div class="field"><label>Никнейм</label><input id="hostName" maxlength="24" value="${esc(profileName)}"></div>
              <div class="form-row">
                <div class="field"><label>Мест в бункере</label><select id="seatCount"><option selected>4</option><option>5</option><option>6</option><option>7</option><option>8</option></select></div>
                <div class="field"><label>Пак катастроф</label><select id="packSelect">${packs.map(p=>`<option value="${esc(p.id)}" ${selectedPackId===p.id?"selected":""}>${esc(p.name)}${isBuiltinPack(p.id)?"":" (свой)"}</option>`).join("")}</select></div>
              </div>
              <button class="primary" id="createRoom">Создать комнату</button>
                <button class="demo-button" id="openPacks">Мои паки и сценарии</button>
                <button class="demo-button" data-screen="rules">Правила игры</button>
            ` : `
              <div class="field"><label>Никнейм</label><input id="playerName" maxlength="24" value="${esc(profileName)}"></div>
              <div class="field"><label>Код комнаты</label><input class="code-input" id="roomCode" maxlength="6" inputmode="numeric" placeholder="000000" value="${esc(pendingCode||"")}"></div>
              <button class="primary" id="joinRoom">Войти в комнату</button>
            `}
          </div>
        </div>
      </div>

      <div class="rooms-section">
        <div class="section-heading"><div><div class="eyebrow">СЕТЬ УБЕЖИЩ</div><h2>Активные комнаты</h2></div><span class="live-count">● 3 комнаты онлайн</span></div>
        <div class="room-list" id="activeRooms">${roomLoading()}</div>
      </div>
    </section>`;

  document.querySelectorAll("[data-tab]").forEach(tab => tab.onclick = () => { activeTab=tab.dataset.tab; homeScreen(); });
  document.querySelector("#packSelect")?.addEventListener("change",event=>{
    selectedPackId=event.target.value;
    localStorage.setItem("bunker-selected-pack",selectedPackId);
  });
  document.querySelector("#createRoom")?.addEventListener("click", () => {
    const name=document.querySelector("#hostName").value.trim();
    if(!name) return showToast("Введите никнейм");
    saveProfile(name);
    const pack=packs.find(item=>item.id===document.querySelector("#packSelect").value)||packs[0];
    socket.emit("room:create",{name,seats:document.querySelector("#seatCount").value,pack});
  });
  document.querySelector("#openPacks")?.addEventListener("click",packsScreen);
  document.querySelector("#joinRoom")?.addEventListener("click", () => {
    const name=document.querySelector("#playerName").value.trim();
    const code=document.querySelector("#roomCode").value.trim();
    if(!name) return showToast("Введите никнейм");
    if(!/^\d{6}$/.test(code)) return showToast("Код состоит из 6 цифр");
    saveProfile(name);
    socket.emit("room:join",{name,code});
  });
  loadRooms();
}

function roomRow(name,status,count,pack,action,code) {
  return `<div class="room-row">
    <div class="room-name"><span class="status-light ${action==="open"?"":"red"}"></span><div><strong>${name}</strong><span>${status}</span></div></div>
    <span class="room-pack">${pack}</span><span class="room-count">${count}</span>
    <button class="secondary ${action==="watch"?"watch-button":""}" data-room-code="${code}">${action==="watch"?"Смотреть":"Войти"}</button>
  </div>`;
}

function roomLoading() {
  return `<div class="room-row"><div class="room-name"><span class="status-light"></span><div><strong>Поиск комнат...</strong><span>Подключение к сети убежищ</span></div></div></div>`;
}

async function loadRooms() {
  const list=document.querySelector("#activeRooms");
  if(!list)return;
  try {
    const response=await fetch("/api/rooms");
    const rooms=await response.json();
    const counter=document.querySelector(".live-count");
    if(counter)counter.textContent=`● ${rooms.length} ${rooms.length===1?"комната":"комнат"} онлайн`;
    if(!rooms.length){
      list.innerHTML=`<div class="room-row"><div class="room-name"><span class="status-light"></span><div><strong>Активных комнат пока нет</strong><span>Создайте первую комнату</span></div></div></div>`;
      return;
    }
    list.innerHTML=rooms.map(room=>{
      const status=room.phase==="lobby"?"Ожидание игроков":"Идёт игра";
      return roomRow(room.name,status,`${room.players}/${room.seats}`,room.packName,room.phase==="lobby"?"open":"watch",room.code);
    }).join("");
    bindRoomButtons();
  } catch {
    list.innerHTML=`<div class="room-row"><div class="room-name"><span class="status-light red"></span><div><strong>Сеть недоступна</strong><span>Проверьте подключение к серверу</span></div></div></div>`;
  }
}

function bindRoomButtons() {
  document.querySelectorAll("[data-room-code]").forEach(button=>{
    button.onclick=()=>{
      activeTab="join";
      homeScreen();
      setTimeout(()=>{
        const input=document.querySelector("#roomCode");
        if(input)input.value=button.dataset.roomCode;
      },0);
    };
  });
}

function lobbyScreen() {
  const isHost=state.hostId===selfId;
  const me=state.players.find(p=>p.id===selfId);
  app.innerHTML=`<section class="lobby-page">
    <div class="lobby-main">
      <div class="page-heading"><div><div class="eyebrow">КОМНАТА #${state.code}</div><h2>Лобби ожидания</h2></div><div class="page-heading-actions"><span class="phase-badge">Ожидание игроков</span><button class="secondary" data-screen="rules">Правила</button></div></div>
      <div class="lobby-grid">${state.players.map(player=>`
        <div class="lobby-player ${player.ready?"ready":""}">
          <div class="avatar">${esc(player.name.charAt(0).toUpperCase())}</div>
          <div><strong>${esc(player.name)}</strong><span>${player.id===state.hostId?"Ведущий":player.ready?"Готов":"Не готов"}</span></div>
          ${isHost&&player.id!==state.hostId?`<button class="kick-button" data-kick="${esc(player.id)}" title="Исключить игрока">×</button>`:''}
        </div>`).join("")}
        ${Array.from({length:Math.max(0,state.seats-state.players.length)},()=>`<div class="lobby-player empty"><div class="avatar">+</div><div><strong>Свободное место</strong><span>Ожидается игрок</span></div></div>`).join("")}
      </div>
      <div class="lobby-actions">
        ${isHost?'<button class="primary" id="startGame">Начать игру</button>':'<button class="primary" id="readyBtn">'+(me?.ready?"Отменить готовность":"Я готов")+'</button>'}
        <button class="secondary" id="copyInvite">Скопировать приглашение</button>
      </div>
    </div>
    <aside class="lobby-settings">
      <div class="eyebrow">НАСТРОЙКИ ПАРТИИ</div>
      <div class="setting"><span>Игроков в бункере</span><strong>${Math.floor(state.seats/2)} из ${state.seats}</strong></div>
      <div class="setting"><span>Пак катастроф</span><strong>${esc(state.pack.name)}</strong></div>
      <div class="setting"><span>Длительность партии</span><strong>${formatDuration(state.gameDurationSeconds||3600)}</strong></div>
      <div class="setting toggle-setting"><span>Режим с ведущим</span><button class="toggle on"><span></span></button></div>
      <div class="host-tip">Ведущий управляет раундами, таймером и голосованием.</div>
    </aside>
  </section>`;
  const copyInvite=document.querySelector("#copyInvite");
  const startGame=document.querySelector("#startGame");
  const readyBtn=document.querySelector("#readyBtn");
  if(copyInvite)copyInvite.onclick=async()=>{await navigator.clipboard?.writeText(location.href+"#"+state.code);showToast("Приглашение скопировано");};
  if(startGame)startGame.onclick=()=>socket.emit("host:start");
  if(readyBtn)readyBtn.onclick=()=>socket.emit("player:ready");
  document.querySelectorAll("[data-kick]").forEach(button=>{
    button.onclick=()=>socket.emit("host:kick",{playerId:button.dataset.kick});
  });
}

const fieldLabels={profession:"Профессия",age:"Возраст",sex:"Биология",health:"Здоровье",hobby:"Хобби",luggage:"Багаж",bio:"Фобия",trait:"Доп. сведение",body:"Телосложение",phobia:"Фобия/страх",inventory:"Крупный инвентарь",extra:"Дополнительное сведение"};
const fieldIcons={profession:"⚙",age:"№",sex:"◆",health:"+",hobby:"✦",luggage:"▣",bio:"!",trait:"?",body:"♙",phobia:"☠",inventory:"▣",extra:"i"};

function gameScreen() {
  const previousDrawerContent=document.querySelector(".host-drawer-content");
  if(previousDrawerContent)hostDrawerScrollTop=previousDrawerContent.scrollTop;
  const pageScrollY=window.scrollY;
  const hostFormValues={};
  document.querySelectorAll(".host-drawer input[id],.host-drawer select[id],.host-drawer textarea[id]").forEach(control=>{
    hostFormValues[control.id]=control.value;
  });
  const isHost=state.hostId===selfId;
  const me=isHost?null:(state.players.find(p=>p.id===selfId)||null);
  const character=me?.character;
  const packBg=validPackBackground(state.pack?.backgroundImage);
  const gameBgStyle=packBg?` style="background-image:linear-gradient(rgba(6,8,13,.58),rgba(6,8,13,.88)),url('${packBg}')"`:"";
  app.innerHTML=`<section class="full-game">
    <div class="game-world">
      <section class="cataclysm-panel${packBg?" has-pack-bg":""}"${gameBgStyle}>
        <div class="eyebrow">СЦЕНАРИЙ ПАРТИИ</div>
        <h1>Катаклизм</h1>
        <p>${esc(state.pack.apocalypse)}</p>
        <strong>Остаток населения — ${esc(state.pack.population||"600 409 196 человек")}</strong>
        <button class="secondary" data-screen="rules">Правила игры</button>
      </section>
      <section class="bunker-panel${packBg?" has-pack-bg":""}"${packBg?` style="background-image:linear-gradient(rgba(6,8,13,.74),rgba(8,10,15,.92)),url('${packBg}')"`:""}>
        <div class="eyebrow">УБЕЖИЩЕ</div>
        <h1>Бункер</h1>
        <div class="bunker-screen-grid">
          <div class="bunker-facts">
            ${(state.pack.rooms||["Был построен 37 лет назад","Имеется запечатанный хранилище","Кладовая с едой на 3 месяца","Книги по медицине и психологии","Пожарный щит"]).map((room,index)=>`<p><span>${index+1}</span>${esc(room)}</p>`).join("")}
            <h3>Количество мест: <b>${state.seats}</b></h3>
          </div>
          <div class="bunker-stats">
            <div><i>↗</i><span>Размер бункера<strong>${esc(state.pack.bunkerSize||"97 м²")}</strong></span></div>
            <div><i>▣</i><span>Время нахождения<strong>${esc(state.pack.stayTime||"2 года 3 месяца")}</strong></span></div>
            <div><i>◉</i><span>Еда и вода<strong>${esc(state.pack.foodWater||"на год и 6 месяцев")}</strong></span></div>
          </div>
        </div>
      </section>
    </div>
    <aside class="game-end-timer" aria-live="polite">
      <span>ДО КОНЦА ИГРЫ</span>
      <strong id="gameEndTimerValue">${formatDuration(state.gameSeconds)}</strong>
      <small id="gameEndTimerStatus">${gameEndStatusText()}</small>
    </aside>
    ${isHost?`<aside class="game-public-timer" aria-live="polite">
      <span>ТАЙМЕР ВЕДУЩЕГО</span>
      <strong id="publicActionTimerValue">${formatTime(state.timerSeconds)}</strong>
      <small id="publicActionTimerStatus">${state.timerRunning?"Идёт":state.timerSeconds?"На паузе":"Остановлен"}</small>
    </aside>`:""}
    ${votePanel(me,isHost)}
    <section class="survivors-section">
      <h2>Желающие попасть в бункер: <b>${state.players.length}/${state.seats}</b></h2>
      ${characterTable(state.players,isHost)}
    </section>
    ${me?`<section class="player-card-section"><div class="own-cards-layout">${myCards(me)}${abilityCard(me)}</div></section>`:""}
    <section class="ability-section">
      <h2>Таблица спец. возможностей</h2>
      ${abilityTable(state.players)}
    </section>
    <section class="notes-logs-grid">
      ${me?notesPanel(me):""}
      <div class="game-log-panel"><h2>Логи (${state.log?.length||0})</h2><div>${(state.log||[]).slice(-12).map(item=>`<p>${esc(item.text)}</p>`).join("")}</div></div>
      ${chatPanel(me)}
    </section>
    ${isHost?`<button class="drawer-open" id="openHostDrawer">Панель ведущего</button>${hostControls()}`:""}
  </section>`;
  Object.entries(hostFormValues).forEach(([id,value])=>{
    const control=document.getElementById(id);
    if(control)control.value=value;
  });
  bindGameEvents();
  window.scrollTo(0,pageScrollY);
}

function abilityTable(players) {
  const loggedAbilityDescriptions = {
    "Радио молчания": "Игрок пропускает ответ соперника на два хода.",
    "Обмен характеристиками": "Игрок меняется одной характеристикой с другим участником.",
    "Защита от изгнания": "Игрок не может быть изгнан в ближайшем голосовании.",
    "Запрос информации": "Игрок раскрывает одну случайную характеристику соперника.",
    "Двойной голос": "Голос игрока засчитывается дважды."
  };
  return `<div class="ability-table"><table><thead><tr><th>№ Имя</th><th>Спецвозможность</th><th>Описание</th><th>Статус</th></tr></thead><tbody>${players.map((player,index)=>{
    let ability=player.ability?.used?player.ability:null;
    if(!ability) {
      const logPrefix=`${player.name} использовал спецвозможность «`;
      const logEntry=(state.log||[]).slice().reverse().find(item=>item.text.startsWith(logPrefix));
      if(logEntry) {
        const title=logEntry.text.slice(logPrefix.length).split("»",1)[0];
        ability={
          title,
          description:loggedAbilityDescriptions[title]||"Использована; описание недоступно в журнале.",
          used:true
        };
      }
    }
    const hasAbility=Boolean(player.hasAbility||player.ability||ability);
    const title=ability?ability.title:hasAbility?"Скрыта до использования":"Нет карточки";
    const description=ability?ability.description:hasAbility?"Карточка появится после использования":"Ведущий ещё не выдал возможность";
    const status=ability?"Использована":hasAbility?"Не раскрыта":"—";
    const marks=[player.protected?"Защищён от изгнания":null,player.doubleVote?"Голос ×2":null,player.silenced>0?`Молчит ещё ходов: ${player.silenced}`:null].filter(Boolean);
    return `<tr><td>${index+1}<span class="table-player"><span class="avatar">${esc(player.name.charAt(0).toUpperCase())}</span><strong>${esc(player.name)}</strong></span></td><td>${esc(title)}</td><td>${esc(description)}</td><td><span class="ability-status ${ability?.used?"used":""}">${esc(status)}</span>${marks.map(mark=>`<small class="ability-mark">${esc(mark)}</small>`).join("")}</td></tr>`;
  }).join("")}</tbody></table></div>`;
}

function characterTable(players,isHost) {
  const columns = [
    ["sex","Пол"],["age","Возраст"],["body","Телосложение"],["trait","Человеческая черта"],
    ["profession","Профессия"],["health","Здоровье"],["hobby","Хобби/Увлечение"],
    ["phobia","Фобия/Страх"],["inventory","Крупный инвентарь"],
    ["luggage","Рюкзак"],["extra","Дополнительное сведение"]
  ];
  return `<div class="character-table"><table>
    <thead><tr><th>№ Имя</th>${columns.map(([,label])=>`<th>${esc(label)}</th>`).join("")}</tr></thead>
    <tbody>${players.map((player,index)=>{
      const character=player.character||{};
      const revealed=player.revealed||[];
      const values={
        sex:character.sex||"Не указано",
        age:character.age?`${character.age} лет`:"Не указано",
        body:character.body||"Не указано",
        trait:character.trait||"Не указано",
        profession:character.profession||"Не указано",
        health:character.health||"Не указано",
        hobby:character.hobby||"Не указано",
        phobia:character.phobia||"Не указано",
        inventory:character.inventory||"Не указано",
        luggage:character.luggage||"Не указано",
        extra:character.extra||character.bio||"Не указано"
      };
      return `<tr class="${player.eliminated?"eliminated":""}">
        <td class="player-name-cell"><div class="table-player"><span class="player-number">${index+1}</span><span class="avatar survivor-avatar" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3"></circle><path d="M5 20c0-3.5 3.1-6 7-6s7 2.5 7 6"></path></svg></span><strong>${esc(player.name)}</strong></div></td>
        ${columns.map(([field,label])=>{
          const open=revealed.includes(field);
          const value=open?esc(values[field]):"";
          const accessibleLabel=esc(`${label}: ${open?values[field]:"скрыто"}`);
          return `<td class="host-character-cell" data-player="${esc(player.id)}" data-field="${field}">
            <button class="table-character ${open?"table-open":"table-hidden"}" data-host-reveal="${field}" data-player="${esc(player.id)}" aria-label="${accessibleLabel}" title="${accessibleLabel}" ${isHost?"":"disabled"}>${value}</button>
          </td>`;
        }).join("")}
      </tr>`;
    }).join("")}</tbody>
  </table></div>`;
}

function notesPanel(me) {
  const key=`bunker-notes-${state.code}-${me.id}`;
  const saved=localStorage.getItem(key)||"";
  return `<div class="player-notes"><div><div class="eyebrow">ЗАМЕТКИ</div><span>только для вас</span></div><textarea id="playerNotes" maxlength="1000" placeholder="Запишите наблюдения о других игроках…">${esc(saved)}</textarea></div>`;
}

function abilityCard(me) {
  const ability=privateAbility;
  if(!ability) return `<div class="ability-secret-card ability-card-empty"><span class="ability-card-back">SPECIAL</span><strong>Спецвозможность</strong><small>Карта ещё не выдана</small></div>`;
  const targeted=TARGETED_ABILITIES.includes(ability.id);
  const opponents=state.players.filter(player=>!player.eliminated&&player.id!==me.id);
  const targetSelect=targeted?`<label class="ability-pick">Цель<select id="abilityTarget"><option value="">— выберите игрока —</option>${opponents.map(player=>`<option value="${esc(player.id)}">${esc(player.name)}</option>`).join("")}</select></label>`:"";
  const fieldSelect=ability.id==="swap"?`<label class="ability-pick">Характеристика для обмена<select id="abilityField">${SWAP_FIELDS.map(([value,label])=>`<option value="${value}">${esc(label)}</option>`).join("")}</select></label>`:"";
  return `<div class="player-special-card">
    <button class="ability-secret-card" id="openAbilityCard" ${ability.used?"disabled":""}>
      <span class="ability-card-back">SPECIAL</span>
      <strong>${ability.used?"Возможность использована":"Спецвозможность"}</strong>
      <small>${ability.used?"Карта использована":"Нажмите, чтобы открыть"}</small>
    </button>
    <div class="ability-modal" id="abilityModal" aria-hidden="true">
      <div class="ability-modal-card">
        <button class="ability-modal-close" id="closeAbilityModal">×</button>
        <div class="ability-mark">SPECIAL</div>
        <span>СПЕЦВОЗМОЖНОСТЬ</span>
        <h3>${esc(ability.title)}</h3>
        <p>${esc(ability.description)}</p>
        ${ability.used?"":targetSelect+fieldSelect}
        ${ability.used||!targeted?"":`<small class="ability-warning">Карта одноразовая: после применения её нельзя отменить.</small>`}
        <button class="ability-use-button" id="useAbility" ${ability.used?"disabled":""}>${ability.used?"Использовано":"Использовать"}</button>
      </div>
    </div>
  </div>`;
}

function myCards(me) {
  if(!me?.character) return "";
  const c=me.character;
  const fields=[
    ["sex","Пол",c.sex||"Не указано"],["age","Возраст",c.age?`${c.age} лет`:"Не указано"],
    ["body","Телосложение",c.body||"Не указано"],
    ["profession","Профессия",c.profession||"Не указано"],["health","Здоровье",c.health||"Не указано"],
    ["trait","Человеческая черта",c.trait||"Не указано"],
    ["hobby","Хобби/увлечение",c.hobby||"Не указано"],
    ["phobia","Фобия/страх",c.phobia||c.bio||"Не указана"],
    ["luggage","Рюкзак",c.luggage||"Не указано"],["inventory","Крупный инвентарь",c.inventory||"Не указано"],
    ["extra","Дополнительное сведение",c.extra||"Не указано"]
  ];
  const revealed=Array.isArray(me.revealed)?me.revealed:[];
  const hint=me.eliminated?"Вы выбыли из игры":"Нажмите 🔒, чтобы открыть карту всем";
  return `<div class="my-cards player-info-card">
    <div class="my-heading"><div><div class="eyebrow">ВАША ИНФОРМАЦИЯ</div><h3>${esc(me.name)}</h3></div><span>${esc(hint)}</span></div>
    <div class="player-info-grid">
      ${fields.map(([field,label,value])=>{
        const isRevealed=revealed.includes(field);
        const canReveal=!me.eliminated&&!isRevealed;
        const title=isRevealed?"Карта открыта всем игрокам":me.eliminated?"Вы выбыли из игры":"Открыть карту всем игрокам";
        const buttonClass=isRevealed?"own-card-open":"own-card-reveal";
        return `<div class="player-info-row ${isRevealed?"open":"closed"}${me.eliminated?" own-eliminated":""}">
          <span>${esc(label)}</span>
          <strong>${esc(value)}</strong>
          <button type="button" class="${buttonClass}" data-own-reveal="${field}" title="${title}" aria-label="${title}" ${canReveal?"":"disabled"}>${isRevealed?"✓":"🔒"}</button>
        </div>`;
      }).join("")}
    </div>
  </div>`;
}

function hostControls() {
  const abilityAccordionOpen=isHostAccordionOpen("ability",true);
  const characterAccordionOpen=isHostAccordionOpen("characteristic",true);
  const customAbilities=Array.isArray(state.pack.abilities)?state.pack.abilities.filter(ability=>ability?.title&&ability?.description):[];
  const abilityPresets=customAbilities.length?customAbilities:[
    {id:"silence",title:"Радио молчания"},
    {id:"swap",title:"Обмен характеристиками"},
    {id:"protect",title:"Защита от изгнания"},
    {id:"inspect",title:"Запрос информации"},
    {id:"double",title:"Двойной голос"}
  ];
  return `<div class="host-drawer ${hostDrawerOpen?"":"closed"}">
    <div class="host-drawer-head">
      <div><div class="eyebrow">ПАНЕЛЬ ВЕДУЩЕГО</div><h3>Управление игрой</h3></div>
      <button class="drawer-close" id="closeHostDrawer">×</button>
    </div>
    <div class="host-drawer-content">
      <p class="host-helper">Ведущий управляет таймером, раскрытием характеристик и ходом голосования.</p>
      <div class="host-timer-display">
        <div><span>Таймер действия</span><strong id="hostTimerValue">${formatTime(state.timerSeconds)}</strong><small id="hostTimerStatus">${state.timerRunning?"Идёт":state.timerSeconds?"На паузе":"Остановлен"}</small></div>
        <div><span>До конца игры</span><strong id="hostGameTimerValue">${formatDuration(state.gameSeconds)}</strong></div>
      </div>
      <div class="host-timers">
        <button data-timer="15" class="${state.timerSeconds===15?"active":""}">15</button>
        <button data-timer="30" class="${state.timerSeconds===30?"active":""}">30</button>
        <button data-timer="60" class="${state.timerSeconds===60?"active":""}">60</button>
        <button class="stop" data-timer-stop title="Пауза">Ⅱ</button>
        <button class="stop" data-timer-reset title="Сброс таймера">■</button>
      </div>
      <div class="host-dice">
        <span>Бросок кубика</span>
        <div class="host-dice-buttons">
          <button type="button" data-roll="6">d6</button>
          <button type="button" data-roll="20">d20</button>
        </div>
        <output id="hostDiceResult" class="host-dice-result" aria-live="polite">${state.lastRoll?`d${Number(state.lastRoll.sides)}: <b>${Number(state.lastRoll.value)}</b>`:"Результат появится здесь"}</output>
      </div>
      <button class="host-main" id="openVote">${state.vote?.active?"Подвести итоги голосования":"Начать голосование"}</button>
      <div class="host-seats">
        <span>Мест в бункере</span>
        <div><button data-seats="-1">−</button><strong>${state.seats}</strong><button data-seats="1">+</button></div>
      </div>
      <div class="host-accordion ${abilityAccordionOpen?"open":""}" data-host-accordion="ability">
        <button class="accordion-title"><span>Спецвозможность игрока</span><b>${abilityAccordionOpen?"⌃":"⌄"}</b></button>
        <div class="accordion-body">
          <label>Игрок
            <select id="abilityPlayer">${state.players.filter(player=>!player.eliminated).map((player,index)=>`<option value="${esc(player.id)}">${index+1} | ${esc(player.name)}</option>`).join("")}</select>
          </label>
          <label>Карта
            <select id="abilityPreset">
              <option value="random">Случайная карта</option>
              ${abilityPresets.map((ability,index)=>`<option value="${esc(ability.id||`pack-${index}`)}">${esc(ability.title)}</option>`).join("")}
              <option value="custom">Своя карта</option>
            </select>
          </label>
          <input id="abilityTitle" maxlength="60" placeholder="Название своей карты">
          <textarea id="abilityDescription" maxlength="180" placeholder="Описание спецвозможности"></textarea>
          <button class="host-action" id="applyAbility">Выдать карточку</button>
        </div>
      </div>
      <div class="host-accordion ${characterAccordionOpen?"open":""}" data-host-accordion="characteristic">
        <button class="accordion-title"><span>Изменить характеристику</span><b>${characterAccordionOpen?"⌃":"⌄"}</b></button>
        <div class="accordion-body">
          <label>Игрок
            <select id="hostPlayer">${state.players.filter(player=>!player.eliminated).map((player,index)=>`<option value="${esc(player.id)}">${index+1} | ${esc(player.name)}</option>`).join("")}</select>
          </label>
          <label>Характеристика
            <select id="hostField">
              <option value="sex">Пол</option>
              <option value="age">Возраст</option>
              <option value="profession">Профессия</option>
              <option value="health">Здоровье</option>
              <option value="hobby">Хобби</option>
              <option value="luggage">Багаж</option>
              <option value="bio">Фобия</option>
              <option value="trait">Доп. сведение</option>
              <option value="body">Телосложение</option>
              <option value="phobia">Фобия/страх</option>
              <option value="inventory">Крупный инвентарь</option>
              <option value="extra">Доп. сведения</option>
            </select>
          </label>
          <div class="host-choice">
            <button id="randomCharacteristic">Случайная</button>
            <button id="customCharacteristic">Свой текст</button>
          </div>
          <input id="customCharacterValue" maxlength="80" placeholder="Введите характеристику">
          <button class="host-action" id="applyCharacteristic">Изменить характеристику</button>
          <div class="host-choice reveal-choice">
            <button id="randomReveal">Открыть случайную</button>
            <button id="randomHide">Скрыть случайную</button>
          </div>
        </div>
      </div>
      ${hostAccordion("Изменить стаж профессии",`
        <label>Игрок<select id="professionPlayer">${hostPlayerOptions(true)}</select></label>
        <label>Стаж<select id="professionLevel"><option>Новичок</option><option>Небольшой</option><option>Средний</option><option>Высокий</option></select></label>
        <button class="host-action" id="applyProfessionLevel">Применить стаж</button>
      `)}
      ${hostAccordion("Изменить степень болезни",`
        <label>Игрок<select id="illnessPlayer">${hostPlayerOptions(true)}</select></label>
        <label>Состояние<select id="illnessLevel"><option>Здоров</option><option>Лёгкая степень</option><option>Средняя степень</option><option>Тяжёлая степень</option></select></label>
        <button class="host-action" id="applyIllnessLevel">Применить состояние</button>
      `)}
      ${hostAccordion("Изменить пол на противоположный",`
        <label>Игрок<select id="oppositeSexPlayer">${hostPlayerOptions(true)}</select></label>
        <button class="host-action" id="applyOppositeSex">Изменить пол</button>
      `)}
      ${hostAccordion("Обменять характеристики",`
        <label>Первый игрок<select id="swapPlayerOne">${hostPlayerOptions()}</select></label>
        <label>Характеристика<select id="swapField">${hostFieldOptions()}</select></label>
        <label>Второй игрок<select id="swapPlayerTwo">${hostPlayerOptions()}</select></label>
        <button class="host-action" id="applySwap">Обменять</button>
      `)}
      ${hostAccordion("Укрыть/сделать характеристику",`
        <label>Игрок<select id="visibilityPlayer">${hostPlayerOptions()}</select></label>
        <label>Характеристика<select id="visibilityField">${hostFieldOptions()}</select></label>
        <label>Действие<select id="visibilityAction"><option value="show">Открыть</option><option value="hide">Скрыть</option></select></label>
        <button class="host-action" id="applyVisibility">Применить</button>
      `)}
      ${hostAccordion("Вылечить/сделать",`
        <label>Игрок<select id="healthPlayer">${hostPlayerOptions()}</select></label>
        <label>Здоровье<input id="healthValue" maxlength="80" placeholder="Например: полностью здоров"></label>
        <button class="host-action" id="applyHealth">Изменить здоровье</button>
      `)}
      ${hostAccordion("Добавить доп. характеристику",`
        <label>Игрок<select id="extraPlayer">${hostPlayerOptions()}</select></label>
        <label>Характеристика<input id="extraValue" maxlength="80" placeholder="Введите значение"></label>
        <button class="host-action" id="applyExtra">Добавить</button>
      `)}
      ${hostAccordion("Удалить/перенести инвентарь/рюкзак",`
        <label>Откуда<select id="inventoryPlayer">${hostPlayerOptions()}</select></label>
        <label>Предмет<select id="inventoryField"><option value="luggage">Круглый инвентарь</option><option value="inventory">Крупный инвентарь / рюкзак</option></select></label>
        <label>Действие<select id="inventoryAction"><option value="remove">Удалить</option><option value="transfer">Перенести другому игроку</option></select></label>
        <label>Кому<select id="inventoryTarget">${hostPlayerOptions()}</select></label>
        <button class="host-action" id="applyInventory">Применить</button>
      `)}
      ${hostAccordion("Изменить по/против/аннулировать",`
        <label>Игрок<select id="abilityManagePlayer">${hostPlayerOptions()}</select></label>
        <label>Действие<select id="abilityManageAction"><option value="random">Выдать случайную спецвозможность</option><option value="clear">Аннулировать спецвозможность</option></select></label>
        <button class="host-action" id="applyAbilityManage">Применить</button>
      `)}
      ${hostAccordion("Изменить бункер",`
        <label>Параметр<select id="bunkerField"><option value="bunkerSize">Размер</option><option value="stayTime">Время пребывания</option><option value="foodWater">Еда и вода</option><option value="room">Описание помещения</option></select></label>
        <label class="bunker-room-index">Помещение<select id="bunkerRoomIndex">${(state.pack.rooms||[]).map((_,index)=>`<option value="${index}">${index+1}</option>`).join("")}</select></label>
        <label>Новое значение<input id="bunkerValue" maxlength="120" placeholder="Введите значение"></label>
        <button class="host-action" id="applyBunker">Изменить бункер</button>
      `)}
      ${hostAccordion("Исключить игрока",`
        <label>Игрок<select id="eliminatePlayer">${state.players.filter(player=>!player.eliminated).map(player=>`<option value="${esc(player.id)}">${esc(player.name)}</option>`).join("")}</select></label>
        <button class="host-action" id="applyEliminate">Исключить из игры</button>
      `)}
      <button class="host-reset" id="resetGame">Завершить игру</button>
    </div>
  </div>`;
}

function hostAccordion(title, content) {
  const isOpen=isHostAccordionOpen(title,false);
  return `<div class="host-accordion ${isOpen?"open":""}" data-host-accordion="${esc(title)}">
    <button class="accordion-title"><span>${esc(title)}</span><b>${isOpen?"⌃":"⌄"}</b></button>
    <div class="accordion-body">${content}</div>
  </div>`;
}

function hostPlayerOptions(includeAll=false) {
  const all=includeAll?'<option value="all">Все игроки</option>':"";
  return all+state.players.filter(player=>!player.eliminated).map((player,index)=>`<option value="${esc(player.id)}">${index+1} | ${esc(player.name)}</option>`).join("");
}

function hostFieldOptions() {
  return [["sex","Пол"],["age","Возраст"],["body","Телосложение"],["profession","Профессия"],["health","Здоровье"],["hobby","Хобби"],["trait","Доп. характеристика"],["bio","Биография/фобия"],["phobia","Страх"],["luggage","Круглый инвентарь"],["inventory","Крупный инвентарь"],["extra","Доп. сведения"]]
    .map(([value,label])=>`<option value="${value}">${label}</option>`).join("");
}

function updateHostCharacters(playerId, field, valueForPlayer) {
  const targets=state.players.filter(player=>!player.eliminated&&(playerId==="all"||player.id===playerId));
  if(!targets.length){showToast("Не найден игрок для изменения");return;}
  const changes=targets.map(player=>({player,value:valueForPlayer(player)}));
  changes.forEach(({player,value})=>socket.emit("host:character",{playerId:player.id,field,value,random:false}));
}

function isHostAccordionOpen(key, defaultOpen) {
  const saved=localStorage.getItem(`bunker-host-accordion-${key}`);
  return saved===null?defaultOpen:saved==="open";
}

function chatPanel(me) {
  const chat=state.chat||[];
  const silent=me&&me.silenced>0;
  const placeholder=me?(silent?`Вы молчите — «Радио молчания»: осталось ходов: ${me.silenced}`:"Сообщение…"):"Чат доступен игрокам";
  const disabled=!me||silent;
  return `<div class="chat-panel"><div class="chat-head"><div class="eyebrow">ЧАТ СТОЛА</div><span>${chat.length} сообщ.</span></div><div class="chat-log" id="chatLog">${chat.length?chat.slice(-50).map(item=>`<div><strong>${esc(item.name)}</strong><span>${esc(item.text)}</span></div>`).join(""):'<p class="vote-hint">Сообщений пока нет</p>'}</div><div class="chat-form"><input id="chatInput" maxlength="500" placeholder="${esc(placeholder)}" ${disabled?"disabled":""}><button id="chatSend" ${disabled?"disabled":""}>➤</button></div></div>`;
}

function votePanel(me,isHost) {
  if(!state.vote?.active) return "";
  const alive=state.players.filter(player=>!player.eliminated);
  const counts=state.vote.counts||[];
  const countFor=id=>counts.find(item=>item.id===id)?.votes||0;
  const ballot=state.vote.myVote;
  const votedName=state.players.find(player=>player.id===ballot)?.name;
  return `<section class="vote-panel">
    <div class="vote-head"><div><div class="eyebrow">ГОЛОСОВАНИЕ</div><h2>${isHost?"Текущие голоса":"Кого отправить наружу?"}</h2></div>
      ${me&&ballot?`<button class="secondary" data-vote-cancel>Отменить мой голос</button>`:""}</div>
    <p class="vote-hint">${isHost?"Голоса игроков поступают в реальном времени. Итоги подводите вы.":(ballot?`Ваш голос против: ${esc(votedName||"")}. Нажмите на него ещё раз, чтобы отменить.`:"Выберите одного живого игрока. Голос можно менять до подведения итогов.")}</p>
    <div class="vote-list">
      ${alive.map(player=>{
         const isMe=me&&player.id===me.id;
         const votes=countFor(player.id);
         const tags=[player.protected?"защищён":null,player.doubleVote?"двойной голос":null,player.silenced>0?`молчит: ${player.silenced}`:null].filter(Boolean);
         const chosen=me&&ballot===player.id;
         const clickable=Boolean(me)&&!isMe;
         return `<button class="${chosen?"active":""}" ${clickable?`data-vote="${esc(player.id)}"`:"disabled"} title="${clickable?(chosen?"Нажмите, чтобы отменить голос":"Голосовать против этого игрока"):""}">
            <span class="vote-name"><strong>${esc(player.name)}</strong>${isMe?'<em>вы</em>':""}${tags.length?`<small>${esc(tags.join(" · "))}</small>`:""}</span>
            <span class="vote-count">${votes}</span>
         </button>`;
      }).join("")}
    </div>
    <p class="vote-hint">Голосов подано: ${state.vote.ballotsClosed||0} из ${alive.length}</p>
  </section>`;
}

function bindGameEvents() {
  const openButton=document.querySelector("#openHostDrawer");
  const drawer=document.querySelector(".host-drawer");
  if(openButton&&drawer){
    drawer.classList.toggle("closed",!hostDrawerOpen);
    openButton.style.display=hostDrawerOpen?"none":"block";
  }
  const chatLog=document.querySelector("#chatLog");
  if(chatLog)chatLog.scrollTop=chatLog.scrollHeight;
  document.querySelector("#openAbilityCard")?.addEventListener("click",()=>{
    document.querySelector("#abilityModal")?.classList.add("open");
  });
  document.querySelector("#closeAbilityModal")?.addEventListener("click",()=>{
    document.querySelector("#abilityModal")?.classList.remove("open");
  });
  document.querySelector("#useAbility")?.addEventListener("click",()=>{
    const ability=privateAbility;
    if(!ability||ability.used)return;
    const payload={};
    if(TARGETED_ABILITIES.includes(ability.id)){
      const targetId=document.querySelector("#abilityTarget")?.value;
      if(!targetId){showToast("Сначала выберите игрока");return;}
      payload.targetId=targetId;
      if(ability.id==="swap")payload.field=document.querySelector("#abilityField")?.value;
    }
    socket.emit("player:ability:use",payload);
  });
  document.querySelectorAll("[data-host-reveal]").forEach(button=>{
    button.addEventListener("click",()=>{
      const player=state.players.find(item=>item.id===button.dataset.player);
      const hidden=player?.revealed?.includes(button.dataset.hostReveal);
      socket.emit("host:reveal",{playerId:button.dataset.player,field:button.dataset.hostReveal,hidden});
    });
  });
  document.querySelector("#playerNotes")?.addEventListener("input", event=>{
    const me=state.players.find(p=>p.id===selfId);
    if(me)localStorage.setItem(`bunker-notes-${state.code}-${me.id}`,event.target.value);
  });
  document.querySelector("#applyAbility")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#abilityPlayer")?.value;
    const preset=document.querySelector("#abilityPreset")?.value||"random";
    const title=document.querySelector("#abilityTitle")?.value;
    const description=document.querySelector("#abilityDescription")?.value;
    if(preset==="custom"&&!String(title||"").trim()){showToast("Введите название своей карты");return;}
    socket.emit("host:ability",{playerId,abilityId:preset,title,description,random:preset==="random"});
  });
  document.querySelectorAll(".host-drawer-content .accordion-title").forEach(button=>{
    button.onclick=()=>{
      const accordion=button.closest(".host-accordion");
      const isOpen=accordion?.classList.toggle("open")||false;
      const key=accordion?.dataset.hostAccordion;
      if(key)localStorage.setItem(`bunker-host-accordion-${key}`,isOpen?"open":"closed");
      const marker=button.querySelector("b");
      if(marker)marker.textContent=isOpen?"⌃":"⌄";
    };
  });
  const drawerContent=document.querySelector(".host-drawer-content");
  if(drawerContent){
    const scrollKey=`bunker-host-drawer-scroll-${state.code}`;
    if(!document.querySelector(".host-drawer-content[data-scroll-restored]")){
      hostDrawerScrollTop=Number(sessionStorage.getItem(scrollKey)||hostDrawerScrollTop)||0;
      drawerContent.scrollTop=hostDrawerScrollTop;
      drawerContent.dataset.scrollRestored="true";
    }
    drawerContent.addEventListener("scroll",()=>{
      hostDrawerScrollTop=drawerContent.scrollTop;
      sessionStorage.setItem(scrollKey,String(hostDrawerScrollTop));
    },{passive:true});
  }
  document.querySelector("#openHostDrawer")?.addEventListener("click",()=>{
    const drawer=document.querySelector(".host-drawer");
    const openButton=document.querySelector("#openHostDrawer");
    hostDrawerOpen=true;
    drawer?.classList.remove("closed");
    localStorage.setItem("bunker-host-drawer","open");
    if(openButton)openButton.style.display="none";
  });
  document.querySelector("#closeHostDrawer")?.addEventListener("click",()=>{
    const drawer=document.querySelector(".host-drawer");
    const openButton=document.querySelector("#openHostDrawer");
    hostDrawerOpen=false;
    drawer?.classList.add("closed");
    localStorage.setItem("bunker-host-drawer","closed");
    if(openButton)openButton.style.display="block";
  });
  document.querySelectorAll("[data-seats]").forEach(button=>button.onclick=()=>{
    socket.emit("host:seats",{delta:Number(button.dataset.seats)});
  });
  document.querySelector("#randomCharacteristic")?.addEventListener("click",()=>{
    characteristicMode="random";
    document.querySelector("#randomCharacteristic")?.classList.add("active");
    document.querySelector("#customCharacteristic")?.classList.remove("active");
  });
  document.querySelector("#customCharacteristic")?.addEventListener("click",()=>{
    characteristicMode="custom";
    document.querySelector("#customCharacteristic")?.classList.add("active");
    document.querySelector("#randomCharacteristic")?.classList.remove("active");
  });
  document.querySelector("#applyCharacteristic")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#hostPlayer")?.value;
    const field=document.querySelector("#hostField")?.value;
    const value=document.querySelector("#customCharacterValue")?.value.trim();
    if(characteristicMode==="custom"&&!value){showToast("Введите значение характеристики");return;}
    socket.emit("host:character",{playerId,field,value,random:characteristicMode==="random"});
  });
  document.querySelector("#applyProfessionLevel")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#professionPlayer")?.value;
    const level=document.querySelector("#professionLevel")?.value;
    updateHostCharacters(playerId,"profession",player=>{
      const current=String(player.character?.profession||"Профессия");
      const profession=current.replace(/\s*\(стаж:.*\)$/,"");
      return `${profession} (стаж: ${level})`;
    });
  });
  document.querySelector("#applyIllnessLevel")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#illnessPlayer")?.value;
    const value=document.querySelector("#illnessLevel")?.value;
    updateHostCharacters(playerId,"health",()=>value);
  });
  document.querySelector("#applyOppositeSex")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#oppositeSexPlayer")?.value;
    updateHostCharacters(playerId,"sex",player=>player.character?.sex==="Женщина"?"Мужчина":"Женщина");
  });
  document.querySelector("#applySwap")?.addEventListener("click",()=>{
    const firstId=document.querySelector("#swapPlayerOne")?.value;
    const secondId=document.querySelector("#swapPlayerTwo")?.value;
    const field=document.querySelector("#swapField")?.value;
    if(!firstId||!secondId||firstId===secondId){showToast("Выберите двух разных игроков");return;}
    socket.emit("host:swap-character",{firstId,secondId,field});
  });
  document.querySelector("#applyVisibility")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#visibilityPlayer")?.value;
    const field=document.querySelector("#visibilityField")?.value;
    const hidden=document.querySelector("#visibilityAction")?.value==="hide";
    socket.emit("host:reveal",{playerId,field,hidden});
  });
  document.querySelector("#applyHealth")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#healthPlayer")?.value;
    const value=document.querySelector("#healthValue")?.value.trim();
    if(!value){showToast("Введите значение здоровья");return;}
    updateHostCharacters(playerId,"health",()=>value);
  });
  document.querySelector("#applyExtra")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#extraPlayer")?.value;
    const value=document.querySelector("#extraValue")?.value.trim();
    if(!value){showToast("Введите дополнительную характеристику");return;}
    updateHostCharacters(playerId,"extra",()=>value);
  });
  document.querySelector("#inventoryAction")?.addEventListener("change",()=>{
    const transfer=document.querySelector("#inventoryAction")?.value==="transfer";
    const target=document.querySelector("#inventoryTarget");
    if(target)target.disabled=!transfer;
  });
  document.querySelector("#inventoryAction")?.dispatchEvent(new Event("change"));
  document.querySelector("#applyInventory")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#inventoryPlayer")?.value;
    const targetId=document.querySelector("#inventoryTarget")?.value;
    const field=document.querySelector("#inventoryField")?.value;
    const action=document.querySelector("#inventoryAction")?.value;
    if(action==="transfer"&&playerId===targetId){showToast("Выберите другого игрока для переноса");return;}
    socket.emit("host:inventory",{playerId,targetId,field,action});
  });
  document.querySelector("#applyAbilityManage")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#abilityManagePlayer")?.value;
    const action=document.querySelector("#abilityManageAction")?.value;
    if(action==="clear")socket.emit("host:ability:clear",{playerId});
    else socket.emit("host:ability",{playerId,random:true});
  });
  document.querySelector("#bunkerField")?.addEventListener("change",event=>{
    const roomIndex=document.querySelector(".bunker-room-index");
    if(roomIndex)roomIndex.hidden=event.target.value!=="room";
  });
  document.querySelector("#bunkerField")?.dispatchEvent(new Event("change"));
  document.querySelector("#applyBunker")?.addEventListener("click",()=>{
    const field=document.querySelector("#bunkerField")?.value;
    const value=document.querySelector("#bunkerValue")?.value.trim();
    const roomIndex=Number(document.querySelector("#bunkerRoomIndex")?.value);
    if(!value){showToast("Введите новое значение");return;}
    socket.emit("host:bunker",{field,value,roomIndex});
  });
  document.querySelector("#randomReveal")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#hostPlayer")?.value;
    socket.emit("host:reveal",{playerId,field:"random",hidden:false});
  });
  document.querySelector("#randomHide")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#hostPlayer")?.value;
    socket.emit("host:reveal",{playerId,field:"random",hidden:true});
  });
  document.querySelector("#applyEliminate")?.addEventListener("click",()=>{
    const playerId=document.querySelector("#eliminatePlayer")?.value;
    if(!playerId)return;
    const player=state.players.find(item=>item.id===playerId);
    if(!player||!window.confirm(`Исключить игрока ${player.name} из игры?`))return;
    socket.emit("host:eliminate",{playerId});
  });
  document.querySelector("[data-timer-reset]")?.addEventListener("click",()=>socket.emit("host:timer",{seconds:0}));
  document.querySelectorAll("[data-vote]").forEach(button=>button.onclick=()=>{
    const targetId=button.dataset.vote;
    if(state.vote?.myVote===targetId)socket.emit("player:vote",{targetId:null});
    else socket.emit("player:vote",{targetId});
  });
  document.querySelector("[data-vote-cancel]")?.addEventListener("click",()=>socket.emit("player:vote",{targetId:null}));
  document.querySelectorAll("[data-own-reveal]").forEach(button=>button.onclick=()=>{
    if(button.disabled)return;
    socket.emit("player:reveal",{field:button.dataset.ownReveal});
  });
  document.querySelectorAll("[data-roll]").forEach(button=>button.onclick=()=>socket.emit("host:roll",{sides:Number(button.dataset.roll)}));
  document.querySelectorAll("[data-timer]").forEach(button=>button.onclick=()=>socket.emit("host:timer",{seconds:Number(button.dataset.timer)}));
  document.querySelector("[data-timer-stop]")?.addEventListener("click",()=>socket.emit("host:timer:stop"));
  document.querySelector("#openVote")?.addEventListener("click",()=>{
    if(state.vote?.active)socket.emit("host:vote:close");
    else socket.emit("host:vote:open");
  });
  document.querySelector("#closeVote")?.addEventListener("click",()=>socket.emit("host:vote:close"));
  document.querySelector("#resetGame")?.addEventListener("click",()=>{
    if(!window.confirm("Завершить игру и вернуться в лобби? Все карты и прогресс будут сброшены."))return;
    socket.emit("host:reset");
  });
  document.querySelector("#chatSend")?.addEventListener("click",sendChat);
  document.querySelector("#chatInput")?.addEventListener("keydown",event=>{
    if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();sendChat();}
  });
  function sendChat(){
    const input=document.querySelector("#chatInput");
    const text=input?.value.trim();
    if(!text||input.disabled)return;
    socket.emit("chat:send",{text});
    input.value="";
  }
}

/* ============================================================
   Паки карт: библиотека сценариев и пошаговый редактор
   ============================================================ */

const CARD_FIELDS = [
  ["sex", "Пол"],
  ["age", "Возраст"],
  ["body", "Телосложение"],
  ["profession", "Профессия"],
  ["health", "Здоровье"],
  ["hobby", "Хобби"],
  ["trait", "Человеческая черта"],
  ["phobia", "Фобия / страх"],
  ["luggage", "Рюкзак"],
  ["inventory", "Крупный инвентарь"],
  ["extra", "Дополнительное сведение"]
];

const ABILITY_EFFECTS = [
  { value: "inspect", label: "Раскрыть случайную характеристику соперника", title: "Запрос информации", description: "Игрок раскрывает одну случайную характеристику соперника." },
  { value: "silence", label: "Заглушить соперника (на 2 хода)", title: "Радио молчания", description: "Игрок пропускает ответ соперника на два хода." },
  { value: "swap", label: "Обменяться характеристикой с соперником", title: "Обмен характеристиками", description: "Игрок меняется одной характеристикой с другим участником." },
  { value: "protect", label: "Защита от изгнания на голосовании", title: "Защита от изгнания", description: "Игрок не может быть изгнан в ближайшем голосовании." },
  { value: "double", label: "Голос засчитывается дважды", title: "Двойной голос", description: "Голос игрока засчитывается дважды." },
  { value: "custom", label: "Особое действие (объявляет ведущий)", title: "", description: "" }
];

const EDITOR_TABS = [
  { id: "scenario", label: "Сценарий", icon: "◈" },
  { id: "bunker", label: "Карты бункера", icon: "▣" },
  { id: "cards", label: "Карты персонажей", icon: "☰" },
  { id: "abilities", label: "Спецвозможности", icon: "✦" },
  { id: "threats", label: "Угрозы", icon: "⚠" }
];

const LIMITS = {
  rooms: 40,
  threats: 30,
  abilities: 12,
  cardsPerCategory: 200,
  cardValue: 120,
  threat: 160,
  abilityTitle: 60,
  abilityDescription: 180
};

// Фон пака хранится прямо в паке как data URL сжатой картинки. Ограничение
// подобрано так, чтобы несколько паков с фото помещались в localStorage.
const PACK_BACKGROUND_LIMIT = 620_000;
const PACK_BACKGROUND_FILE_LIMIT = 20 * 1024 * 1024;
const PACK_BACKGROUND_RE = /^data:image\/(?:jpeg|png|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/;

function validPackBackground(value) {
  if (typeof value !== "string" || value.length > PACK_BACKGROUND_LIMIT) return "";
  return PACK_BACKGROUND_RE.test(value) ? value : "";
}

function packCoverStyle(pack) {
  const background = validPackBackground(pack?.backgroundImage);
  return background ? ` style="background-image:linear-gradient(rgba(10,12,18,.28),rgba(10,12,18,.72)),url('${background}')"` : "";
}

// Читает выбранный файл, уменьшает его до разумного размера и несколько раз
// пересжимает в JPEG, пока картинка не влезет в лимит фона пака.
function preparePackBackground(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("decode"));
      image.onload = () => {
        try {
          const naturalWidth = image.naturalWidth || image.width || 1;
          const naturalHeight = image.naturalHeight || image.height || 1;
          const maxSide = 1600;
          const scale = Math.min(1, maxSide / Math.max(naturalWidth, naturalHeight));
          let width = Math.max(1, Math.round(naturalWidth * scale));
          let height = Math.max(1, Math.round(naturalHeight * scale));
          const ratio = width / height;
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          if (!ctx) return reject(new Error("canvas"));
          for (let round = 0; round < 12; round++) {
            canvas.width = width;
            canvas.height = height;
            ctx.fillStyle = "#0d1016";
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(image, 0, 0, width, height);
            for (const quality of [0.82, 0.72, 0.62, 0.52, 0.42]) {
              const dataUrl = canvas.toDataURL("image/jpeg", quality);
              if (dataUrl.length <= PACK_BACKGROUND_LIMIT) { resolve(dataUrl); return; }
            }
            width = Math.round(width * 0.78);
            height = Math.max(1, Math.round(width / ratio));
            if (width < 320 || height < 180) break;
          }
          reject(new Error("size"));
        } catch {
          reject(new Error("process"));
        }
      };
      image.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

let packDraft = null;
let packEditingId = null;
let packEditorTab = "scenario";
let packEditorErrors = {};
let packEditorDirty = false;

/* ---------- данные паков ---------- */

function builtinPacks() {
  return Array.isArray(window.BUNKER_BUILTIN_PACKS) ? window.BUNKER_BUILTIN_PACKS : [];
}

function isBuiltinPack(id) {
  return builtinPacks().some(pack => pack.id === id);
}

function allPacks() {
  return [...builtinPacks(), ...customPacks];
}

function getPackById(id) {
  return allPacks().find(pack => pack.id === id) || null;
}

function newPackId() {
  return `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function loadCustomPacks() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem("bunker-packs") || "[]"); } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  list = list.filter(item => item && typeof item === "object");
  const taken = new Set(builtinPacks().map(pack => pack.id));
  let changed = false;
  list.forEach((pack, index) => {
    if (!pack.id || taken.has(pack.id)) {
      pack.id = `custom-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 6)}`;
      changed = true;
    }
    taken.add(pack.id);
  });
  if (changed) {
    try { localStorage.setItem("bunker-packs", JSON.stringify(list)); } catch { /* хранилище недоступно */ }
  }
  return list;
}

function saveCustomPacks() {
  try {
    localStorage.setItem("bunker-packs", JSON.stringify(customPacks));
    return true;
  } catch {
    showToast("Не удалось сохранить пак: хранилище браузера переполнено");
    return false;
  }
}

function packCardTotal(pack) {
  return CARD_FIELDS.reduce((sum, [field]) => sum + (Array.isArray(pack?.playerCards?.[field]) ? pack.playerCards[field].length : 0), 0);
}

function normalizeImportedPack(raw) {
  const text = (value, max) => String(value ?? "").trim().slice(0, max);
  const list = (value, maxItems, maxLen) => Array.isArray(value) ? value.map(item => text(item, maxLen)).filter(Boolean).slice(0, maxItems) : [];
  const playerCards = {};
  for (const [field] of CARD_FIELDS) {
    const source = Array.isArray(raw.playerCards?.[field]) ? raw.playerCards[field] : [];
    const values = [];
    for (const item of source) {
      if (field === "age") {
        const age = Number(item);
        if (Number.isInteger(age) && age >= 1 && age <= 120) values.push(age);
      } else {
        const value = text(item, LIMITS.cardValue);
        if (value) values.push(value);
      }
      if (values.length >= LIMITS.cardsPerCategory) break;
    }
    if (values.length) playerCards[field] = values;
  }
  const effectIds = new Set(["inspect", "silence", "swap", "protect", "double"]);
  const usedEffects = new Set();
  const abilities = [];
  for (const rawAbility of Array.isArray(raw.abilities) ? raw.abilities : []) {
    const title = text(rawAbility?.title, LIMITS.abilityTitle);
    const description = text(rawAbility?.description, LIMITS.abilityDescription);
    if (!title || !description) continue;
    let id = String(rawAbility?.id || "custom");
    if (!effectIds.has(id) || usedEffects.has(id)) id = "custom";
    if (effectIds.has(id)) usedEffects.add(id);
    abilities.push({ id, title, description });
    if (abilities.length >= LIMITS.abilities) break;
  }
  const seconds = Number(raw.durationSeconds);
  return {
    id: newPackId(),
    name: text(raw.name, 60),
    apocalypse: text(raw.apocalypse, 1200),
    population: text(raw.population, 80) || "неизвестно",
    bunker: text(raw.bunker, 800) || "Описание бункера не указано.",
    bunkerSize: text(raw.bunkerSize, 40),
    stayTime: text(raw.stayTime, 60),
    foodWater: text(raw.foodWater, 60),
    durationSeconds: Number.isFinite(seconds) ? Math.max(60, Math.min(21600, Math.round(seconds))) : 3600,
    rooms: list(raw.rooms, LIMITS.rooms, LIMITS.cardValue),
    threats: list(raw.threats, LIMITS.threats, LIMITS.threat),
    playerCards,
    abilities,
    backgroundImage: validPackBackground(raw.backgroundImage)
  };
}

function importPacksFromText(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { added: 0, error: "Файл не является корректным JSON" }; }
  const rawList = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.packs) ? parsed.packs : [parsed]);
  let added = 0;
  const before = customPacks.length;
  for (const raw of rawList) {
    if (!raw || typeof raw !== "object" || typeof raw.name !== "string" || !raw.name.trim()) continue;
    customPacks.push(normalizeImportedPack(raw));
    added++;
    if (added >= 50) break;
  }
  if (added && !saveCustomPacks()) {
    customPacks.length = before;
    return { added: 0, error: "Не хватает места в хранилище браузера — импортируйте меньше паков или без фона" };
  }
  return { added, error: added ? null : "В файле не найдено ни одного пака с полем «name»" };
}

function exportPack(pack) {
  const { id, ...clean } = pack;
  const slug = String(pack.name || "pack").toLowerCase().replace(/[^a-zа-яё0-9]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "pack";
  const blob = new Blob([JSON.stringify(clean, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `bunker-pack-${slug}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- библиотека ---------- */

function packCard(pack) {
  const builtin = isBuiltinPack(pack.id);
  const selected = selectedPackId === pack.id;
  const cardCount = packCardTotal(pack);
  const abilityCount = Array.isArray(pack.abilities) ? pack.abilities.length : 0;
  const roomCount = Array.isArray(pack.rooms) ? pack.rooms.length : 0;
  const threatCount = Array.isArray(pack.threats) ? pack.threats.length : 0;
  const coverStyle = packCoverStyle(pack);
  return `<article class="pack-card ${selected ? "selected" : ""}">
    <div class="pack-cover ${coverStyle ? "has-bg" : ""}"${coverStyle}><span class="pack-symbol">☢</span><span class="pack-badge ${builtin ? "builtin" : "custom"}">${builtin ? "готовый" : "свой"}</span></div>
    <div class="pack-card-body">
      <h3>${esc(pack.name)}</h3>
      <p class="pack-description">${esc(pack.apocalypse || "Описание катаклизма не заполнено.")}</p>
      <div class="pack-meta">${pack.population ? `<span>Население: ${esc(pack.population)}</span>` : ""}${pack.stayTime ? `<span>Срок: ${esc(pack.stayTime)}</span>` : ""}</div>
      <div class="pack-stats">
        <span title="Карт персонажей"><b>${cardCount}</b> карт персонажа</span>
        <span title="Спецвозможности"><b>${abilityCount || 5}</b> спецвозможностей</span>
        <span title="Карты бункера"><b>${roomCount}</b> карт бункера</span>
        <span title="Угрозы"><b>${threatCount}</b> угроз</span>
      </div>
    </div>
    <div class="pack-actions">
      <button class="primary small" data-use-pack="${esc(pack.id)}" ${selected ? "disabled" : ""}>${selected ? "✓ Выбран для игры" : "Использовать"}</button>
      ${builtin
        ? `<button class="secondary small-btn" data-duplicate-pack="${esc(pack.id)}">Изменить копию</button>`
        : `<button class="secondary small-btn" data-edit-pack="${esc(pack.id)}">Редактировать</button><button class="secondary small-btn" data-duplicate-pack="${esc(pack.id)}">Дублировать</button>`}
      <button class="secondary small-btn" data-export-pack="${esc(pack.id)}" title="Скачать пак в JSON">Экспорт</button>
      ${builtin ? "" : `<button class="secondary small-btn danger-ghost" data-delete-pack="${esc(pack.id)}">Удалить</button>`}
    </div>
  </article>`;
}

function packsScreen() {
  const builtin = builtinPacks();
  const selected = getPackById(selectedPackId) || builtin[0] || customPacks[0];
  app.innerHTML = `<section class="simple-page packs-page">
    <div class="page-heading">
      <div>
        <div class="eyebrow">БИБЛИОТЕКА СЦЕНАРИЕВ</div>
        <h2>Паки карт</h2>
        <p class="packs-lead">Готовые сценарии и ваши собственные паки. Чтобы создать свой, возьмите готовый за основу или начните с чистого листа. Паки хранятся в этом браузере — их можно выгрузить в JSON и перенести на другое устройство.</p>
      </div>
      <div class="page-heading-actions">
        <button class="secondary" id="backHome">На главную</button>
        <button class="secondary" id="importPack">Импорт JSON</button>
        <button class="primary small" id="newPack">+ Создать пак</button>
        <input type="file" id="importPackFile" accept=".json,application/json" hidden>
      </div>
    </div>
    <div class="packs-status">
      <span>Выбран для игры: <strong>${esc(selected ? selected.name : "—")}</strong></span>
      <span>Готовых сценариев: <strong>${builtin.length}</strong></span>
      <span>Своих паков: <strong>${customPacks.length}</strong></span>
    </div>
    <section class="pack-group">
      <div class="pack-group-head"><h3>Готовые сценарии</h3><span>можно изменить в копии</span></div>
      <div class="pack-grid">${builtin.map(packCard).join("")}</div>
    </section>
    <section class="pack-group">
      <div class="pack-group-head"><h3>Мои паки</h3><span>хранятся в этом браузере</span></div>
      ${customPacks.length
        ? `<div class="pack-grid">${customPacks.map(packCard).join("")}</div>`
        : `<div class="pack-empty"><strong>Своих паков пока нет</strong><p>Нажмите «Создать пак» или возьмите готовый сценарий за основу — получится копия, которую можно менять как угодно.</p><button class="secondary" id="newPackEmpty">+ Создать первый пак</button></div>`}
    </section>
  </section>`;

  document.querySelector("#backHome").onclick = homeScreen;
  document.querySelector("#newPack")?.addEventListener("click", () => packEditor());
  document.querySelector("#newPackEmpty")?.addEventListener("click", () => packEditor());
  document.querySelector("#importPack")?.addEventListener("click", () => document.querySelector("#importPackFile")?.click());
  document.querySelector("#importPackFile")?.addEventListener("change", event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) { showToast("Файл слишком большой (максимум 30 МБ)"); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const result = importPacksFromText(String(reader.result || ""));
      if (result.error) showToast(result.error);
      else { showToast(`Импортировано паков: ${result.added}`); packsScreen(); }
    };
    reader.onerror = () => showToast("Не удалось прочитать файл");
    reader.readAsText(file);
  });

  app.querySelectorAll("[data-use-pack]").forEach(button => button.addEventListener("click", () => {
    const pack = getPackById(button.dataset.usePack);
    if (!pack) return;
    selectedPackId = pack.id;
    localStorage.setItem("bunker-selected-pack", selectedPackId);
    showToast(`Пак «${pack.name}» выбран для игры`);
    homeScreen();
  }));
  app.querySelectorAll("[data-edit-pack]").forEach(button => button.addEventListener("click", () => packEditor(button.dataset.editPack)));
  app.querySelectorAll("[data-duplicate-pack]").forEach(button => button.addEventListener("click", () => duplicatePack(button.dataset.duplicatePack)));
  app.querySelectorAll("[data-export-pack]").forEach(button => button.addEventListener("click", () => {
    const pack = getPackById(button.dataset.exportPack);
    if (pack) exportPack(pack);
  }));
  app.querySelectorAll("[data-delete-pack]").forEach(button => button.addEventListener("click", () => {
    const pack = getPackById(button.dataset.deletePack);
    if (!pack) return;
    if (!window.confirm(`Удалить пак «${pack.name}»? Это действие нельзя отменить.`)) return;
    customPacks = customPacks.filter(item => item.id !== pack.id);
    saveCustomPacks();
    if (selectedPackId === pack.id) {
      selectedPackId = "classic";
      localStorage.setItem("bunker-selected-pack", selectedPackId);
    }
    showToast("Пак удалён");
    packsScreen();
  }));
}

function duplicatePack(id) {
  const source = getPackById(id);
  if (!source) return;
  const copy = normalizeImportedPack({
    ...source,
    name: `${source.name.slice(0, 53)} (копия)`,
    playerCards: source.playerCards,
    abilities: source.abilities
  });
  copy.name = `${source.name.slice(0, 53)} (копия)`;
  const before = customPacks.length;
  customPacks.push(copy);
  if (!saveCustomPacks()) { customPacks.length = before; return; }
  showToast("Создана копия пака — её можно редактировать");
  packEditor(copy.id);
}

/* ---------- редактор: состояние ---------- */

function clonePackForEditor(pack) {
  const source = pack || {};
  const playerCards = {};
  for (const [field] of CARD_FIELDS) {
    playerCards[field] = Array.isArray(source.playerCards?.[field]) ? source.playerCards[field].map(value => String(value)) : [];
  }
  const effectIds = ["inspect", "silence", "swap", "protect", "double"];
  return {
    name: source.name || "",
    apocalypse: source.apocalypse || "",
    population: source.population || "",
    bunker: source.bunker || "",
    bunkerSize: source.bunkerSize || "",
    stayTime: source.stayTime || "",
    foodWater: source.foodWater || "",
    durationMinutes: Math.max(1, Math.round((Number(source.durationSeconds) || 3600) / 60)),
    backgroundImage: validPackBackground(source.backgroundImage),
    rooms: Array.isArray(source.rooms) ? source.rooms.map(value => String(value)) : [""],
    threats: Array.isArray(source.threats) ? source.threats.map(value => String(value)) : [""],
    playerCards,
    abilities: Array.isArray(source.abilities)
      ? source.abilities.map(ability => ({
          id: effectIds.includes(ability?.id) ? ability.id : "custom",
          title: ability?.title || "",
          description: ability?.description || ""
        }))
      : []
  };
}

function packEditor(id) {
  const source = id ? getPackById(id) : null;
  packEditingId = source && !isBuiltinPack(source.id) ? source.id : null;
  packDraft = clonePackForEditor(source);
  packEditorTab = "scenario";
  packEditorErrors = {};
  packEditorDirty = false;
  renderPackEditor();
  window.scrollTo({ top: 0 });
}

function editorTabCounts() {
  const draft = packDraft;
  const filled = list => list.filter(value => String(value).trim()).length;
  return {
    bunker: filled(draft.rooms),
    threats: filled(draft.threats),
    cards: CARD_FIELDS.reduce((sum, [field]) => sum + filled(draft.playerCards[field]), 0),
    abilities: draft.abilities.filter(ability => ability.title.trim() || ability.description.trim()).length
  };
}

function refreshEditorCounts() {
  const counts = editorTabCounts();
  for (const tab of EDITOR_TABS) {
    const badge = app.querySelector(`[data-tab-badge="${tab.id}"]`);
    if (badge) badge.textContent = tab.id === "scenario" ? "" : String(counts[tab.id] || 0);
  }
  for (const key of ["cards", "bunker", "abilities", "threats"]) {
    const node = app.querySelector(`[data-summary-count="${key}"]`);
    if (node) node.textContent = String(counts[key] || 0);
  }
}

function refreshEditorAlert() {
  const alert = app.querySelector(".editor-alert");
  const first = Object.values(packEditorErrors)[0];
  if (!first) { alert?.remove(); return; }
  if (alert) { alert.innerHTML = `<strong>Проверьте форму:</strong> ${esc(first)}`; return; }
  const main = app.querySelector(".editor-main");
  if (!main) return;
  const node = document.createElement("div");
  node.className = "editor-alert";
  node.setAttribute("role", "alert");
  node.innerHTML = `<strong>Проверьте форму:</strong> ${esc(first)}`;
  main.prepend(node);
}

function clearEditorError(key) {
  if (!(key in packEditorErrors)) return;
  delete packEditorErrors[key];
  const node = [...app.querySelectorAll("[data-error-for]")].find(item => item.dataset.errorFor === key);
  if (node) {
    node.textContent = "";
    const holder = node.closest(".has-error");
    if (holder) holder.classList.remove("has-error");
  }
  refreshEditorAlert();
}

function clearErrorsWithPrefix(prefix) {
  for (const key of Object.keys(packEditorErrors)) {
    if (key.startsWith(prefix)) delete packEditorErrors[key];
  }
}

/* ---------- редактор: разметка ---------- */

function editorField(label, key, options = {}) {
  const { type = "text", maxlength = 60, placeholder = "", required = false, wide = false, hint = "" } = options;
  const error = packEditorErrors[key];
  const value = packDraft[key] ?? "";
  return `<label class="editor-field ${wide ? "wide" : ""} ${error ? "has-error" : ""}">
    <span class="editor-label">${esc(label)}${required ? ` <b class="req">*</b>` : ""}</span>
    <input type="${type}" data-bind="${key}" value="${esc(value)}" ${type === "number" ? `min="1" max="360" step="1" inputmode="numeric"` : `maxlength="${maxlength}"`} placeholder="${esc(placeholder)}">
    <small class="field-error" data-error-for="${key}">${error ? esc(error) : ""}</small>
    ${hint ? `<small class="field-hint">${esc(hint)}</small>` : ""}
  </label>`;
}

function editorTextarea(label, key, options = {}) {
  const { maxlength = 1200, placeholder = "", required = false, rows = 4, hint = "" } = options;
  const error = packEditorErrors[key];
  const value = packDraft[key] ?? "";
  return `<label class="editor-field wide ${error ? "has-error" : ""}">
    <span class="editor-label">${esc(label)}${required ? ` <b class="req">*</b>` : ""}<em class="char-counter" data-counter-for="${key}">${String(value).length} / ${maxlength}</em></span>
    <textarea data-bind="${key}" rows="${rows}" maxlength="${maxlength}" placeholder="${esc(placeholder)}">${esc(value)}</textarea>
    <small class="field-error" data-error-for="${key}">${error ? esc(error) : ""}</small>
    ${hint ? `<small class="field-hint">${esc(hint)}</small>` : ""}
  </label>`;
}

function renderScenarioSection() {
  return `<div class="editor-card">
    <div class="editor-card-head"><h3>Основное</h3><p>Название, население и условия, которые игроки увидят на экране сценария.</p></div>
    <div class="editor-grid">
      ${editorField("Название пака", "name", { maxlength: 60, required: true, wide: true, placeholder: "Например: Война за воду" })}
      ${editorField("Остаток населения", "population", { maxlength: 80, required: true, placeholder: "Например: 12 000 000 человек" })}
      ${editorField("Размер бункера", "bunkerSize", { maxlength: 40, placeholder: "97 м²" })}
      ${editorField("Время пребывания", "stayTime", { maxlength: 60, placeholder: "2 года" })}
      ${editorField("Еда и вода", "foodWater", { maxlength: 60, placeholder: "На год и 6 месяцев" })}
      ${editorField("Длительность партии, минут", "durationMinutes", { type: "number", required: true, placeholder: "60", hint: "От 1 до 360 минут" })}
    </div>
  </div>
  <div class="editor-card">
    <div class="editor-card-head"><h3>Катаклизм</h3><p>Что случилось с миром и почему люди вынуждены прятаться.</p></div>
    <div class="editor-grid">
      ${editorTextarea("Описание катаклизма", "apocalypse", { maxlength: 1200, required: true, rows: 5, placeholder: "Опишите катастрофу…" })}
      ${editorTextarea("Описание бункера", "bunker", { maxlength: 800, required: true, rows: 4, placeholder: "Опишите убежище…" })}
    </div>
  </div>
  ${renderBackgroundEditor()}`;
}

function renderBackgroundEditor() {
  const background = validPackBackground(packDraft.backgroundImage);
  const error = packEditorErrors.backgroundImage;
  return `<div class="editor-card">
    <div class="editor-card-head"><h3>Фон пака</h3><p>Фото станет фоном экранов сценария и бункера в игре, а также обложкой пака в библиотеке. Картинка автоматически уменьшается и сжимается; подойдут PNG, JPEG, WebP, GIF или AVIF.</p></div>
    <div class="background-editor ${error ? "has-error" : ""}">
      <div class="background-preview ${background ? "has-image" : ""}"${background ? ` style="background-image:url('${background}')"` : ""}>
        ${background ? "" : `<div class="background-placeholder"><strong>Фото не выбрано</strong><span>Будет использован стандартный фон</span></div>`}
      </div>
      <div class="background-controls">
        <div class="background-buttons">
          <button type="button" class="secondary small-btn" id="pickPackBackground">${background ? "Заменить фото" : "Загрузить фото"}</button>
          ${background ? `<button type="button" class="secondary small-btn danger-ghost" id="removePackBackground">Удалить фон</button>` : ""}
        </div>
        <input type="file" id="packBackgroundFile" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" hidden>
        <p class="field-hint">${background ? "Фон добавлен в пак. Он применится после нажатия «Сохранить пак»." : "Можно загрузить фото до 20 МБ — редактор сам подготовит его для пака."}</p>
        <small class="field-error" id="packBackgroundError">${error ? esc(error) : ""}</small>
        <small class="field-hint">Фото хранится в браузере вместе с паком и переносится через экспорт JSON.</small>
      </div>
    </div>
  </div>`;
}

function renderListSection(listKey, conf) {
  const list = packDraft[listKey];
  const error = packEditorErrors[listKey];
  const rows = list.map((value, index) => `<div class="list-row ${packEditorErrors[`${listKey}:${index}`] ? "has-error" : ""}">
      <span class="list-index">${index + 1}</span>
      <input data-list-input="${listKey}" data-index="${index}" value="${esc(value)}" maxlength="${conf.maxLen}" placeholder="${esc(conf.placeholder)}">
      <button type="button" class="icon-btn row-remove" data-list-remove="${listKey}" data-index="${index}" title="Удалить" aria-label="Удалить">×</button>
    </div>`).join("");
  return `<div class="editor-card">
    <div class="editor-card-head"><h3>${esc(conf.title)}</h3><p>${esc(conf.hint)}</p></div>
    <div class="section-error" data-error-for="${listKey}">${error ? esc(error) : ""}</div>
    <div class="list-rows">${rows || `<div class="list-empty">${esc(conf.empty)}</div>`}</div>
    <div class="list-actions">
      <button type="button" class="secondary small-btn" data-list-add="${listKey}" ${list.length >= conf.maxCount ? "disabled" : ""}>+ ${esc(conf.addLabel)}</button>
      <span class="list-limit">Заполнено: ${list.filter(value => String(value).trim()).length} · максимум ${conf.maxCount}</span>
    </div>
  </div>`;
}

function renderCardsSection() {
  const groups = CARD_FIELDS.map(([field, label]) => {
    const values = packDraft.playerCards[field];
    const isAge = field === "age";
    const rows = values.map((value, index) => {
      const key = `cards:${field}:${index}`;
      const error = packEditorErrors[key];
      return `<div class="list-row ${error ? "has-error" : ""}">
        <input ${isAge ? `type="number" min="1" max="120" step="1" inputmode="numeric"` : `maxlength="${LIMITS.cardValue}"`} data-card-field="${field}" data-card-index="${index}" value="${esc(value)}" placeholder="${isAge ? "От 1 до 120" : "Текст карты"}">
        <button type="button" class="icon-btn row-remove" data-card-remove="${field}" data-card-index="${index}" title="Удалить" aria-label="Удалить">×</button>
        <small class="field-error row-error" data-error-for="${key}">${error ? esc(error) : ""}</small>
      </div>`;
    }).join("");
    return `<div class="card-group" data-card-group="${field}">
      <div class="card-group-head">
        <div class="card-group-title"><h4>${esc(label)}</h4><span class="count-badge" data-count-for="${field}">${values.filter(value => String(value).trim()).length}</span></div>
        <button type="button" class="text-btn" data-card-add="${field}" ${values.length >= LIMITS.cardsPerCategory ? "disabled" : ""}>+ Добавить</button>
      </div>
      <div class="card-items">${rows || `<div class="list-empty">Пусто — будут использоваться стандартные карты для этой категории.</div>`}</div>
      ${isAge ? `<small class="field-hint">Возраст — целое число от 1 до 120 лет.</small>` : ""}
    </div>`;
  }).join("");
  const error = packEditorErrors.cards;
  return `<div class="editor-card editor-card-plain">
    <div class="editor-card-head"><h3>Карты персонажей</h3><p>Пул значений для каждой характеристики. При раздаче сервер случайно выбирает значение из списка. Пустая категория — используется стандартный набор.</p></div>
    <div class="section-error" data-error-for="cards">${error ? esc(error) : ""}</div>
    <div class="card-groups">${groups}</div>
  </div>`;
}

function renderAbilitiesSection() {
  const cards = packDraft.abilities.map((ability, index) => {
    const errorTitle = packEditorErrors[`ability:${index}:title`];
    const errorDescription = packEditorErrors[`ability:${index}:description`];
    const errorEffect = packEditorErrors[`ability:${index}:effect`];
    return `<div class="ability-edit-card ${(errorTitle || errorDescription || errorEffect) ? "has-error" : ""}">
      <div class="ability-edit-head">
        <span class="ability-num">${index + 1}</span>
        <label class="editor-field ability-effect-field">
          <span class="editor-label">Действие карты</span>
          <select data-ability-effect="${index}">${ABILITY_EFFECTS.map(effect => `<option value="${effect.value}" ${ability.id === effect.value ? "selected" : ""}>${esc(effect.label)}</option>`).join("")}</select>
        </label>
        <button type="button" class="icon-btn row-remove" data-ability-remove="${index}" title="Удалить спецвозможность" aria-label="Удалить">×</button>
      </div>
      <div class="section-error" data-error-for="ability:${index}:effect">${errorEffect ? esc(errorEffect) : ""}</div>
      <div class="editor-grid">
        <label class="editor-field wide ${errorTitle ? "has-error" : ""}">
          <span class="editor-label">Название <b class="req">*</b></span>
          <input data-ability-field="title" data-index="${index}" value="${esc(ability.title)}" maxlength="${LIMITS.abilityTitle}" placeholder="Например: Тайный союз">
          <small class="field-error" data-error-for="ability:${index}:title">${errorTitle ? esc(errorTitle) : ""}</small>
        </label>
        <label class="editor-field wide ${errorDescription ? "has-error" : ""}">
          <span class="editor-label">Описание <b class="req">*</b></span>
          <textarea data-ability-field="description" data-index="${index}" rows="2" maxlength="${LIMITS.abilityDescription}" placeholder="Что делает карта">${esc(ability.description)}</textarea>
          <small class="field-error" data-error-for="ability:${index}:description">${errorDescription ? esc(errorDescription) : ""}</small>
        </label>
      </div>
    </div>`;
  }).join("");
  const sectionError = packEditorErrors.abilities;
  return `<div class="editor-card editor-card-plain">
    <div class="editor-card-head">
      <h3>Спецвозможности</h3>
      <p>${packDraft.abilities.length ? "Каждая карта получает одно действие. Одно и то же действие нельзя назначить двум картам. «Особое действие» — карта без автоматического эффекта: ведущий объявляет его сам." : "Список пуст — в игре будет использоваться стандартный набор из пяти спецвозможностей."}</p>
    </div>
    <div class="section-error" data-error-for="abilities">${sectionError ? esc(sectionError) : ""}</div>
    <div class="ability-edit-list">${cards || `<div class="list-empty">Стандартный набор: Радио молчания, Обмен характеристиками, Защита от изгнания, Запрос информации, Двойной голос.</div>`}</div>
    <div class="list-actions">
      <button type="button" class="secondary small-btn" data-ability-add ${packDraft.abilities.length >= LIMITS.abilities ? "disabled" : ""}>+ Добавить спецвозможность</button>
      <span class="list-limit">Активных карт: ${packDraft.abilities.length} · максимум ${LIMITS.abilities}</span>
    </div>
  </div>`;
}

function renderPackEditorSection() {
  switch (packEditorTab) {
    case "bunker":
      return renderListSection("rooms", {
        title: "Карты бункера",
        hint: "Что находится внутри убежища. Эти карточки ведущий раскрывает игрокам во время игры.",
        placeholder: "Например: Медицинский блок",
        maxLen: LIMITS.cardValue,
        maxCount: LIMITS.rooms,
        addLabel: "Добавить карту бункера",
        empty: "Карт пока нет. Добавьте хотя бы одну."
      });
    case "cards":
      return renderCardsSection();
    case "abilities":
      return renderAbilitiesSection();
    case "threats":
      return renderListSection("threats", {
        title: "Угрозы",
        hint: "Проблемы и опасности, с которыми столкнутся выжившие. Необязательный раздел.",
        placeholder: "Например: Нехватка кислорода",
        maxLen: LIMITS.threat,
        maxCount: LIMITS.threats,
        addLabel: "Добавить угрозу",
        empty: "Угроз пока нет — это необязательно."
      });
    default:
      return renderScenarioSection();
  }
}

function renderPackEditor() {
  const counts = editorTabCounts();
  const title = packDraft.name.trim() || "Новый пак";
  const firstError = Object.values(packEditorErrors)[0];
  app.innerHTML = `<section class="simple-page pack-editor-page">
    <div class="editor-topbar">
      <div>
        <div class="eyebrow">РЕДАКТОР ПАКА</div>
        <h2>${esc(title)}</h2>
      </div>
      <div class="editor-actions">
        <button class="secondary" id="backPacks">← К списку паков</button>
        <button class="primary small" id="savePackTop">Сохранить пак</button>
      </div>
    </div>
    <div class="editor-layout">
      <aside class="editor-nav">
        <div class="eyebrow">РАЗДЕЛЫ</div>
        <nav class="editor-tabs">${EDITOR_TABS.map(tab => `<button type="button" class="${packEditorTab === tab.id ? "active" : ""}" data-editor-tab="${tab.id}"><i>${tab.icon}</i><span>${tab.label}</span><b data-tab-badge="${tab.id}">${tab.id === "scenario" ? "" : (counts[tab.id] || 0)}</b></button>`).join("")}</nav>
        <div class="editor-summary">
          <div><span>Карт персонажа</span><b data-summary-count="cards">${counts.cards}</b></div>
          <div><span>Карт бункера</span><b data-summary-count="bunker">${counts.bunker}</b></div>
          <div><span>Спецвозможностей</span><b data-summary-count="abilities">${counts.abilities}</b></div>
          <div><span>Угроз</span><b data-summary-count="threats">${counts.threats}</b></div>
        </div>
        <p class="editor-nav-hint">Изменения сохраняются только после нажатия «Сохранить пак».</p>
      </aside>
      <main class="editor-main">
        ${firstError ? `<div class="editor-alert" role="alert"><strong>Проверьте форму:</strong> ${esc(firstError)}</div>` : ""}
        ${renderPackEditorSection()}
        <div class="editor-footer">
          <button class="secondary" id="backPacksBottom">Отмена</button>
          <button class="primary small" id="savePack">Сохранить пак</button>
        </div>
      </main>
    </div>
  </section>`;
  bindPackEditor();
}

/* ---------- редактор: события ---------- */

function bindPackEditor() {
  const leaveEditor = () => {
    if (packEditorDirty && !window.confirm("Выйти из редактора без сохранения? Изменения будут потеряны.")) return;
    packEditorDirty = false;
    packsScreen();
  };
  document.querySelector("#backPacks").onclick = leaveEditor;
  document.querySelector("#backPacksBottom").onclick = leaveEditor;
  document.querySelector("#savePack").onclick = savePackEditor;
  document.querySelector("#savePackTop").onclick = savePackEditor;

  const pickBackground = app.querySelector("#pickPackBackground");
  if (pickBackground) pickBackground.addEventListener("click", () => app.querySelector("#packBackgroundFile")?.click());
  const backgroundFile = app.querySelector("#packBackgroundFile");
  if (backgroundFile) backgroundFile.addEventListener("change", async () => {
    const file = backgroundFile.files?.[0];
    if (!file) return;
    const draftRef = packDraft;
    const showBackgroundError = message => {
      const node = app.querySelector("#packBackgroundError");
      if (node) node.textContent = message;
    };
    if (file.type && !file.type.startsWith("image/")) { showBackgroundError("Выберите файл изображения (PNG, JPEG, WebP, GIF или AVIF)"); return; }
    if (file.size > PACK_BACKGROUND_FILE_LIMIT) { showBackgroundError("Фото слишком большое — максимум 20 МБ"); return; }
    showBackgroundError("");
    const pickButton = app.querySelector("#pickPackBackground");
    if (pickButton) { pickButton.disabled = true; pickButton.textContent = "Обработка фото…"; }
    try {
      const dataUrl = await preparePackBackground(file);
      if (packDraft !== draftRef || !app.querySelector(".pack-editor-page")) return;
      packDraft.backgroundImage = dataUrl;
      packEditorDirty = true;
      delete packEditorErrors.backgroundImage;
      renderPackEditor();
      showToast(`Фон добавлен (${Math.round(dataUrl.length / 1024)} КБ). Не забудьте сохранить пак`);
    } catch (error) {
      if (packDraft !== draftRef || !app.querySelector(".pack-editor-page")) return;
      const message = error && error.message === "size"
        ? "Не удалось ужать фото до нужного размера — попробуйте другое изображение"
        : "Не удалось прочитать изображение — попробуйте другой файл";
      showBackgroundError(message);
      if (pickButton) { pickButton.disabled = false; pickButton.textContent = packDraft.backgroundImage ? "Заменить фото" : "Загрузить фото"; }
    }
  });
  const removeBackground = app.querySelector("#removePackBackground");
  if (removeBackground) removeBackground.addEventListener("click", () => {
    packDraft.backgroundImage = "";
    packEditorDirty = true;
    delete packEditorErrors.backgroundImage;
    renderPackEditor();
  });

  app.querySelectorAll("[data-editor-tab]").forEach(button => button.addEventListener("click", () => {
    packEditorTab = button.dataset.editorTab;
    renderPackEditor();
    app.querySelector(".editor-layout")?.scrollIntoView({ block: "start" });
  }));

  app.querySelectorAll("[data-bind]").forEach(input => input.addEventListener("input", () => {
    const key = input.dataset.bind;
    packDraft[key] = input.value;
    packEditorDirty = true;
    const counter = app.querySelector(`[data-counter-for="${key}"]`);
    if (counter) counter.textContent = `${input.value.length} / ${input.maxLength}`;
    clearEditorError(key);
  }));

  app.querySelectorAll("[data-list-input]").forEach(input => input.addEventListener("input", () => {
    const list = input.dataset.listInput;
    packDraft[list][Number(input.dataset.index)] = input.value;
    packEditorDirty = true;
    clearEditorError(list);
    refreshEditorCounts();
  }));
  app.querySelectorAll("[data-list-add]").forEach(button => button.addEventListener("click", () => {
    const list = button.dataset.listAdd;
    const max = list === "rooms" ? LIMITS.rooms : LIMITS.threats;
    if (packDraft[list].length >= max) { showToast(`Максимум ${max} карточек`); return; }
    packDraft[list].push("");
    packEditorDirty = true;
    renderPackEditor();
    focusLast(`[data-list-input="${list}"]`);
  }));
  app.querySelectorAll("[data-list-remove]").forEach(button => button.addEventListener("click", () => {
    const list = button.dataset.listRemove;
    packDraft[list].splice(Number(button.dataset.index), 1);
    delete packEditorErrors[list];
    clearErrorsWithPrefix(`${list}:`);
    packEditorDirty = true;
    renderPackEditor();
  }));

  app.querySelectorAll("[data-card-field]").forEach(input => input.addEventListener("input", () => {
    const field = input.dataset.cardField;
    const index = Number(input.dataset.cardIndex);
    packDraft.playerCards[field][index] = input.value;
    packEditorDirty = true;
    clearEditorError(`cards:${field}:${index}`);
    const badge = app.querySelector(`[data-count-for="${field}"]`);
    if (badge) badge.textContent = String(packDraft.playerCards[field].filter(value => String(value).trim()).length);
    refreshEditorCounts();
  }));
  app.querySelectorAll("[data-card-add]").forEach(button => button.addEventListener("click", () => {
    const field = button.dataset.cardAdd;
    const values = packDraft.playerCards[field];
    if (values.length >= LIMITS.cardsPerCategory) { showToast(`Максимум ${LIMITS.cardsPerCategory} карт в категории`); return; }
    values.push("");
    delete packEditorErrors.cards;
    clearErrorsWithPrefix(`cards:${field}:`);
    packEditorDirty = true;
    renderPackEditor();
    focusLast(`[data-card-field="${field}"]`);
  }));
  app.querySelectorAll("[data-card-remove]").forEach(button => button.addEventListener("click", () => {
    const field = button.dataset.cardRemove;
    packDraft.playerCards[field].splice(Number(button.dataset.cardIndex), 1);
    delete packEditorErrors.cards;
    clearErrorsWithPrefix(`cards:${field}:`);
    packEditorDirty = true;
    renderPackEditor();
  }));

  app.querySelectorAll("[data-ability-field]").forEach(input => input.addEventListener("input", () => {
    const index = Number(input.dataset.index);
    const field = input.dataset.abilityField;
    packDraft.abilities[index][field] = input.value;
    packEditorDirty = true;
    clearEditorError(`ability:${index}:${field}`);
    refreshEditorCounts();
  }));
  app.querySelectorAll("[data-ability-effect]").forEach(select => select.addEventListener("change", () => {
    const index = Number(select.dataset.abilityEffect);
    const ability = packDraft.abilities[index];
    const previous = ABILITY_EFFECTS.find(effect => effect.value === ability.id);
    const next = ABILITY_EFFECTS.find(effect => effect.value === select.value);
    if (next && next.value !== "custom") {
      if (!ability.title.trim() || (previous && ability.title === previous.title)) ability.title = next.title;
      if (!ability.description.trim() || (previous && ability.description === previous.description)) ability.description = next.description;
    }
    ability.id = next ? next.value : "custom";
    delete packEditorErrors[`ability:${index}:effect`];
    packEditorDirty = true;
    renderPackEditor();
  }));
  app.querySelectorAll("[data-ability-add]").forEach(button => button.addEventListener("click", () => {
    if (packDraft.abilities.length >= LIMITS.abilities) { showToast(`Максимум ${LIMITS.abilities} спецвозможностей`); return; }
    packDraft.abilities.push({ id: "custom", title: "", description: "" });
    packEditorDirty = true;
    renderPackEditor();
    focusLast('[data-ability-field="title"]');
  }));
  app.querySelectorAll("[data-ability-remove]").forEach(button => button.addEventListener("click", () => {
    packDraft.abilities.splice(Number(button.dataset.abilityRemove), 1);
    delete packEditorErrors.abilities;
    clearErrorsWithPrefix("ability:");
    packEditorDirty = true;
    renderPackEditor();
  }));
}

function focusLast(selector) {
  const nodes = [...app.querySelectorAll(selector)];
  const last = nodes[nodes.length - 1];
  last?.focus();
  last?.scrollIntoView({ block: "center" });
}

/* ---------- редактор: сохранение ---------- */

function packFromDraft() {
  const draft = packDraft;
  const errors = [];
  const fail = (section, key, message) => errors.push({ section, key, message });
  const text = value => String(value ?? "").trim();

  const name = text(draft.name);
  if (!name) fail("scenario", "name", "Укажите название пака");
  else if (name.length > 60) fail("scenario", "name", "Название — не более 60 символов");
  const population = text(draft.population);
  if (!population) fail("scenario", "population", "Укажите остаток населения");
  else if (population.length > 80) fail("scenario", "population", "Не более 80 символов");
  const apocalypse = text(draft.apocalypse);
  if (!apocalypse) fail("scenario", "apocalypse", "Опишите катаклизм");
  else if (apocalypse.length > 1200) fail("scenario", "apocalypse", "Не более 1200 символов");
  const bunker = text(draft.bunker);
  if (!bunker) fail("scenario", "bunker", "Опишите бункер");
  else if (bunker.length > 800) fail("scenario", "bunker", "Не более 800 символов");
  const bunkerSize = text(draft.bunkerSize);
  if (bunkerSize.length > 40) fail("scenario", "bunkerSize", "Не более 40 символов");
  const stayTime = text(draft.stayTime);
  if (stayTime.length > 60) fail("scenario", "stayTime", "Не более 60 символов");
  const foodWater = text(draft.foodWater);
  if (foodWater.length > 60) fail("scenario", "foodWater", "Не более 60 символов");
  const minutes = Number(draft.durationMinutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 360) fail("scenario", "durationMinutes", "Длительность — целое число минут от 1 до 360");

  const rooms = draft.rooms.map(text).filter(Boolean);
  if (!rooms.length) fail("bunker", "rooms", "Добавьте хотя бы одну карту бункера");
  if (rooms.length > LIMITS.rooms) fail("bunker", "rooms", `Не более ${LIMITS.rooms} карт бункера`);
  rooms.forEach((value, index) => {
    if (value.length > LIMITS.cardValue) fail("bunker", "rooms", `Карта бункера №${index + 1}: не более ${LIMITS.cardValue} символов`);
  });

  const threats = draft.threats.map(text).filter(Boolean);
  if (threats.length > LIMITS.threats) fail("threats", "threats", `Не более ${LIMITS.threats} угроз`);
  threats.forEach((value, index) => {
    if (value.length > LIMITS.threat) fail("threats", "threats", `Угроза №${index + 1}: не более ${LIMITS.threat} символов`);
  });

  const playerCards = {};
  for (const [field, label] of CARD_FIELDS) {
    const values = [];
    draft.playerCards[field].forEach((raw, index) => {
      const value = text(raw);
      if (!value) return;
      if (field === "age") {
        const age = Number(value);
        if (!Number.isInteger(age) || age < 1 || age > 120) {
          fail("cards", `cards:${field}:${index}`, `Возраст «${value.slice(0, 12)}» — целое число от 1 до 120`);
          return;
        }
        values.push(age);
      } else {
        if (value.length > LIMITS.cardValue) {
          fail("cards", `cards:${field}:${index}`, `Не более ${LIMITS.cardValue} символов`);
          return;
        }
        values.push(value);
      }
    });
    if (values.length > LIMITS.cardsPerCategory) fail("cards", "cards", `Категория «${label}»: не более ${LIMITS.cardsPerCategory} карт`);
    if (values.length) playerCards[field] = values;
  }

  const effectIds = new Set(["inspect", "silence", "swap", "protect", "double"]);
  const usedEffects = new Map();
  const abilities = [];
  draft.abilities.forEach((raw, index) => {
    const title = text(raw.title);
    const description = text(raw.description);
    if (!title && !description) return;
    const id = effectIds.has(raw.id) ? raw.id : "custom";
    let ok = true;
    if (!title) { fail("abilities", `ability:${index}:title`, "Укажите название"); ok = false; }
    else if (title.length > LIMITS.abilityTitle) { fail("abilities", `ability:${index}:title`, `Не более ${LIMITS.abilityTitle} символов`); ok = false; }
    if (!description) { fail("abilities", `ability:${index}:description`, "Добавьте описание"); ok = false; }
    else if (description.length > LIMITS.abilityDescription) { fail("abilities", `ability:${index}:description`, `Не более ${LIMITS.abilityDescription} символов`); ok = false; }
    if (id !== "custom") {
      if (usedEffects.has(id)) {
        fail("abilities", `ability:${index}:effect`, `Действие «${ABILITY_EFFECTS.find(effect => effect.value === id).label}» уже назначено карте «${usedEffects.get(id)}»`);
        ok = false;
      } else {
        usedEffects.set(id, title || `№${index + 1}`);
      }
    }
    if (ok) abilities.push({ id, title, description });
  });
  if (abilities.length > LIMITS.abilities) fail("abilities", "abilities", `Не более ${LIMITS.abilities} спецвозможностей`);

  const pack = {
    id: (packEditingId && customPacks.some(item => item.id === packEditingId)) ? packEditingId : newPackId(),
    name, apocalypse, population, bunker, bunkerSize, stayTime, foodWater,
    durationSeconds: minutes * 60,
    rooms, threats, playerCards, abilities,
    backgroundImage: validPackBackground(draft.backgroundImage)
  };
  return { pack, errors };
}

function savePackEditor() {
  const { pack, errors } = packFromDraft();
  packEditorErrors = {};
  for (const error of errors) packEditorErrors[error.key] = error.message;
  if (errors.length) {
    packEditorTab = errors[0].section;
    renderPackEditor();
    showToast(errors[0].message);
    app.querySelector(".editor-alert")?.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  const existing = customPacks.find(item => item.id === packEditingId);
  const previous = customPacks.slice();
  if (existing) customPacks = customPacks.map(item => item.id === existing.id ? pack : item);
  else customPacks = [...customPacks, pack];
  if (!saveCustomPacks()) {
    customPacks = previous;
    showToast("Не хватает места в хранилище браузера — попробуйте фото поменьше или освободите место");
    return;
  }
  packEditingId = pack.id;
  packEditorDirty = false;
  showToast("Пак сохранён");
  packsScreen();
}

function rulesScreen() {
  app.innerHTML=`<section class="simple-page"><div class="rules-modal"><div class="page-heading"><div><div class="eyebrow">СПРАВОЧНИК ВЫЖИВАЮЩЕГО</div><h2>Правила игры</h2></div><button class="secondary" id="backFromRules">Назад</button></div><div class="rules-tabs">${["Суть игры","Ход раунда","Карты действий","Финал"].map((name,index)=>`<button class="${index===0?"active":""}" data-rule-tab="${index}">${name}</button>`).join("")}</div><div class="rules-content" id="rulesContent"></div></div></section>`;
  const rules=[
    `<p><strong>Цель:</strong> Доказать участникам комнаты, что именно вы сможете помочь группе выжить в бункере после катастрофы.</p><p>У каждого участника есть случайные характеристики: профессия, возраст, здоровье, хобби, багаж и особые сведения.</p>`,
    `<p><strong>Раунд:</strong> Ведущий последовательно открывает знакомство, карты информации, обсуждение и голосование.</p><p>Игроки раскрывают карты по очереди и спорят о пользе своего персонажа для выживания.</p>`,
    `<p><strong>Карты действий:</strong> Можно активировать особые условия или запросить случайную скрытую характеристику соперника.</p><p>Каждая карта действий может быть использована только один раз за игру.</p>`,
    `<p><strong>Финал:</strong> В бункер попадёт половина или меньше оставшихся игроков.</p><p>Голосование продолжается до тех пор, пока число выживших не станет равным лимиту бункера.</p>`
  ];
  const content=document.querySelector("#rulesContent");
  content.innerHTML=rules[0];
  document.querySelector("#backFromRules").onclick=render;
  document.querySelectorAll("[data-rule-tab]").forEach(button=>{
    button.onclick=()=>{
      document.querySelectorAll("[data-rule-tab]").forEach(item=>item.classList.remove("active"));
      button.classList.add("active");
      content.innerHTML=rules[Number(button.dataset.ruleTab)];
    };
  });
}

document.addEventListener("click",event=>{
  const button=event.target.closest("[data-screen]");
  if(!button)return;
  if(button.dataset.screen==="packs")packsScreen();
  if(button.dataset.screen==="rules")rulesScreen();
  if(button.dataset.screen==="discord")showToast("Discord-ссылка пока не настроена");
});
function render() {
  if(!state){homeScreen();return;}
  if(state.phase!=="lobby")gameScreen();else lobbyScreen();
}

render();
