const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_PLAYERS = 12;
const DEFAULT_NUMBER_MIN = 1;
const DEFAULT_NUMBER_MAX = 6;

const sessions = new Map();

function createId(size = 12) {
  return crypto.randomBytes(size).toString("hex");
}

function createCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i += 1) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return sessions.has(code) ? createCode() : code;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1024 * 1024) {
        reject(new Error("Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!data) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendFile(res, filePath) {
  fs.readFile(filePath, (error, content) => {
    if (error) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const ext = path.extname(filePath);
    const typeMap = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
    };

    res.writeHead(200, {
      "Content-Type": typeMap[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(content);
  });
}

function normalizeName(value) {
  return String(value || "").trim().slice(0, 24);
}

function ensureSession(code) {
  const session = sessions.get(code);
  if (!session) {
    throw new Error("Session not found");
  }
  return session;
}

function ensurePlayer(session, playerId) {
  const player = session.players.find((entry) => entry.id === playerId);
  if (!player) {
    throw new Error("Player not found");
  }
  return player;
}

function getSessionView(session, playerId) {
  const player = playerId ? session.players.find((entry) => entry.id === playerId) : null;
  const round = session.round;
  const publicRound = round
    ? {
        id: round.id,
        status: round.status,
        questionReaderId: round.questionReaderId,
        questionReaderName:
          session.players.find((entry) => entry.id === round.questionReaderId)?.name || null,
        numberRange: round.numberRange,
        confirmedCount: Object.keys(round.numberSelections).length,
        totalPlayers: session.players.length,
        revealedQuestionPlayerId: round.revealedQuestionPlayerId,
        spyId: player && player.id === round.spyId ? player.id : null,
        myRole: player ? round.roles[player.id] : null,
        myQuestion:
          player && round.roles[player.id] === "civilian" ? round.question : null,
        myNumber: player ? round.numberSelections[player.id] || null : null,
        shouldRevealQuestion:
          player &&
          round.roles[player.id] === "civilian" &&
          round.revealedQuestionPlayerId === player.id,
        numbers: session.players.map((entry) => ({
          playerId: entry.id,
          name: entry.name,
          number: round.numberSelections[entry.id] || null,
        })),
      }
    : null;

  return {
    code: session.code,
    createdAt: session.createdAt,
    hostId: session.hostId,
    settings: {
      numberMin: session.settings.numberMin,
      numberMax: session.settings.numberMax,
    },
    questionArchive: session.questionArchive,
    me: player
      ? {
          id: player.id,
          name: player.name,
          isHost: player.id === session.hostId,
        }
      : null,
    players: session.players.map((entry) => ({
      id: entry.id,
      name: entry.name,
      isHost: entry.id === session.hostId,
      isConnected: entry.isConnected,
    })),
    round: publicRound,
  };
}

function broadcast(session) {
  for (const client of session.streamClients) {
    const payload = `data: ${JSON.stringify(getSessionView(session, client.playerId))}\n\n`;
    client.res.write(payload);
  }
}

function createSession(hostName) {
  const hostId = createId(8);
  const session = {
    code: createCode(),
    createdAt: new Date().toISOString(),
    hostId,
    players: [
      {
        id: hostId,
        name: hostName,
        isConnected: true,
      },
    ],
    questionArchive: [
      "Какой навык ты хотел(а) бы прокачать за ближайший год?",
      "Какой момент в поездке делает её по-настоящему удачной?",
      "Что важнее для хорошей команды: скорость или доверие?",
      "Какая мелочь в доме сильнее всего добавляет уюта?",
      "Какой фильм удобно пересматривать снова и снова?",
    ],
    settings: {
      numberMin: DEFAULT_NUMBER_MIN,
      numberMax: DEFAULT_NUMBER_MAX,
    },
    round: null,
    streamClients: [],
  };
  sessions.set(session.code, session);
  return session;
}

function shuffle(array) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function startRound(session) {
  if (session.players.length < 3) {
    throw new Error("At least 3 players are required");
  }
  if (!session.questionArchive.length) {
    throw new Error("Question archive is empty");
  }

  const players = shuffle(session.players);
  const spy = players[0];
  const civilians = players.slice(1);
  const questionReader = civilians[Math.floor(Math.random() * civilians.length)];
  const question = session.questionArchive[Math.floor(Math.random() * session.questionArchive.length)];
  const roles = Object.fromEntries(
    session.players.map((player) => [player.id, player.id === spy.id ? "spy" : "civilian"])
  );

  session.round = {
    id: createId(6),
    status: "active",
    spyId: spy.id,
    question,
    questionReaderId: questionReader.id,
    revealedQuestionPlayerId: null,
    roles,
    numberRange: {
      min: session.settings.numberMin,
      max: session.settings.numberMax,
    },
    numberSelections: {},
  };
}

function setQuestions(session, questions) {
  const cleaned = Array.from(
    new Set(
      questions
        .map((item) => String(item || "").trim())
        .filter(Boolean)
        .slice(0, 200)
    )
  );
  if (!cleaned.length) {
    throw new Error("Add at least one question");
  }
  session.questionArchive = cleaned;
}

function setRange(session, min, max) {
  const nextMin = Number(min);
  const nextMax = Number(max);
  if (!Number.isInteger(nextMin) || !Number.isInteger(nextMax) || nextMax <= nextMin) {
    throw new Error("Invalid number range");
  }
  session.settings.numberMin = nextMin;
  session.settings.numberMax = nextMax;
}

function submitNumber(session, playerId, value) {
  if (!session.round || session.round.status !== "active") {
    throw new Error("Round is not active");
  }
  const number = Number(value);
  const { min, max } = session.round.numberRange;
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error("Number is out of range");
  }

  session.round.numberSelections[playerId] = number;

  if (
    session.round.questionReaderId === playerId &&
    !session.round.revealedQuestionPlayerId &&
    session.round.roles[playerId] === "civilian"
  ) {
    session.round.revealedQuestionPlayerId = playerId;
  }
}

function routeApi(req, res, url) {
  const segments = url.pathname.split("/").filter(Boolean);

  if (req.method === "POST" && url.pathname === "/api/sessions") {
    readBody(req)
      .then((body) => {
        const hostName = normalizeName(body.name) || "Host";
        const session = createSession(hostName);
        sendJson(res, 201, {
          code: session.code,
          playerId: session.hostId,
          state: getSessionView(session, session.hostId),
        });
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === "POST" && segments[0] === "api" && segments[1] === "sessions" && segments[3] === "join") {
    readBody(req)
      .then((body) => {
        const session = ensureSession(String(segments[2]).toUpperCase());
        if (session.players.length >= MAX_PLAYERS) {
          throw new Error("Session is full");
        }
        const name = normalizeName(body.name) || `Player ${session.players.length + 1}`;
        const playerId = createId(8);
        session.players.push({
          id: playerId,
          name,
          isConnected: true,
        });
        broadcast(session);
        sendJson(res, 201, {
          code: session.code,
          playerId,
          state: getSessionView(session, playerId),
        });
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === "GET" && segments[0] === "api" && segments[1] === "sessions" && segments[3] === "state") {
    try {
      const session = ensureSession(String(segments[2]).toUpperCase());
      const playerId = String(url.searchParams.get("playerId") || "");
      sendJson(res, 200, getSessionView(session, playerId));
    } catch (error) {
      sendJson(res, 404, { error: error.message });
    }
    return true;
  }

  if (req.method === "GET" && segments[0] === "api" && segments[1] === "sessions" && segments[3] === "events") {
    try {
      const session = ensureSession(String(segments[2]).toUpperCase());
      const playerId = String(url.searchParams.get("playerId") || "");
      if (playerId) {
        ensurePlayer(session, playerId).isConnected = true;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify(getSessionView(session, playerId))}\n\n`);

      const client = { res, playerId };
      session.streamClients.push(client);

      req.on("close", () => {
        session.streamClients = session.streamClients.filter((entry) => entry !== client);
        if (playerId) {
          const player = session.players.find((entry) => entry.id === playerId);
          if (player) {
            player.isConnected = false;
            broadcast(session);
          }
        }
      });
    } catch (error) {
      sendJson(res, 404, { error: error.message });
    }
    return true;
  }

  if (req.method === "POST" && segments[0] === "api" && segments[1] === "sessions" && segments[3] === "questions") {
    readBody(req)
      .then((body) => {
        const session = ensureSession(String(segments[2]).toUpperCase());
        const player = ensurePlayer(session, String(body.playerId || ""));
        if (player.id !== session.hostId) {
          throw new Error("Only the host can update questions");
        }
        setQuestions(session, Array.isArray(body.questions) ? body.questions : []);
        broadcast(session);
        sendJson(res, 200, getSessionView(session, player.id));
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === "POST" && segments[0] === "api" && segments[1] === "sessions" && segments[3] === "settings") {
    readBody(req)
      .then((body) => {
        const session = ensureSession(String(segments[2]).toUpperCase());
        const player = ensurePlayer(session, String(body.playerId || ""));
        if (player.id !== session.hostId) {
          throw new Error("Only the host can change settings");
        }
        setRange(session, body.numberMin, body.numberMax);
        broadcast(session);
        sendJson(res, 200, getSessionView(session, player.id));
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === "POST" && segments[0] === "api" && segments[1] === "sessions" && segments[3] === "rounds") {
    readBody(req)
      .then((body) => {
        const session = ensureSession(String(segments[2]).toUpperCase());
        const player = ensurePlayer(session, String(body.playerId || ""));
        if (player.id !== session.hostId) {
          throw new Error("Only the host can start a round");
        }
        startRound(session);
        broadcast(session);
        sendJson(res, 201, getSessionView(session, player.id));
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === "POST" && segments[0] === "api" && segments[1] === "sessions" && segments[3] === "number") {
    readBody(req)
      .then((body) => {
        const session = ensureSession(String(segments[2]).toUpperCase());
        const player = ensurePlayer(session, String(body.playerId || ""));
        submitNumber(session, player.id, body.number);
        broadcast(session);
        sendJson(res, 200, getSessionView(session, player.id));
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  return false;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname.startsWith("/api/")) {
    if (!routeApi(req, res, url)) {
      sendJson(res, 404, { error: "Route not found" });
    }
    return;
  }

  const filePath =
    url.pathname === "/"
      ? path.join(PUBLIC_DIR, "index.html")
      : path.join(PUBLIC_DIR, url.pathname.replace(/^\//, ""));

  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  sendFile(res, filePath);
});

server.listen(PORT, () => {
  console.log(`Spy game server is running on http://localhost:${PORT}`);
});
