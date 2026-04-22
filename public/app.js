const state = {
  code: localStorage.getItem("spy-round-code") || "",
  playerId: localStorage.getItem("spy-round-player-id") || "",
  session: null,
  events: null,
  questionDialogShownForRound: null,
};

const authPanel = document.getElementById("authPanel");
const gamePanel = document.getElementById("gamePanel");
const createForm = document.getElementById("createForm");
const joinForm = document.getElementById("joinForm");
const sessionCode = document.getElementById("sessionCode");
const hostBadge = document.getElementById("hostBadge");
const playerName = document.getElementById("playerName");
const playerCount = document.getElementById("playerCount");
const playersList = document.getElementById("playersList");
const hostControls = document.getElementById("hostControls");
const numberMin = document.getElementById("numberMin");
const numberMax = document.getElementById("numberMax");
const questionArchive = document.getElementById("questionArchive");
const saveSettingsButton = document.getElementById("saveSettingsButton");
const saveQuestionsButton = document.getElementById("saveQuestionsButton");
const startRoundButton = document.getElementById("startRoundButton");
const roundStatus = document.getElementById("roundStatus");
const roleTitle = document.getElementById("roleTitle");
const roleHint = document.getElementById("roleHint");
const selectedNumber = document.getElementById("selectedNumber");
const numberChoices = document.getElementById("numberChoices");
const questionText = document.getElementById("questionText");
const readerDialog = document.getElementById("readerDialog");
const readerDialogText = document.getElementById("readerDialogText");
const closeReaderDialog = document.getElementById("closeReaderDialog");
const toast = document.getElementById("toast");

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  window.clearTimeout(showToast.timeoutId);
  showToast.timeoutId = window.setTimeout(() => {
    toast.classList.add("hidden");
  }, 2600);
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || "GET",
    headers: {
      "Content-Type": "application/json",
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Request failed");
  }
  return payload;
}

function remember(code, playerId) {
  state.code = code;
  state.playerId = playerId;
  localStorage.setItem("spy-round-code", code);
  localStorage.setItem("spy-round-player-id", playerId);
}

function connectEvents() {
  if (!state.code || !state.playerId) {
    return;
  }

  if (state.events) {
    state.events.close();
  }

  state.events = new EventSource(
    `/api/sessions/${state.code}/events?playerId=${encodeURIComponent(state.playerId)}`
  );
  state.events.onmessage = (event) => {
    const payload = JSON.parse(event.data);
    state.session = payload;
    render();
  };
  state.events.onerror = () => {
    window.setTimeout(() => {
      if (state.code && state.playerId) {
        connectEvents();
      }
    }, 1500);
  };
}

async function refreshState() {
  if (!state.code || !state.playerId) {
    return;
  }
  const payload = await request(
    `/api/sessions/${state.code}/state?playerId=${encodeURIComponent(state.playerId)}`
  );
  state.session = payload;
  render();
  connectEvents();
}

function renderPlayers(players) {
  playersList.innerHTML = "";
  players.forEach((player) => {
    const element = document.createElement("div");
    element.className = "player";
    element.innerHTML = `
      <div>
        <strong>${player.name}</strong>
        <div class="muted">${player.isHost ? "Ведущий" : "Игрок"}</div>
      </div>
      <div class="status-dot ${player.isConnected ? "" : "offline"}"></div>
    `;
    playersList.appendChild(element);
  });
}

function renderNumberChoices(round) {
  numberChoices.innerHTML = "";
  if (!round) {
    return;
  }

  for (let value = round.numberRange.min; value <= round.numberRange.max; value += 1) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `choice ${round.myNumber === value ? "active" : ""}`;
    button.textContent = String(value);
    button.addEventListener("click", async () => {
      try {
        const payload = await request(`/api/sessions/${state.code}/number`, {
          method: "POST",
          body: {
            playerId: state.playerId,
            number: value,
          },
        });
        state.session = payload;
        render();
      } catch (error) {
        showToast(error.message);
      }
    });
    numberChoices.appendChild(button);
  }
}

function maybeShowReaderDialog(round) {
  if (!round || !round.shouldRevealQuestion || round.id === state.questionDialogShownForRound) {
    return;
  }

  state.questionDialogShownForRound = round.id;
  readerDialogText.textContent = round.myQuestion;
  if (typeof readerDialog.showModal === "function") {
    readerDialog.showModal();
  }
}

function renderRound(round) {
  if (!round) {
    roundStatus.textContent = "Раунд ещё не начат";
    roleTitle.textContent = "Ждём старт";
    roleHint.textContent = "После запуска тут появится твоя роль.";
    selectedNumber.textContent = "-";
    questionText.textContent = "Вопрос пока скрыт.";
    numberChoices.innerHTML = "";
    return;
  }

  roundStatus.textContent = `Подтверждено чисел: ${round.confirmedCount}/${round.totalPlayers}`;

  if (round.myRole === "spy") {
    roleTitle.textContent = "Шпион";
    roleHint.textContent = "Вопрос скрыт. Слушай остальных и не выдавай себя.";
    questionText.textContent = "Ты не видишь вопрос этого раунда.";
  } else {
    roleTitle.textContent = "Обычный игрок";
    roleHint.textContent =
      round.questionReaderId === state.playerId
        ? "После выбора числа тебе откроется вопрос для чтения вслух."
        : `Вопрос зачитает ${round.questionReaderName || "случайный игрок"}.`;
    questionText.textContent =
      round.myQuestion || "Вопрос появится после старта раунда.";
  }

  selectedNumber.textContent = round.myNumber ?? "-";
  renderNumberChoices(round);
  maybeShowReaderDialog(round);
}

function render() {
  if (!state.session || !state.session.me) {
    authPanel.classList.remove("hidden");
    gamePanel.classList.add("hidden");
    return;
  }

  authPanel.classList.add("hidden");
  gamePanel.classList.remove("hidden");

  sessionCode.textContent = state.session.code;
  hostBadge.textContent = state.session.me.isHost ? "Ведущий" : "Игрок";
  playerName.textContent = state.session.me.name;
  playerCount.textContent = `${state.session.players.length} чел.`;
  renderPlayers(state.session.players);

  hostControls.classList.toggle("hidden", !state.session.me.isHost);
  numberMin.value = String(state.session.settings.numberMin);
  numberMax.value = String(state.session.settings.numberMax);
  questionArchive.value = state.session.questionArchive.join("\n");

  renderRound(state.session.round);
}

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = new FormData(createForm);
  try {
    const payload = await request("/api/sessions", {
      method: "POST",
      body: {
        name: formData.get("name"),
      },
    });
    remember(payload.code, payload.playerId);
    state.session = payload.state;
    render();
    connectEvents();
    showToast("Сессия создана.");
  } catch (error) {
    showToast(error.message);
  }
});

joinForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = new FormData(joinForm);
  const code = String(formData.get("code") || "").trim().toUpperCase();
  try {
    const payload = await request(`/api/sessions/${code}/join`, {
      method: "POST",
      body: {
        name: formData.get("name"),
      },
    });
    remember(payload.code, payload.playerId);
    state.session = payload.state;
    render();
    connectEvents();
    showToast("Подключение выполнено.");
  } catch (error) {
    showToast(error.message);
  }
});

saveSettingsButton.addEventListener("click", async () => {
  try {
    const payload = await request(`/api/sessions/${state.code}/settings`, {
      method: "POST",
      body: {
        playerId: state.playerId,
        numberMin: Number(numberMin.value),
        numberMax: Number(numberMax.value),
      },
    });
    state.session = payload;
    render();
    showToast("Диапазон сохранён.");
  } catch (error) {
    showToast(error.message);
  }
});

saveQuestionsButton.addEventListener("click", async () => {
  try {
    const payload = await request(`/api/sessions/${state.code}/questions`, {
      method: "POST",
      body: {
        playerId: state.playerId,
        questions: questionArchive.value.split("\n"),
      },
    });
    state.session = payload;
    render();
    showToast("Архив вопросов обновлён.");
  } catch (error) {
    showToast(error.message);
  }
});

startRoundButton.addEventListener("click", async () => {
  try {
    const payload = await request(`/api/sessions/${state.code}/rounds`, {
      method: "POST",
      body: {
        playerId: state.playerId,
      },
    });
    state.questionDialogShownForRound = null;
    state.session = payload;
    render();
    showToast("Новый раунд начался.");
  } catch (error) {
    showToast(error.message);
  }
});

closeReaderDialog.addEventListener("click", () => {
  readerDialog.close();
});

if (state.code && state.playerId) {
  refreshState().catch(() => {
    localStorage.removeItem("spy-round-code");
    localStorage.removeItem("spy-round-player-id");
  });
}
