const socket = io();
const $ = id => document.getElementById(id);

const UPI_ID = "shivang08x@okicici";
const BRAND_NAME = "BeatParty";

const AudioCtx = window.AudioContext || window.webkitAudioContext;
let audioCtx = null;
let gainNode = null;
let analyserNode = null;
let mediaDestNode = null;
let bgBridgeAudio = null;
let sourceNode = null;
let decodedBuffer = null;
let decodedTrackId = null;
let bufferStartCtxTime = 0;
let bufferStartOffset = 0;
let isBufferPlaying = false;
let loadController = null;

let currentState = null;
let roomCode = null;
let lastAppliedTrackId = null;
let lastScheduledAt = 0;
let lastIsPlaying = null;
let isSeeking = false;
let serverTimeOffset = 0;
let wakeLock = null;
let draggingOrb = false;

const ADJ = ["noble", "cosmic", "velvet", "neon", "solar", "chill", "lunar", "swift", "hyper", "silent"];
const NOUN = ["hyena", "falcon", "tiger", "panda", "wolf", "otter", "lynx", "phoenix", "fox", "koala"];

function randomUsername() {
  return `${ADJ[Math.floor(Math.random() * ADJ.length)]}-${NOUN[Math.floor(Math.random() * NOUN.length)]}`;
}

$("usernameInput").value = sessionStorage.getItem("beatpartyDisplayName") || randomUsername();
$("regenNameBtn").addEventListener("click", () => {
  $("usernameInput").value = randomUsername();
});

const otpBoxes = [...document.querySelectorAll(".otp-box")];
function getOtpCode() {
  return otpBoxes.map(b => b.value.trim()).join("").toUpperCase();
}
function setOtpCode(code) {
  const clean = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  otpBoxes.forEach((b, i) => { b.value = clean[i] || ""; });
}
otpBoxes.forEach((box, idx) => {
  box.addEventListener("input", e => {
    const val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    e.target.value = val.slice(-1);
    if (e.target.value && idx < 5) otpBoxes[idx + 1].focus();
  });
  box.addEventListener("keydown", e => {
    if (e.key === "Backspace" && !box.value && idx > 0) otpBoxes[idx - 1].focus();
    if (e.key === "Enter" && getOtpCode().length === 6) joinRoom();
  });
  box.addEventListener("paste", e => {
    e.preventDefault();
    const pasted = (e.clipboardData || window.clipboardData).getData("text");
    setOtpCode(pasted);
    const nextIdx = Math.min(5, pasted.trim().length);
    otpBoxes[nextIdx].focus();
  });
});

// UPI Support / Tip Jar Modal
function updateUpiPayment(amount) {
  const amtParam = amount ? `&am=${encodeURIComponent(amount)}` : "";
  const upiUri = `upi://pay?pa=${UPI_ID}&pn=${encodeURIComponent(BRAND_NAME)}${amtParam}&cu=INR&tn=${encodeURIComponent("Support BeatParty")}`;
  $("upiPayLink").href = upiUri;
  $("upiPayLink").textContent = amount ? `Pay ₹${amount} via UPI App` : "Open UPI App";
  $("upiQrImage").src = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(upiUri)}`;
}

function openSupportModal() {
  document.querySelectorAll(".amt-pill").forEach(b => b.classList.remove("active"));
  const first = document.querySelector('.amt-pill[data-amt="29"]');
  if (first) first.classList.add("active");
  updateUpiPayment("29");
  $("supportModal").classList.remove("hidden");
}

["supportBtn", "landingSupportBtn", "sessionSupportBtn"].forEach(id => {
  const el = $(id);
  if (el) el.addEventListener("click", openSupportModal);
});
$("closeSupportBtn").addEventListener("click", () => $("supportModal").classList.add("hidden"));
$("supportModal").addEventListener("click", e => {
  if (e.target === $("supportModal")) $("supportModal").classList.add("hidden");
});
document.querySelectorAll(".amt-pill").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".amt-pill").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    updateUpiPayment(btn.dataset.amt);
  });
});
$("copyUpiBtn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(UPI_ID); toast("UPI ID copied!"); }
  catch (_) { toast(`UPI ID: ${UPI_ID}`); }
});

// Local MP3 Upload
$("mp3UploadBtn").addEventListener("click", async () => {
  await ensureAudioContext(false);
  $("mp3Input").click();
});

$("mp3Input").addEventListener("change", async e => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) {
    return toast("File 12MB se chhoti honi chahiye.");
  }
  $("mp3UploadBtn").disabled = true;
  $("mp3UploadBtn").textContent = "Uploading…";
  $("searchMessage").textContent = `Uploading ${file.name}…`;

  try {
    const res = await fetch("/api/upload", {
      method: "POST",
      headers: { "Content-Type": file.type || "audio/mpeg" },
      body: file
    });
    const data = await res.json();
    if (!res.ok || !data.url) throw new Error(data.error || "Upload failed");

    const cleanTitle = file.name.replace(/\.[^/.]+$/, "");
    const track = {
      trackId: `local_${data.id}`,
      audioUrl: data.url,
      title: cleanTitle,
      artist: "Uploaded MP3",
      thumbnail: ""
    };
    socket.emit("music:playNow", track, r => {
      if (r?.ok) toast("Uploaded MP3 playing for everyone!");
    });
    $("searchMessage").textContent = `Uploaded: ${cleanTitle}`;
  } catch (err) {
    $("searchMessage").textContent = err.message;
    toast("MP3 upload fail ho gaya.");
  } finally {
    $("mp3UploadBtn").disabled = false;
    $("mp3UploadBtn").textContent = "📁 Upload MP3";
  }
});

function setupBackgroundBridge() {
  if (bgBridgeAudio || !audioCtx || !analyserNode) return;
  try {
    if (audioCtx.createMediaStreamDestination) {
      mediaDestNode = audioCtx.createMediaStreamDestination();
      analyserNode.connect(mediaDestNode);
      bgBridgeAudio = document.createElement("audio");
      bgBridgeAudio.setAttribute("playsinline", "");
      bgBridgeAudio.srcObject = mediaDestNode.stream;
      bgBridgeAudio.volume = 0.01;
    }
  } catch (_) {}
}

function playSilentUnlockTick() {
  if (!audioCtx) return;
  try {
    const buf = audioCtx.createBuffer(1, 220, audioCtx.sampleRate || 44100);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(audioCtx.destination);
    src.start(0);
  } catch (_) {}
}

async function ensureAudioContext(forceReschedule = false) {
  if (!audioCtx) {
    audioCtx = new AudioCtx();
    gainNode = audioCtx.createGain();
    analyserNode = audioCtx.createAnalyser();
    analyserNode.fftSize = 128;
    gainNode.connect(analyserNode);
    analyserNode.connect(audioCtx.destination);
    setupBackgroundBridge();
    applyVolume();
  }
  playSilentUnlockTick();
  if (bgBridgeAudio && bgBridgeAudio.paused) {
    bgBridgeAudio.play().catch(() => {});
  }
  if (audioCtx.state === "suspended" || audioCtx.state === "interrupted") {
    try {
      await audioCtx.resume();
      applyVolume();
      if (forceReschedule && decodedBuffer && currentState?.isPlaying) {
        scheduleBufferPlayback(currentState);
      }
    } catch (_) {}
  } else {
    applyVolume();
  }
}

function updateMediaSessionMetadata(track) {
  if (!("mediaSession" in navigator) || !track) return;
  try {
    const artwork = track.thumbnail
      ? [
          { src: track.thumbnail, sizes: "150x150", type: "image/jpeg" },
          { src: track.thumbnail, sizes: "500x500", type: "image/jpeg" }
        ]
      : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || "BeatParty Audio",
      artist: track.artist || "BeatParty Room",
      album: `Room #${roomCode || BRAND_NAME}`,
      artwork
    });

    navigator.mediaSession.setActionHandler("play", () => {
      ensureAudioContext(false);
      socket.emit("host:play");
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      socket.emit("host:pause");
    });
    navigator.mediaSession.setActionHandler("nexttrack", () => {
      ensureAudioContext(false);
      socket.emit("host:next");
    });
    navigator.mediaSession.setActionHandler("previoustrack", () => {
      ensureAudioContext(false);
      socket.emit("host:seek", 0);
    });
    navigator.mediaSession.setActionHandler("seekto", details => {
      if (details && typeof details.seekTime === "number") {
        ensureAudioContext(false);
        socket.emit("host:seek", Math.floor(details.seekTime));
      }
    });
    navigator.mediaSession.setActionHandler("seekforward", details => {
      const skip = details?.seekOffset || 10;
      const target = Math.min(decodedBuffer?.duration || 300, getCurrentPlaybackPos() + skip);
      socket.emit("host:seek", Math.floor(target));
    });
    navigator.mediaSession.setActionHandler("seekbackward", details => {
      const skip = details?.seekOffset || 10;
      const target = Math.max(0, getCurrentPlaybackPos() - skip);
      socket.emit("host:seek", Math.floor(target));
    });
  } catch (_) {}
}

function updateMediaSessionPosition(isPlaying) {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
    if (decodedBuffer && typeof navigator.mediaSession.setPositionState === "function") {
      navigator.mediaSession.setPositionState({
        duration: decodedBuffer.duration,
        playbackRate: 1.0,
        position: Math.max(0, Math.min(decodedBuffer.duration, getCurrentPlaybackPos()))
      });
    }
  } catch (_) {}
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && roomCode) {
    requestWakeLock();
    ensureAudioContext(true);
    syncClock(() => socket.emit("room:sync"));
  }
});

function serverNow() {
  return Date.now() + serverTimeOffset;
}

function toast(message) {
  const el = $("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2400);
}

function formatTime(value) {
  const s = Math.max(0, Math.floor(value || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
  ));
}

async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    }
  } catch (_) {}
}

function syncClock(onComplete) {
  const samples = [];
  let count = 0;
  function ping() {
    const t0 = Date.now();
    socket.emit("time:ping", t0, res => {
      if (res) {
        const t1 = Date.now();
        const rtt = t1 - t0;
        const offset = res.serverTime - (t0 + rtt / 2);
        samples.push({ rtt, offset });
      }
      count++;
      if (count < 6) {
        setTimeout(ping, 75);
      } else {
        if (samples.length) {
          samples.sort((a, b) => a.rtt - b.rtt);
          serverTimeOffset = samples[0].offset;
          if (roomCode) socket.emit("member:ping", Math.round(samples[0].rtt / 2));
        }
        if (typeof onComplete === "function") onComplete();
      }
    });
  }
  ping();
}

function getEffectiveVolume() {
  const sliderVal = Number($("volumeBar").value);
  const base = Number.isFinite(sliderVal) ? sliderVal / 100 : 1;
  const sp = currentState?.spatial;
  if (!sp?.enabled || !currentState?.members) return base;
  const me = currentState.members.find(m => m.id === socket.id);
  if (!me) return base;
  const dist = Math.hypot((me.x ?? 0.5) - sp.x, (me.y ?? 0.5) - sp.y);
  const mult = Math.max(0.15, Math.min(1, 1 - dist * 1.1));
  return base * mult;
}

function applyVolume() {
  if (gainNode && audioCtx) {
    const target = Math.max(0.001, Math.min(1, getEffectiveVolume()));
    gainNode.gain.cancelScheduledValues(audioCtx.currentTime);
    gainNode.gain.setValueAtTime(target, audioCtx.currentTime);
  }
}

function stopSourceNode() {
  if (sourceNode) {
    try {
      sourceNode.onended = null;
      sourceNode.stop();
      sourceNode.disconnect();
    } catch (_) {}
    sourceNode = null;
  }
  isBufferPlaying = false;
}

function getCurrentPlaybackPos() {
  if (!decodedBuffer) return 0;
  if (!isBufferPlaying || !audioCtx) return bufferStartOffset;
  const elapsed = Math.max(0, audioCtx.currentTime - bufferStartCtxTime);
  return Math.min(decodedBuffer.duration, bufferStartOffset + elapsed);
}

async function scheduleBufferPlayback(state) {
  stopSourceNode();
  if (!decodedBuffer || !state || state.currentTrackId !== decodedTrackId) return;

  await ensureAudioContext(false);
  if (!audioCtx || audioCtx.state !== "running") {
    $("playbackStatus").textContent = "Tap screen or 🔄 Sync for sound";
    return;
  }

  if (!state.isPlaying) {
    bufferStartOffset = Math.max(0, Math.min(decodedBuffer.duration - 0.05, state.pausedAt || 0));
    isBufferPlaying = false;
    $("playbackStatus").textContent = "Paused";
    updateMediaSessionPosition(false);
    return;
  }

  const now = serverNow();
  const targetServerTime = state.scheduledAt && state.scheduledAt > now ? state.scheduledAt : now;
  const delaySec = Math.max(0, (targetServerTime - now) / 1000);
  const trackOffsetSec = Math.max(0, (targetServerTime - state.startedAt) / 1000);

  if (trackOffsetSec >= decodedBuffer.duration) {
    socket.emit("host:next", state.currentTrackId);
    return;
  }

  applyVolume();
  const src = audioCtx.createBufferSource();
  src.buffer = decodedBuffer;
  src.connect(gainNode);

  const whenCtxTime = audioCtx.currentTime + delaySec;
  src.start(whenCtxTime, trackOffsetSec);

  bufferStartCtxTime = whenCtxTime;
  bufferStartOffset = trackOffsetSec;
  sourceNode = src;
  isBufferPlaying = true;
  $("playbackStatus").textContent = "Playing in sync";
  updateMediaSessionPosition(true);

  src.onended = () => {
    if (sourceNode === src && isBufferPlaying && currentState?.isPlaying) {
      isBufferPlaying = false;
      socket.emit("host:next", state.currentTrackId);
    }
  };
}

async function loadAndDecodeTrack(track, state) {
  if (loadController) loadController.abort();
  loadController = new AbortController();
  stopSourceNode();
  decodedBuffer = null;
  decodedTrackId = null;

  $("playbackStatus").textContent = "Loading beat…";
  updateMediaSessionMetadata(track);

  try {
    await ensureAudioContext(false);
    const fetchUrl = track.audioUrl.startsWith("/")
      ? track.audioUrl
      : `/api/audio?u=${encodeURIComponent(track.audioUrl)}`;
    const res = await fetch(fetchUrl, { signal: loadController.signal });
    if (!res.ok) throw new Error("Audio load failed");
    const arrayBuf = await res.arrayBuffer();
    if (!currentState || currentState.currentTrackId !== track.trackId) return;

    const audioBuf = await audioCtx.decodeAudioData(arrayBuf);
    if (!currentState || currentState.currentTrackId !== track.trackId) return;

    decodedBuffer = audioBuf;
    decodedTrackId = track.trackId;
    $("duration").textContent = formatTime(audioBuf.duration);
    $("seekBar").max = Math.floor(audioBuf.duration);

    await scheduleBufferPlayback(currentState);
  } catch (err) {
    if (err.name !== "AbortError") {
      $("playbackStatus").textContent = "Tap 🔄 Sync to retry";
    }
  }
}

function showRoom() {
  $("landing").classList.add("hidden");
  $("room").classList.remove("hidden");
  $("roomCodeDisplay").textContent = roomCode;
  $("sessionCodeText").textContent = roomCode;
  ensureAudioContext(true);
  requestWakeLock();
  syncClock();
}

function showLanding() {
  $("room").classList.add("hidden");
  $("landing").classList.remove("hidden");
}

async function createRoom() {
  await ensureAudioContext(false);
  const name = $("usernameInput").value.trim() || randomUsername();
  socket.emit("room:create", { name }, result => {
    if (!result?.ok) return toast(result?.error || "Could not create room.");
    roomCode = result.code;
    sessionStorage.setItem("beatpartyRoomCode", roomCode);
    sessionStorage.setItem("beatpartyDisplayName", name);
    showRoom();
    toast("Room created! Share code with your friend.");
  });
}

async function joinRoom() {
  const code = getOtpCode();
  if (code.length < 6) return toast("Enter all 6 digits of the room code.");
  await ensureAudioContext(false);
  const name = $("usernameInput").value.trim() || randomUsername();
  socket.emit("room:join", { code, name }, result => {
    if (!result?.ok) return toast(result?.error || "Could not join room.");
    roomCode = code;
    sessionStorage.setItem("beatpartyRoomCode", roomCode);
    sessionStorage.setItem("beatpartyDisplayName", name);
    showRoom();
    if (result.state) renderState(result.state);
    toast("Joined room in sync!");
  });
}

document.querySelectorAll(".nav-tab").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-tab").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

document.querySelectorAll(".subtab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".subtab-btn").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".sub-panel").forEach(p => p.classList.remove("active"));
    btn.classList.add("active");
    $(`sub-${btn.dataset.sub}`).classList.add("active");
  });
});

function renderSpatial(state) {
  if (!state) return;
  const sp = state.spatial || { enabled: false, x: 0.5, y: 0.5 };
  $("spatialToggle").checked = Boolean(sp.enabled);
  const orb = $("soundOrb");
  orb.style.left = `${sp.x * 100}%`;
  orb.style.top = `${sp.y * 100}%`;
  orb.style.opacity = sp.enabled ? "1" : "0.4";

  $("spatialNodes").innerHTML = (state.members || []).map(m => `
    <div class="spatial-node ${m.id === socket.id ? "is-me" : ""}" style="left:${(m.x ?? 0.5) * 100}%;top:${(m.y ?? 0.5) * 100}%">
      <div class="spatial-node-dot">${escapeHtml(m.name.slice(0, 1).toUpperCase())}</div>
      <span>${escapeHtml(m.name)}</span>
    </div>`).join("");
  applyVolume();
}

function renderChat(messages) {
  const box = $("chatMessages");
  if (!messages || !messages.length) {
    box.innerHTML = '<div class="empty-state">No messages yet. Say hi to the room!</div>';
    return;
  }
  box.innerHTML = messages.map(m => `
    <div class="chat-bubble ${m.senderId === socket.id ? "me" : ""}">
      <span class="chat-sender">${escapeHtml(m.sender)}</span>
      ${escapeHtml(m.text)}
    </div>`).join("");
  box.scrollTop = box.scrollHeight;
}

function renderState(state) {
  currentState = state;
  $("roomCodeDisplay").textContent = state.code;
  $("sessionCodeText").textContent = state.code;
  $("memberCount").textContent = state.members.length;
  $("memberBadge").textContent = state.members.length;
  $("queueCount").textContent = state.queue.length;

  $("membersList").innerHTML = state.members.map(m => `
    <div class="member-row">
      <div class="avatar">${escapeHtml(m.name.slice(0, 1).toUpperCase())}</div>
      <span class="member-name">${escapeHtml(m.name)}${m.id === socket.id ? " (you)" : ""}</span>
      <span class="ping-tag" data-ping-id="${escapeHtml(m.id)}">${m.ping ? `🟢 ${m.ping}ms` : ""}</span>
      ${m.isHost ? '<span class="host-tag">HOST</span>' : ""}
    </div>`).join("");

  $("queueList").innerHTML = state.queue.length ? state.queue.map(track => `
    <div class="track-item">
      <img src="${escapeHtml(track.thumbnail || "")}" alt="" />
      <div class="track-meta">
        <strong>${escapeHtml(track.title)}</strong>
        <span>${escapeHtml(track.artist)}</span>
      </div>
      <div class="track-actions">
        <button class="btn-play-now q-play" data-id="${escapeHtml(track.id)}" type="button">▶</button>
        <button class="btn-add-q q-del" data-id="${escapeHtml(track.id)}" type="button">✕</button>
      </div>
    </div>`).join("") : '<div class="empty-state">Queue is empty. Add songs from search above.</div>';

  document.querySelectorAll(".q-play").forEach(btn => {
    btn.addEventListener("click", async () => {
      await ensureAudioContext(false);
      socket.emit("queue:play", btn.dataset.id);
    });
  });
  document.querySelectorAll(".q-del").forEach(btn => {
    btn.addEventListener("click", () => socket.emit("queue:remove", btn.dataset.id));
  });

  renderSpatial(state);
  if (state.messages) renderChat(state.messages);

  $("playPauseBtn").disabled = !state.currentTrackId;
  $("nextBtn").disabled = !state.currentTrackId && !state.queue.length;
  $("seekBar").disabled = !state.currentTrackId;

  $("playPauseBtn").textContent = state.isPlaying ? "Ⅱ" : "▶";

  if (state.currentTrackId && state.currentTrackId !== lastAppliedTrackId) {
    lastAppliedTrackId = state.currentTrackId;
    lastIsPlaying = state.isPlaying;
    lastScheduledAt = state.scheduledAt || 0;
    const t = state.currentTrack;
    $("nowTitle").textContent = t.title;
    $("nowArtist").textContent = t.artist;
    $("miniTitle").textContent = t.title;
    if (t.thumbnail) {
      $("coverArt").src = t.thumbnail;
      $("coverArt").classList.remove("hidden");
      $("coverPlaceholder").classList.add("hidden");
    } else {
      $("coverArt").classList.add("hidden");
      $("coverPlaceholder").classList.remove("hidden");
    }
    loadAndDecodeTrack(t, state);
  } else if (state.currentTrackId) {
    const changed =
      state.isPlaying !== lastIsPlaying ||
      (state.scheduledAt && state.scheduledAt !== lastScheduledAt);
    if (changed) {
      lastIsPlaying = state.isPlaying;
      lastScheduledAt = state.scheduledAt || 0;
      if (decodedBuffer && decodedTrackId === state.currentTrackId) {
        scheduleBufferPlayback(state);
      }
    }
  } else {
    lastAppliedTrackId = null;
    lastIsPlaying = false;
    lastScheduledAt = 0;
    stopSourceNode();
    decodedBuffer = null;
    decodedTrackId = null;
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "none";
    $("playbackStatus").textContent = "Waiting…";
    $("nowTitle").textContent = "Nothing playing yet";
    $("nowArtist").textContent = "Search any song or upload an MP3 below";
    $("miniTitle").textContent = "No track";
    $("coverArt").classList.add("hidden");
    $("coverPlaceholder").classList.remove("hidden");
    $("currentTime").textContent = "0:00";
    $("duration").textContent = "0:00";
    $("seekBar").value = 0;
  }
}

setInterval(() => {
  if (!currentState?.currentTrackId || !decodedBuffer) return;
  const cur = getCurrentPlaybackPos();
  if (!isSeeking) {
    $("currentTime").textContent = formatTime(cur);
    $("seekBar").value = Math.floor(cur);
  }
  if (currentState.isPlaying && isBufferPlaying && !isSeeking) {
    updateMediaSessionPosition(true);
    const expected = Math.max(0, (serverNow() - currentState.startedAt) / 1000);
    if (Math.abs(expected - cur) > 0.06 && expected < decodedBuffer.duration) {
      scheduleBufferPlayback(currentState);
    }
  }
}, 400);

(function animateViz() {
  const canvas = $("visualizerCanvas");
  if (canvas) {
    const ctx = canvas.getContext("2d");
    const bars = 36;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const barW = (canvas.width - bars * 4) / bars;
    let freqData = null;
    if (analyserNode && isBufferPlaying) {
      freqData = new Uint8Array(analyserNode.frequencyBinCount);
      analyserNode.getByteFrequencyData(freqData);
    }
    for (let i = 0; i < bars; i++) {
      const level = freqData ? (freqData[i % freqData.length] / 255) : 0.05;
      const h = Math.max(4, 4 + level * 32);
      ctx.fillStyle = isBufferPlaying ? "#10b981" : "rgba(255,255,255,0.16)";
      ctx.beginPath();
      ctx.roundRect(i * (barW + 4) + 2, (canvas.height - h) / 2, barW, h, 3);
      ctx.fill();
    }
  }
  requestAnimationFrame(animateViz);
})();

async function searchMusic() {
  const q = $("searchInput").value.trim();
  if (!q) return toast("Type a song or artist name.");
  await ensureAudioContext(false);
  $("searchBtn").disabled = true;
  $("searchMessage").textContent = "Searching songs…";
  $("searchResults").innerHTML = "";
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Search failed.");
    $("searchMessage").textContent = data.results.length ? `${data.results.length} songs found` : "No songs found.";
    $("searchResults").innerHTML = data.results.map(track => `
      <div class="track-item">
        <img src="${escapeHtml(track.thumbnail || "")}" alt="" />
        <div class="track-meta">
          <strong>${escapeHtml(track.title)}</strong>
          <span>${escapeHtml(track.artist)}</span>
        </div>
        <div class="track-actions">
          <button class="btn-play-now s-play" data-id="${escapeHtml(track.trackId)}" type="button">▶ Play</button>
          <button class="btn-add-q s-add" data-id="${escapeHtml(track.trackId)}" type="button">＋</button>
        </div>
      </div>`).join("");

    document.querySelectorAll(".s-play").forEach(btn => {
      btn.addEventListener("click", async () => {
        await ensureAudioContext(false);
        const track = data.results.find(t => t.trackId === btn.dataset.id);
        if (!track) return;
        socket.emit("music:playNow", track, r => {
          if (r?.ok) toast("Syncing beat for everyone!");
        });
      });
    });

    document.querySelectorAll(".s-add").forEach(btn => {
      btn.addEventListener("click", async () => {
        await ensureAudioContext(false);
        const track = data.results.find(t => t.trackId === btn.dataset.id);
        if (!track) return;
        socket.emit("music:add", track, r => {
          if (r?.ok) {
            btn.textContent = "✓";
            btn.disabled = true;
            toast("Added to queue.");
          }
        });
      });
    });
  } catch (err) {
    $("searchMessage").textContent = err.message;
  } finally {
    $("searchBtn").disabled = false;
  }
}

$("syncNowBtn").addEventListener("click", async () => {
  await ensureAudioContext(false);
  $("syncNowBtn").textContent = "⏳";
  syncClock(() => {
    socket.emit("room:sync");
    if (decodedBuffer && currentState) {
      scheduleBufferPlayback(currentState);
    } else if (currentState?.currentTrack) {
      loadAndDecodeTrack(currentState.currentTrack, currentState);
    }
    $("syncNowBtn").textContent = "🔄 Sync";
    toast("Synced & background audio ready!");
  });
});

const spatialGrid = $("spatialGrid");
function moveOrb(clientX, clientY) {
  const rect = spatialGrid.getBoundingClientRect();
  const x = Math.max(0.05, Math.min(0.95, (clientX - rect.left) / rect.width));
  const y = Math.max(0.05, Math.min(0.95, (clientY - rect.top) / rect.height));
  $("soundOrb").style.left = `${x * 100}%`;
  $("soundOrb").style.top = `${y * 100}%`;
  if (currentState) {
    currentState.spatial = { enabled: true, x, y };
    $("spatialToggle").checked = true;
    applyVolume();
  }
  socket.emit("spatial:update", { enabled: true, x, y });
}
spatialGrid.addEventListener("pointerdown", e => { draggingOrb = true; moveOrb(e.clientX, e.clientY); });
window.addEventListener("pointermove", e => { if (draggingOrb) moveOrb(e.clientX, e.clientY); });
window.addEventListener("pointerup", () => { draggingOrb = false; });

$("spatialToggle").addEventListener("change", e => {
  const enabled = e.target.checked;
  socket.emit("spatial:update", { enabled });
  if (currentState?.spatial) { currentState.spatial.enabled = enabled; applyVolume(); }
});

function sendChat() {
  const text = $("chatInput").value.trim();
  if (!text) return;
  socket.emit("chat:send", text, r => {
    if (r?.ok) $("chatInput").value = "";
  });
}
$("chatSendBtn").addEventListener("click", sendChat);
$("chatInput").addEventListener("keydown", e => { if (e.key === "Enter") sendChat(); });

function openQrModal() {
  const url = `${location.origin}/?room=${roomCode}`;
  $("qrImage").src = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(url)}`;
  $("qrCodeText").textContent = roomCode;
  $("qrModal").classList.remove("hidden");
}
$("qrBtn").addEventListener("click", openQrModal);
$("qrInviteBtn").addEventListener("click", openQrModal);
$("closeQrBtn").addEventListener("click", () => $("qrModal").classList.add("hidden"));
$("qrModal").addEventListener("click", e => { if (e.target === $("qrModal")) $("qrModal").classList.add("hidden"); });

$("createBtn").addEventListener("click", createRoom);
$("joinBtn").addEventListener("click", joinRoom);
$("searchBtn").addEventListener("click", searchMusic);
$("searchInput").addEventListener("keydown", e => { if (e.key === "Enter") searchMusic(); });

$("playPauseBtn").addEventListener("click", async () => {
  await ensureAudioContext(false);
  socket.emit(currentState?.isPlaying ? "host:pause" : "host:play");
});
$("nextBtn").addEventListener("click", async () => {
  await ensureAudioContext(false);
  socket.emit("host:next");
});

const seekBar = $("seekBar");
seekBar.addEventListener("pointerdown", () => { isSeeking = true; });
seekBar.addEventListener("touchstart", () => { isSeeking = true; }, { passive: true });
seekBar.addEventListener("input", e => {
  isSeeking = true;
  $("currentTime").textContent = formatTime(Number(e.target.value));
});
seekBar.addEventListener("change", async e => {
  isSeeking = false;
  await ensureAudioContext(false);
  socket.emit("host:seek", Number(e.target.value));
});
window.addEventListener("pointerup", () => { isSeeking = false; });
window.addEventListener("touchend", () => { isSeeking = false; });

$("volumeBar").addEventListener("input", async () => {
  await ensureAudioContext(false);
  applyVolume();
});

$("copyCodeBtn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(roomCode); toast("Room code copied!"); }
  catch (_) { toast(`Room code: ${roomCode}`); }
});

$("shareBtn").addEventListener("click", async () => {
  const url = `${location.origin}/?room=${roomCode}`;
  try {
    if (navigator.share) await navigator.share({ title: "Join my BeatParty room", text: `Room code: ${roomCode}`, url });
    else { await navigator.clipboard.writeText(url); toast("Invite link copied!"); }
  } catch (_) {}
});

$("leaveBtn").addEventListener("click", () => {
  stopSourceNode();
  if (bgBridgeAudio) {
    try { bgBridgeAudio.pause(); } catch (_) {}
  }
  decodedBuffer = null;
  decodedTrackId = null;
  socket.disconnect();
  socket.connect();
  roomCode = null;
  currentState = null;
  lastAppliedTrackId = null;
  sessionStorage.removeItem("beatpartyRoomCode");
  showLanding();
});

socket.on("global:stats", ({ listeners }) => {
  $("globalListeners").textContent = Math.max(1, listeners || 1);
});

socket.on("room:state", renderState);

socket.on("chat:message", msg => {
  if (!currentState) return;
  currentState.messages = [...(currentState.messages || []), msg].slice(-60);
  renderChat(currentState.messages);
});

socket.on("members:pings", list => {
  list.forEach(item => {
    const el = document.querySelector(`[data-ping-id="${CSS.escape(item.id)}"]`);
    if (el && item.ping) el.textContent = `🟢 ${item.ping}ms`;
  });
});

socket.on("spatial:state", sp => {
  if (!currentState) return;
  currentState.spatial = sp;
  if (!draggingOrb) renderSpatial(currentState);
  else applyVolume();
});

socket.on("connect", () => {
  const savedCode = sessionStorage.getItem("beatpartyRoomCode");
  const savedName = sessionStorage.getItem("beatpartyDisplayName") || randomUsername();
  if (savedCode && !roomCode) {
    socket.emit("room:join", { code: savedCode, name: savedName }, result => {
      if (result?.ok) {
        roomCode = savedCode;
        showRoom();
        renderState(result.state);
      } else {
        sessionStorage.removeItem("beatpartyRoomCode");
      }
    });
  }
});

document.addEventListener("pointerdown", () => {
  if (!audioCtx || audioCtx.state !== "running") {
    ensureAudioContext(true);
  }
}, { passive: true });

setInterval(() => {
  if (socket.connected && roomCode) syncClock();
}, 25000);

const inviteRoom = new URLSearchParams(location.search).get("room");
if (inviteRoom) setOtpCode(inviteRoom);
// END OF APP.JS
