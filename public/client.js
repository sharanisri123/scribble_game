// client.js - client logic for drawing game
const socket = io();

const params = new URLSearchParams(window.location.search);
const name = params.get("name") || prompt("Enter your name");
const room = params.get("room") || prompt("Enter room");

document.getElementById("roomMeta").innerText = `Room: ${room} — You: ${name}`;

socket.emit("joinRoom", { name, room });

// UI elements
const colorPicker = document.getElementById("colorPicker");
const sizeRange = document.getElementById("sizeRange");
const eraserBtn = document.getElementById("eraserBtn");
const clearBtn = document.getElementById("clearBtn");
const setWordInput = document.getElementById("setWordInput");
const setWordBtn = document.getElementById("setWordBtn");
const startRoundBtn = document.getElementById("startRoundBtn");
const timerDisplay = document.getElementById("timerDisplay");

const playersList = document.getElementById("playersList");
const playerCount = document.getElementById("playerCount");
const messagesEl = document.getElementById("messages");
const chatForm = document.getElementById("chatForm");
const chatInput = document.getElementById("chatInput");

const wordHintEl = document.getElementById("wordHint");
const roundNumEl = document.getElementById("roundNumber");

// modal
const wordModal = document.getElementById("wordModal");
const modalWord = document.getElementById("modalWord");
const closeModalBtn = document.getElementById("closeModalBtn");

// canvas
const canvas = document.getElementById("board");
const ctx = canvas.getContext("2d");
let drawingEnabled = false; // only drawer when round active
let isDrawing = false;
let lastX = 0, lastY = 0;
let brushColor = colorPicker.value;
let brushSize = parseInt(sizeRange.value, 10);

// sounds
const beep = document.getElementById("beep");
const success = document.getElementById("success");
function playBeep(){ try{ beep.currentTime=0; beep.play(); }catch(e){} }
function playSuccess(){ try{ success.currentTime=0; success.play(); }catch(e){} }

// resize canvas to container width and fixed height
function resizeCanvas() {
  const wrap = document.querySelector(".canvas-wrap");
  const w = wrap.clientWidth;
  const h = 520;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.floor(w * ratio);
  canvas.height = Math.floor(h * ratio);
  canvas.style.height = h + "px";
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.lineCap = "round";
}
resizeCanvas();
window.addEventListener("resize", resizeCanvas);

// helpers
function addMessage(who, text, sys = false){
  const d = document.createElement("div");
  d.className = "msg";
  d.innerHTML = `<strong style="color:${sys? '#9aa6c1':'#fff'}">${who}:</strong> ${escapeHtml(text)}`;
  messagesEl.appendChild(d);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}
function escapeHtml(s){ return String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;"); }

// socket listeners
socket.on("systemMessage", txt => addMessage("System", txt, true));
socket.on("chatMessage", ({ name: who, text }) => addMessage(who, text, false));
socket.on("playerList", players => {
  playersList.innerHTML = "";
  players.forEach(p => {
    const li = document.createElement("li");
    li.innerHTML = `<span>${escapeHtml(p.name)}</span><span>${p.score||0} pts</span>`;
    playersList.appendChild(li);
  });
  playerCount.textContent = players.length;
});
socket.on("roundStarted", ({ drawerId, drawerName, roundNumber, wordLength }) => {
  addMessage("System", `Round ${roundNumber} started. Drawer: ${drawerName}`, true);
  roundNumEl.textContent = roundNumber;
  wordHintEl.textContent = "_ ".repeat(wordLength).trim();
  // if you are drawer, you'll receive 'yourWord' next
  drawingEnabled = false;
});
socket.on("yourWord", ({ word }) => {
  // show private modal
  modalWord.innerText = word;
  wordModal.classList.remove("hidden");
  drawingEnabled = true;
  addMessage("System", "You are the drawer. Your word is shown privately.", true);
});
socket.on("wordHint", hint => {
  wordHintEl.textContent = hint;
});
socket.on("timer", ({ remaining }) => {
  timerDisplay.textContent = remaining;
  if (remaining <= 10) playBeep();
});
socket.on("correctGuess", ({ name: who, word }) => {
  addMessage("System", `${who} guessed correctly! Word: ${word}`, true);
  playSuccess();
});
socket.on("roundEnded", ({ word, reason }) => {
  addMessage("System", `Round ended (${reason}). Word was: ${word}`, true);
  drawingEnabled = false;
});
socket.on("scoreUpdate", players => {
  playersList.innerHTML = "";
  players.forEach(p => {
    const li = document.createElement("li");
    li.innerHTML = `<span>${escapeHtml(p.name)}</span><span>${p.score||0} pts</span>`;
    playersList.appendChild(li);
  });
});
socket.on("drawing", (data) => {
  // render incoming stroke
  const { from, to, color, size } = data;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.strokeStyle = color || "#000";
  ctx.lineWidth = size || 3;
  ctx.stroke();
});
socket.on("clearCanvas", () => {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
});

// UI events
closeModalBtn.addEventListener("click", () => {
  wordModal.classList.add("hidden");
});

colorPicker.addEventListener("input", () => { brushColor = colorPicker.value; });
sizeRange.addEventListener("input", () => { brushSize = parseInt(sizeRange.value, 10); });
eraserBtn.addEventListener("click", () => { brushColor = "#ffffff"; });
clearBtn.addEventListener("click", () => {
  ctx.clearRect(0,0,canvas.width,canvas.height);
  socket.emit("clearCanvas");
});
setWordBtn.addEventListener("click", () => {
  const w = setWordInput.value.trim();
  if (!w) return alert("Enter a word");
  socket.emit("setWord", { word: w });
  addMessage("You", `Set word for next round.`);
  setWordInput.value = "";
});
startRoundBtn.addEventListener("click", () => {
  socket.emit("startRound", { duration: 60 });
});

// chat form
chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const txt = chatInput.value.trim();
  if (!txt) return;
  socket.emit("chatMessage", { text: txt });
  addMessage("You", txt);
  chatInput.value = "";
});

// drawing (smooth) - only when drawingEnabled true and only for the drawer
canvas.addEventListener("pointerdown", (e) => {
  if (!drawingEnabled) { addMessage("System", "You are not the drawer right now.", true); return; }
  isDrawing = true;
  const rect = canvas.getBoundingClientRect();
  lastX = e.clientX - rect.left;
  lastY = e.clientY - rect.top;
});
canvas.addEventListener("pointerup", () => { isDrawing = false; });
canvas.addEventListener("pointerleave", () => { isDrawing = false; });

canvas.addEventListener("pointermove", (e) => {
  if (!isDrawing) return;
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  ctx.beginPath();
  ctx.moveTo(lastX, lastY);
  ctx.lineTo(x, y);
  ctx.strokeStyle = brushColor;
  ctx.lineWidth = brushSize;
  ctx.lineCap = "round";
  ctx.stroke();

  // emit drawing segment
  socket.emit("drawing", { room, from: { x: lastX, y: lastY }, to: { x, y }, color: brushColor, size: brushSize });

  lastX = x; lastY = y;
});

// small welcome
addMessage("System", `Welcome ${name}. Joined ${room}.`);
