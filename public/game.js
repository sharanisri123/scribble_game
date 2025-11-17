// public/game.js
const socket = io();

// parse params (for room page)
const params = new URLSearchParams(location.search);
const name = params.get('name') || null;
const room = params.get('room') || null;

// If we are on room page, init socket listeners for gameplay
if (document.getElementById('board')) {
  initRoom();
} else {
  // lobby page polls /api/rooms (index.html fetches itself)
  // nothing else needed client-side here
}

function initRoom(){
  // UI refs
  const messagesEl = document.getElementById('messages');
  const chatForm = document.getElementById('chatForm');
  const chatInput = document.getElementById('chatInput');

  const playersList = document.getElementById('playersList');
  const playerCount = document.getElementById('playerCount');

  const board = document.getElementById('board');
  const ctx = board.getContext('2d');
  const colorPicker = document.getElementById('colorPicker');
  const sizeRange = document.getElementById('sizeRange');
  const eraserBtn = document.getElementById('eraserBtn');
  const clearBtn = document.getElementById('clearBtn');
  const setWord = document.getElementById('setWord');
  const setWordBtn = document.getElementById('setWordBtn');
  const startRoundBtn = document.getElementById('startRoundBtn');
  const timerEl = document.getElementById('timer');
  const hintText = document.getElementById('hintText');
  const roundNum = document.getElementById('roundNum');
  const roomInfo = document.getElementById('roomInfo');

  const choiceModal = document.getElementById('choiceModal');
  const choicesContainer = document.getElementById('choices');
  const wordModal = document.getElementById('wordModal');
  const modalWord = document.getElementById('modalWord');
  const closeModal = document.getElementById('closeModal');

  roomInfo.innerText = `${room} • ${name}`;

  // join
  socket.emit('joinRoom', { name, room });

  // helpers
  function addMsg(html){
    const p = document.createElement('p'); p.innerHTML = html;
    messagesEl.appendChild(p); messagesEl.scrollTop = messagesEl.scrollHeight;
  }
  function escapeHtml(s){ return String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'); }
  function updatePlayers(list){
    playersList.innerHTML = '';
    list.forEach(p => {
      const li = document.createElement('li');
      li.innerHTML = `<span>${escapeHtml(p.name)}</span><span>${p.score||0} pts</span>`;
      playersList.appendChild(li);
    });
    playerCount.innerText = list.length;
  }

  // socket events
  socket.on('systemMessage', txt => addMsg(`<em>${escapeHtml(txt)}</em>`));
  socket.on('chatMessage', ({ name: who, text }) => addMsg(`<b>${escapeHtml(who)}:</b> ${escapeHtml(text)}`));
  socket.on('players', list => updatePlayers(list));
  socket.on('roundChoice', ({ drawerId, drawerName, roundNumber, choices }) => {
    addMsg(`<em>Round ${roundNumber} — drawer: ${escapeHtml(drawerName)} — awaiting choice</em>`);
    roundNum.innerText = roundNumber;
    // only drawer will see a choiceModal via 'chooseWord' on that socket
  });
  socket.on('chooseWord', ({ choices }) => {
    // show 3 choices for drawer to pick
    choicesContainer.innerHTML = '';
    choices.forEach(w => {
      const b = document.createElement('button');
      b.className = 'choice-btn';
      b.innerText = w;
      b.onclick = () => {
        socket.emit('finishChoice', { room, word: w });
        choiceModal.classList.add('hidden');
      };
      choicesContainer.appendChild(b);
    });
    choiceModal.classList.remove('hidden');
  });

  socket.on('roundStarted', ({ drawerId, drawerName, roundNumber, wordLength }) => {
    addMsg(`<em>Round ${roundNumber} started. Drawer: ${escapeHtml(drawerName)}</em>`);
    // clear canvas
    ctx.clearRect(0,0,board.width,board.height);
  });

  socket.on('yourWord', ({ word }) => {
    modalWord.innerText = word;
    wordModal.classList.remove('hidden');
  });

  socket.on('wordHint', hint => {
    hintText.innerText = hint;
  });

  socket.on('timer', ({ remaining }) => {
    timerEl.innerText = remaining;
    if (remaining <= 10) {
      // subtle flash
      timerEl.style.transform = 'scale(1.05)';
      setTimeout(()=>timerEl.style.transform = '', 250);
    }
  });

  socket.on('correctGuess', ({ name: who, word }) => {
    addMsg(`<strong style="color:green">${escapeHtml(who)} guessed correctly! Word: ${escapeHtml(word)}</strong>`);
  });

  socket.on('roundEnded', ({ word, reason }) => {
    addMsg(`<em>Round ended (${escapeHtml(reason)}). Word was: ${escapeHtml(word)}</em>`);
  });

  socket.on('drawing', (d) => {
    const { from, to, color, size } = d;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.strokeStyle = color || '#000';
    ctx.lineWidth = size || 4;
    ctx.lineCap = 'round';
    ctx.stroke();
  });

  socket.on('clearCanvas', () => ctx.clearRect(0,0,board.width,board.height));

  // UI handlers
  chatForm.addEventListener('submit', e => {
    e.preventDefault();
    const txt = chatInput.value.trim();
    if (!txt) return;
    socket.emit('chatMessage', { room, text: txt });
    addMsg(`<b>You:</b> ${escapeHtml(txt)}`);
    chatInput.value = '';
  });

  setWordBtn.addEventListener('click', () => {
    const w = setWord.value.trim();
    if (!w) return alert('Enter a word');
    socket.emit('setWordNext', { room, word: w });
    addMsg(`<em>You set the next word.</em>`);
    setWord.value = '';
  });

  startRoundBtn.addEventListener('click', () => {
    socket.emit('startRound', { room });
  });

  closeModal.addEventListener('click', () => {
    wordModal.classList.add('hidden');
  });

  // drawing: smooth segments; server will enforce drawer-only
  function fitCanvas(){
    const wrap = document.querySelector('.canvas-wrap');
    const w = wrap.clientWidth;
    const h = 520;
    const ratio = window.devicePixelRatio || 1;
    board.width = Math.floor(w * ratio);
    board.height = Math.floor(h * ratio);
    board.style.height = h + 'px';
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.lineCap = 'round';
  }
  fitCanvas();
  window.addEventListener('resize', fitCanvas);

  let drawing = false, last = { x:0, y:0 }, brushColor = colorPicker.value, brushSize = parseInt(sizeRange.value,10);
  colorPicker.addEventListener('input', () => brushColor = colorPicker.value);
  sizeRange.addEventListener('input', () => brushSize = parseInt(sizeRange.value,10));
  eraserBtn.addEventListener('click', () => brushColor = '#ffffff');
  clearBtn.addEventListener('click', () => { ctx.clearRect(0,0,board.width,board.height); socket.emit('clearCanvas', { room }); });

  board.addEventListener('pointerdown', (e) => {
    drawing = true;
    const r = board.getBoundingClientRect();
    last.x = e.clientX - r.left;
    last.y = e.clientY - r.top;
  });
  board.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const r = board.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(x, y);
    ctx.strokeStyle = brushColor;
    ctx.lineWidth = brushSize;
    ctx.stroke();
    // emit to server (server will forward only if you are drawer)
    socket.emit('drawing', { room, from: { x: last.x, y: last.y }, to: { x, y }, color: brushColor, size: brushSize });
    last.x = x; last.y = y;
  });
  board.addEventListener('pointerup', () => drawing = false);
  board.addEventListener('pointerleave', () => drawing = false);

  // small welcome
  addMsg(`<em>Welcome ${escapeHtml(name)} — room ${escapeHtml(room)}</em>`);
}
