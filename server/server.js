// server/server.js
// Full-featured server: rooms, lobby, word choice, progressive hint, persistent scores.
const express = require("express");
const path = require("path");
const fs = require("fs");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { /* default */ });

const PORT = process.env.PORT || 5000;
const WORDS_FILE = path.join(__dirname, "words.json");
const SCORES_FILE = path.join(__dirname, "scores.json");

// Load words
let WORDS = [];
try {
  WORDS = JSON.parse(fs.readFileSync(WORDS_FILE, "utf8"));
} catch (e) {
  console.warn("Could not load words.json — using fallback list.");
  WORDS = ["apple","cat","dog","house","tree","car","phone","guitar","pizza","sun","book","bicycle","mountain","river","camera"];
}

// Load persisted scores
let persistedScores = {};
try {
  if (fs.existsSync(SCORES_FILE)) {
    persistedScores = JSON.parse(fs.readFileSync(SCORES_FILE, "utf8") || "{}");
  }
} catch (e) {
  console.warn("Could not read scores.json:", e);
  persistedScores = {};
}

// helper to save scores
function saveScores() {
  try {
    fs.writeFileSync(SCORES_FILE, JSON.stringify(persistedScores, null, 2));
  } catch (e) {
    console.error("Failed to write scores.json", e);
  }
}

// In-memory rooms
// rooms[roomId] = {
//   players: [{id,name,score}], drawerIndex, nextWord (opt), roundActive,
//   currentWord, timer:{remaining,intervalId,hintIntervalId}, roundNumber, choosing (bool), wordChoices:[..]
// }
const rooms = {};

// Helper: get active rooms summary for lobby
function activeRoomsSummary() {
  return Object.keys(rooms).map(roomId => ({
    roomId,
    players: rooms[roomId].players.length,
    roundActive: !!rooms[roomId].roundActive,
    roundNumber: rooms[roomId].roundNumber || 0
  }));
}

function ensureRoom(roomId) {
  if (!rooms[roomId]) {
    rooms[roomId] = {
      players: [],
      drawerIndex: -1,
      nextWord: null,
      currentWord: null,
      roundActive: false,
      timer: null,
      roundNumber: 0,
      choosing: false,
      wordChoices: []
    };
  }
  return rooms[roomId];
}

function broadcastPlayers(roomId) {
  const r = rooms[roomId];
  if (!r) return;
  io.to(roomId).emit("players", r.players.map(p => ({ id: p.id, name: p.name, score: p.score })));
  // update lobby summary to all
  io.emit("lobbyRooms", activeRoomsSummary());
}

function pickRandomWord() {
  return WORDS[Math.floor(Math.random() * WORDS.length)];
}

// Provide 3 distinct choices
function pickThreeWords() {
  const choices = new Set();
  while (choices.size < 3) {
    choices.add(pickRandomWord());
    if (choices.size >= WORDS.length) break;
  }
  return Array.from(choices);
}

function startHintInterval(roomId, revealEverySec = 8) {
  const r = rooms[roomId];
  if (!r || !r.currentWord) return;
  // Build hint array: underscores for letters, keep spaces as spaces
  const word = r.currentWord;
  let revealed = Array.from(word).map(ch => (ch === " " ? " " : "_"));
  // emit initial hint
  io.to(roomId).emit("wordHint", revealed.join(" "));
  // pick unrevealed positions sequence
  const positions = [];
  for (let i = 0; i < word.length; i++) if (word[i] !== " ") positions.push(i);
  // shuffle
  for (let i = positions.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [positions[i], positions[j]] = [positions[j], positions[i]];
  }
  let posIndex = 0;
  // reveal one letter every revealEverySec seconds
  r.timer.hintIntervalId = setInterval(() => {
    if (posIndex >= positions.length) {
      clearInterval(r.timer.hintIntervalId);
      r.timer.hintIntervalId = null;
      return;
    }
    const p = positions[posIndex++];
    revealed[p] = word[p];
    io.to(roomId).emit("wordHint", revealed.join(" "));
  }, revealEverySec * 1000);
}

function startRound(roomId, providedWord = null, duration = 60) {
  const r = ensureRoom(roomId);
  if (r.roundActive || r.players.length === 0) return;
  r.roundNumber = (r.roundNumber || 0) + 1;
  // choose drawer (round-robin)
  r.drawerIndex = (r.drawerIndex + 1) % r.players.length;
  const drawer = r.players[r.drawerIndex];

  // We will present 3 choices to the drawer, allow the drawer to pick.
  // If a providedWord exists (set by someone), prefer that as one choice
  r.wordChoices = pickThreeWords();
  if (providedWord && !r.wordChoices.includes(providedWord)) {
    r.wordChoices[0] = providedWord;
  }

  r.choosing = true;
  r.roundActive = false; // will be active after drawer picks
  io.to(roomId).emit("roundChoice", {
    drawerId: drawer.id,
    drawerName: drawer.name,
    roundNumber: r.roundNumber,
    choices: r.wordChoices
  });
  // privately send choices to drawer (just in case)
  io.to(drawer.id).emit("chooseWord", { choices: r.wordChoices });
}

// finalize chosen word by drawer
function finalizeChoice(roomId, word, duration = 60) {
  const r = rooms[roomId];
  if (!r) return;
  r.currentWord = word;
  r.choosing = false;
  r.roundActive = true;
  r.timer = { remaining: duration, intervalId: null, hintIntervalId: null };
  // notify
  io.to(roomId).emit("roundStarted", {
    drawerId: r.players[r.drawerIndex].id,
    drawerName: r.players[r.drawerIndex].name,
    roundNumber: r.roundNumber,
    wordLength: word.length
  });
  // private reveal
  const drawerId = r.players[r.drawerIndex].id;
  io.to(drawerId).emit("yourWord", { word });

  // start progressive hint
  startHintInterval(roomId, 10); // reveal letter every 10 seconds

  // start timer countdown
  io.to(roomId).emit("timer", { remaining: r.timer.remaining });
  r.timer.intervalId = setInterval(() => {
    r.timer.remaining -= 1;
    if (r.timer.remaining <= 0) {
      // times up
      clearInterval(r.timer.intervalId);
      if (r.timer.hintIntervalId) { clearInterval(r.timer.hintIntervalId); r.timer.hintIntervalId = null; }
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
  guesser.score = (guesser.score || 0) + 10;
  drawer.score = (drawer.score || 0) + 5;
  // persist by player name
  persistedScores[guesser.name] = (persistedScores[guesser.name] || 0) + 10;
  persistedScores[drawer.name] = (persistedScores[drawer.name] || 0) + 5;
  saveScores();
  broadcastPlayers(roomId);
}

function endRound(roomId, reason = "finished") {
  const r = rooms[roomId];
  if (!r) return;
  r.roundActive = false;
  const revealed = r.currentWord;
  r.currentWord = null;
  // stop timers
  if (r.timer) {
    if (r.timer.intervalId) clearInterval(r.timer.intervalId);
    if (r.timer.hintIntervalId) clearInterval(r.timer.hintIntervalId);
    r.timer = null;
  }
  io.to(roomId).emit("roundEnded", { word: revealed, reason });
  // auto-advance next round after short delay
  setTimeout(() => {
    // auto-start next round if still players
    if (r.players.length > 0) {
      startRound(roomId, null, 60);
    }
  }, 4000);
}

// Express routes
app.use(express.static(path.join(__dirname, "..", "public")));

// Lobby endpoint: active rooms summary
app.get("/api/rooms", (req, res) => {
  res.json(activeRoomsSummary());
});

// Socket.IO handlers
io.on("connection", socket => {
  console.log("conn", socket.id);

  socket.on("lobby", () => {
    socket.emit("lobbyRooms", activeRoomsSummary());
  });

  socket.on("joinRoom", ({ name, room }) => {
    if (!name || !room) return;
    socket.join(room);
    socket.data = { name, room };

    const r = ensureRoom(room);
    // if new player, add
    if (!r.players.find(p => p.id === socket.id)) {
      const stored = persistedScores[name] || 0;
      r.players.push({ id: socket.id, name, score: stored });
    }

    io.to(room).emit("systemMessage", `${name} joined the room.`);
    broadcastPlayers(room);
  });

  // drawer will receive 'chooseWord' when roundChoice emitted; drawer responds with 'finishChoice'
  socket.on("finishChoice", ({ room, word }) => {
    const r = rooms[room];
    if (!r) return;
    // only drawer can finalize
    const drawer = r.players[r.drawerIndex];
    if (!drawer || drawer.id !== socket.id) return;
    finalizeChoice(room, word, 60);
  });

  socket.on("chatMessage", ({ room, text }) => {
    const name = socket.data?.name || "Unknown";
    const r = rooms[room];
    if (!r) return;
    // guess validation
    if (r.roundActive && r.currentWord) {
      if (String(text).trim().toLowerCase() === String(r.currentWord).trim().toLowerCase()) {
        // correct
        io.to(room).emit("systemMessage", `${name} guessed the word!`);
        io.to(room).emit("correctGuess", { name, word: r.currentWord });
        awardPoints(room, socket.id);
        endRound(room, "guessed");
        return;
      }
    }
    io.to(room).emit("chatMessage", { name, text });
  });

  socket.on("setWordNext", ({ room, word }) => {
    const name = socket.data?.name;
    const r = ensureRoom(room);
    if (!r) return;
    r.nextWord = word.trim();
    io.to(room).emit("systemMessage", `${name} set a word for the next round.`);
  });

  socket.on("startRound", ({ room }) => {
    const r = ensureRoom(room);
    if (!r) return;
    if (r.roundActive || r.choosing) {
      socket.emit("systemMessage", "Round already active or choosing in progress.");
      return;
    }
    // if nextWord exists use it among choices
    startRound(room, r.nextWord || null, 60);
    r.nextWord = null;
  });

  socket.on("drawing", (data) => {
    // data: { room, from:{x,y}, to:{x,y}, color, size }
    const room = socket.data?.room;
    if (!room) return;
    const r = rooms[room];
    if (!r) return;
    const drawer = r.players[r.drawerIndex];
    if (!r.roundActive || !drawer || drawer.id !== socket.id) return; // only drawer
    socket.to(room).emit("drawing", data);
  });

  socket.on("clearCanvas", ({ room }) => {
    io.to(room).emit("clearCanvas");
  });

  socket.on("leaveRoom", () => {
    const room = socket.data?.room;
    const name = socket.data?.name;
    if (!room) return;
    const r = rooms[room];
    if (!r) return;
    r.players = r.players.filter(p => p.id !== socket.id);
    io.to(room).emit("systemMessage", `${name} left`);
    broadcastPlayers(room);
    if (r.players.length === 0) {
      // cleanup
      if (r.timer && r.timer.intervalId) clearInterval(r.timer.intervalId);
      if (r.timer && r.timer.hintIntervalId) clearInterval(r.timer.hintIntervalId);
      delete rooms[room];
      io.emit("lobbyRooms", activeRoomsSummary());
    }
    socket.leave(room);
  });

  socket.on("disconnect", () => {
    const room = socket.data?.room;
    const name = socket.data?.name;
    if (room && rooms[room]) {
      const r = rooms[room];
      r.players = r.players.filter(p => p.id !== socket.id);
      io.to(room).emit("systemMessage", `${name} disconnected`);
      broadcastPlayers(room);
      if (r.players.length === 0) {
        if (r.timer && r.timer.intervalId) clearInterval(r.timer.intervalId);
        if (r.timer && r.timer.hintIntervalId) clearInterval(r.timer.hintIntervalId);
        delete rooms[room];
        io.emit("lobbyRooms", activeRoomsSummary());
      } else {
        if (r.drawerIndex >= r.players.length) r.drawerIndex = r.players.length - 1;
      }
    }
  });
});

server.listen(PORT, () => console.log(`Server running on :${PORT}`));
