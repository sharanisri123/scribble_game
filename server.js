// server.js
const express = require("express");
const path = require("path");
const fs = require("fs");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const PORT = process.env.PORT || 5000;
const DATA_FILE = path.join(__dirname, "scores.json");
const WORDS_FILE = path.join(__dirname, "words.json");

// Load persisted scores (or initialize)
let persistedScores = {};
try {
  if (fs.existsSync(DATA_FILE)) {
    persistedScores = JSON.parse(fs.readFileSync(DATA_FILE, "utf8") || "{}");
  }
} catch (e) {
  console.error("Could not load scores.json", e);
}

// Load words list
//let WORDS = ["apple","ball","cat","dog","house","tree","car","phone","guitar","pizza"];
try {
  if (fs.existsSync(WORDS_FILE)) {
    const w = JSON.parse(fs.readFileSync(WORDS_FILE, "utf8"));
    // accept array or object categories
    if (Array.isArray(w)) WORDS = w;
    else {
      WORDS = Object.values(w).flat();
    }
  }
} catch (e) {
  console.warn("words.json not found or invalid, using default small list.");
}

function saveScores() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(persistedScores, null, 2));
  } catch (e) {
    console.error("Error saving scores:", e);
  }
}

// In-memory rooms structure
const rooms = {}; // { roomId: { players: [{id,name,score}], drawerIndex, currentWord, nextWord, roundActive, timer:{remaining,intervalId}, roundNumber } }

function ensureRoom(roomId) {
  if (!rooms[roomId]) {
    rooms[roomId] = {
      players: [],
      drawerIndex: -1,
      currentWord: null,
      nextWord: null,
      roundActive: false,
      timer: null,
      roundNumber: 0
    };
  }
  return rooms[roomId];
}

function broadcastPlayers(roomId) {
  const r = rooms[roomId];
  if (!r) return;
  io.to(roomId).emit("players", r.players.map(p => ({ id: p.id, name: p.name, score: p.score })));
}

function pickWord() {
  return WORDS[Math.floor(Math.random() * WORDS.length)];
}

function startRound(roomId, providedWord=null, duration=60) {
  const r = ensureRoom(roomId);
  if (r.roundActive || r.players.length === 0) return;

  r.drawerIndex = (r.drawerIndex + 1) % r.players.length;
  const drawer = r.players[r.drawerIndex];
  const chosen = (providedWord && providedWord.trim().length>0) ? providedWord.trim() : pickWord();

  r.currentWord = chosen;
  r.roundActive = true;
  r.roundNumber += 1;
  r.timer = { remaining: duration, intervalId: null };

  // notify participants
  io.to(roomId).emit("roundStarted", {
    drawerId: drawer.id,
    drawerName: drawer.name,
    roundNumber: r.roundNumber,
    wordLength: chosen.length
  });

  // private to drawer
  io.to(drawer.id).emit("yourWord", { word: chosen });

  // send hint to everyone
  io.to(roomId).emit("wordHint", "_ ".repeat(chosen.length).trim());

  // timer
  io.to(roomId).emit("timer", { remaining: r.timer.remaining });
  r.timer.intervalId = setInterval(() => {
    r.timer.remaining -= 1;
    if (r.timer.remaining <= 0) {
      clearInterval(r.timer.intervalId);
      r.timer.intervalId = null;
      endRound(roomId, "timeout");
      return;
    }
    io.to(roomId).emit("timer", { remaining: r.timer.remaining });
  }, 1000);
}

function awardPoints(roomId, guesserId) {
  const r = rooms[roomId];
  if (!r) return;
  const guesser = r.players.find(p => p.id === guesserId);
  const drawer = r.players[r.drawerIndex];
  if (!guesser || !drawer) return;

  guesser.score = (guesser.score||0) + 10;
  drawer.score = (drawer.score||0) + 5;

  // persist by name
  persistedScores[guesser.name] = (persistedScores[guesser.name]||0) + 10;
  persistedScores[drawer.name] = (persistedScores[drawer.name]||0) + 5;
  saveScores();

  io.to(roomId).emit("scoreUpdate", r.players.map(p => ({ name: p.name, score: p.score })));
}

function endRound(roomId, reason="finished") {
  const r = rooms[roomId];
  if (!r) return;
  r.roundActive = false;
  const revealed = r.currentWord;
  r.currentWord = null;
  if (r.timer && r.timer.intervalId) clearInterval(r.timer.intervalId);
  r.timer = null;

  io.to(roomId).emit("roundEnded", { word: revealed, reason });

  // after short delay auto-start next round if players >=1 (auto-advance)
  setTimeout(() => {
    if (r.players.length >= 1) {
      // start with no provided word (server chooses), 60s
      startRound(roomId, null, 60);
    }
  }, 4000);
}

io.on("connection", socket => {
  console.log("connect", socket.id);

  socket.on("join", ({ name, room }) => {
    if (!name || !room) return;
    socket.join(room);
    socket.data = { name, room };

    const r = ensureRoom(room);
    if (!r.players.find(p => p.id === socket.id)) {
      const stored = persistedScores[name] || 0;
      r.players.push({ id: socket.id, name, score: stored });
    }

    io.to(room).emit("system", `${name} joined`);
    broadcastPlayers(room);

    // If room not active and only one player, optionally start? We auto-start when someone clicks Start Round.
  });

  socket.on("chat", ({ text }) => {
    const room = socket.data?.room;
    const name = socket.data?.name || "Unknown";
    if (!room) return;
    const r = rooms[room];
    if (!r) return;

    // guess validation
    if (r.roundActive && r.currentWord) {
      if (String(text).trim().toLowerCase() === String(r.currentWord).trim().toLowerCase()) {
        io.to(room).emit("system", `${name} guessed the word!`);
        io.to(room).emit("correctGuess", { name, word: r.currentWord });

        awardPoints(room, socket.id);
        endRound(room, "guessed");
        return;
      }
    }

    io.to(room).emit("chat", { name, text });
  });

  socket.on("setWord", ({ word }) => {
    const room = socket.data?.room;
    const name = socket.data?.name;
    if (!room || !word) return;
    const r = ensureRoom(room);
    r.nextWord = word.trim();
    io.to(room).emit("system", `${name} set a word for next round.`);
  });

  socket.on("startRound", ({ duration = 60 }) => {
    const room = socket.data?.room;
    if (!room) return;
    const r = ensureRoom(room);
    if (r.roundActive) {
      socket.emit("system", "Round already active.");
      return;
    }
    const provided = r.nextWord || null;
    r.nextWord = null;
    startRound(room, provided, duration);
  });

  socket.on("drawing", (data) => {
    const room = socket.data?.room;
    if (!room) return;
    const r = rooms[room];
    if (!r) return;
    // allow draw only if round active and sender is drawer
    const drawer = r.players[r.drawerIndex];
    if (!r.roundActive || !drawer || drawer.id !== socket.id) return;
    socket.to(room).emit("drawing", data);
  });

  socket.on("clear", () => {
    const room = socket.data?.room;
    if (!room) return;
    io.to(room).emit("clear");
  });

  socket.on("disconnect", () => {
    const room = socket.data?.room;
    const name = socket.data?.name;
    if (room && rooms[room]) {
      const r = rooms[room];
      r.players = r.players.filter(p => p.id !== socket.id);
      io.to(room).emit("system", `${name} left`);
      broadcastPlayers(room);
      if (r.players.length === 0) {
        if (r.timer && r.timer.intervalId) clearInterval(r.timer.intervalId);
        delete rooms[room];
      } else {
        if (r.drawerIndex >= r.players.length) r.drawerIndex = r.players.length - 1;
      }
    }
    console.log("disconnect", socket.id);
  });
});

app.use(express.static(path.join(__dirname, "public")));

server.listen(PORT, () => console.log(`Server listening ${PORT}`));


