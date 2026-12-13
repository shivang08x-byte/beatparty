require("dotenv").config();

const express = require("express");
const http = require("http");
const crypto = require("crypto");
const path = require("path");
const { Readable } = require("stream");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const rooms = new Map();

// In-memory store for uploaded local MP3s (auto-cleaned to stay safe on Render Free 512MB RAM)
const localUploads = new Map();
const MAX_LOCAL_FILES = 12;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (_req, res) => res.json({ ok: true, service: "BeatParty" }));

function cleanupUploads() {
  const now = Date.now();
  for (const [id, item] of localUploads.entries()) {
    if (now - item.createdAt > 45 * 60 * 1000) localUploads.delete(id);
  }
  while (localUploads.size > MAX_LOCAL_FILES) {
    const oldestKey = localUploads.keys().next().value;
    localUploads.delete(oldestKey);
  }
}

// Local MP3 Upload Endpoint (No extra npm packages needed)
app.post("/api/upload", express.raw({ type: "*/*", limit: "12mb" }), (req, res) => {
  if (!req.body || !req.body.length) {
    return res.status(400).json({ error: "Empty audio file." });
  }
  cleanupUploads();
  const id = crypto.randomBytes(8).toString("hex");
  const contentType = req.headers["content-type"] || "audio/mpeg";
  localUploads.set(id, {
    buffer: req.body,
    contentType,
    createdAt: Date.now()
  });
  return res.json({ ok: true, id, url: `/api/local/${id}` });
});

app.get("/api/local/:id", (req, res) => {
  const item = localUploads.get(req.params.id);
  if (!item) return res.status(404).send("Track expired or not found");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Content-Type", item.contentType);
  res.setHeader("Content-Length", item.buffer.length);
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.send(item.buffer);
});

function makeCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getTotalListeners() {
  let total = 0;
  for (const r of rooms.values()) total += r.members.size;
  return total;
}

function broadcastStats() {
  io.emit("global:stats", { listeners: getTotalListeners() });
}

function decodeEntities(str = "") {
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function arrangeMembers(room) {
  const list = [...room.members.values()];
  const count = list.length;
  list.forEach((m, i) => {
    const angle = (i / Math.max(1, count)) * Math.PI * 2 - Math.PI / 2;
    const radius = count === 1 ? 0 : 0.34;
    m.x = Number((0.5 + Math.cos(angle) * radius).toFixed(3));
    m.y = Number((0.5 + Math.sin(angle) * radius).toFixed(3));
  });
}

function safeRoom(room) {
  return {
    code: room.code,
    members: [...room.members.values()].map(m => ({
      id: m.id,
      name: m.name,
      isHost: m.isHost,
      ping: m.ping || 0,
      x: m.x ?? 0.5,
      y: m.y ?? 0.5
    })),
    queue: room.queue,
    messages: room.messages,
    currentTrackId: room.currentTrackId,
    currentTrack: room.currentTrack,
    isPlaying: room.isPlaying,
    startedAt: room.startedAt,
    pausedAt: room.pausedAt,
    scheduledAt: room.scheduledAt,
    spatial: room.spatial,
    serverNow: Date.now()
  };
}

function positionAt(room, now = Date.now()) {
  if (!room.currentTrackId) return 0;
  if (!room.isPlaying) return room.pausedAt || 0;
  const start = room.startedAt || now;
  return Math.max(0, (now - start) / 1000);
}

function broadcast(room) {
  io.to(room.code).emit("room:state", safeRoom(room));
}

function getRoom(socket) {
  return rooms.get(socket.data.roomCode);
}

function buildTrackItem(track, addedBy) {
  if (!track || !track.audioUrl) return null;
  return {
    id: crypto.randomUUID(),
    trackId: String(track.trackId || crypto.randomBytes(6).toString("hex")),
    audioUrl: String(track.audioUrl),
    title: String(track.title || "Untitled").slice(0, 180),
    artist: String(track.artist || "Unknown Artist").slice(0, 120),
    thumbnail: String(track.thumbnail || ""),
    duration: Number(track.duration) || 0,
    addedBy
  };
}

function startCurrent(room, track, at = Date.now() + 1800, position = 0) {
  room.currentTrack = track;
  room.currentTrackId = track.trackId;
  room.isPlaying = true;
  room.startedAt = at - position * 1000;
  room.pausedAt = 0;
  room.scheduledAt = at;
  broadcast(room);
}

function playNext(room) {
  const next = room.queue.shift();
  if (!next) {
    room.isPlaying = false;
    room.currentTrack = null;
    room.currentTrackId = null;
    room.pausedAt = 0;
    room.startedAt = 0;
    room.scheduledAt = 0;
    broadcast(room);
    return;
  }
  startCurrent(room, next);
}

async function searchHQAudio(q) {
  const endpoints = [
    `https://saavn.dev/api/search/songs?query=${encodeURIComponent(q)}&limit=12`,
    `https://jiosaavn-api-privatecvc2.vercel.app/search/songs?query=${encodeURIComponent(q)}&limit=12`
  ];
  for (const endpoint of endpoints) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      const res = await fetch(endpoint, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;
      const json = await res.json();
      const rawList = json?.data?.results || [];
      if (!rawList.length) continue;

      const results = rawList
        .map(item => {
          const urls = item.downloadUrl || [];
          const chosen = urls[3] || urls[urls.length - 1] || urls[0];
          const audioUrl = chosen?.url || chosen?.link || "";
          const imgs = item.image || [];
          const thumb = imgs[imgs.length - 1]?.url || imgs[imgs.length - 1]?.link || "";
          const artist =
            item.artists?.primary?.map(a => a.name).join(", ") ||
            item.primaryArtists ||
            "Unknown Artist";
          if (!audioUrl) return null;
          return {
            trackId: `aud_${item.id}`,
            audioUrl,
            title: decodeEntities(item.name || "Untitled"),
            artist: decodeEntities(artist),
            thumbnail: thumb,
            duration: Number(item.duration) || 0
          };
        })
        .filter(Boolean);

      if (results.length) return results;
    } catch (_) {}
  }
  return null;
}

app.get("/api/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (!q) return res.status(400).json({ error: "Enter a song or artist name." });

  const results = await searchHQAudio(q);
  if (!results) {
    return res.status(502).json({ error: "Search server busy hai, 2 second baad dobara try karo." });
  }
  return res.json({ results });
});

app.get("/api/audio", async (req, res) => {
  const rawUrl = String(req.query.u || "");
  if (!rawUrl.startsWith("https://")) {
    return res.status(400).send("Invalid audio URL");
  }
  try {
    const upstream = await fetch(rawUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!upstream.ok) return res.status(upstream.status).send("Upstream audio error");

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "audio/mp4");
    const len = upstream.headers.get("content-length");
    if (len) res.setHeader("Content-Length", len);
    res.setHeader("Cache-Control", "public, max-age=86400");

    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    if (!res.headersSent) res.status(502).send("Stream failed");
  }
});

io.on("connection", socket => {
  socket.emit("global:stats", { listeners: getTotalListeners() });

  socket.on("time:ping", (clientSentAt, callback) => {
    if (typeof callback === "function") {
      callback({ clientSentAt, serverTime: Date.now() });
    }
  });

  socket.on("member:ping", pingMs => {
    const room = getRoom(socket);
    if (!room) return;
    const member = room.members.get(socket.id);
    if (member) {
      member.ping = Math.max(1, Math.min(999, Math.round(Number(pingMs) || 0)));
      io.to(room.code).emit("members:pings", [...room.members.values()].map(m => ({ id: m.id, ping: m.ping })));
    }
  });

  socket.on("room:create", ({ name } = {}, callback = () => {}) => {
    let code = makeCode();
    while (rooms.has(code)) code = makeCode();
    const room = {
      code,
      members: new Map(),
      queue: [],
      messages: [],
      currentTrackId: null,
      currentTrack: null,
      isPlaying: false,
      startedAt: 0,
      pausedAt: 0,
      scheduledAt: 0,
      spatial: { enabled: false, x: 0.5, y: 0.5 }
    };
    room.members.set(socket.id, {
      id: socket.id,
      name: String(name || "Host").slice(0, 24),
      isHost: true,
      ping: 0,
      x: 0.5,
      y: 0.5
    });
    arrangeMembers(room);
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    callback({ ok: true, code, state: safeRoom(room) });
    broadcast(room);
    broadcastStats();
  });

  socket.on("room:join", ({ code, name } = {}, callback = () => {}) => {
    code = String(code || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return callback({ ok: false, error: "Room not found. 6-digit code check karo." });

    room.members.set(socket.id, {
      id: socket.id,
      name: String(name || "Listener").slice(0, 24),
      isHost: room.members.size === 0,
      ping: 0,
      x: 0.5,
      y: 0.5
    });
    arrangeMembers(room);
    socket.join(code);
    socket.data.roomCode = code;
    callback({ ok: true, state: safeRoom(room) });
    broadcast(room);
    broadcastStats();
  });

  socket.on("chat:send", (text, callback = () => {}) => {
    const room = getRoom(socket);
    if (!room) return callback({ ok: false });
    const clean = String(text || "").trim().slice(0, 280);
    if (!clean) return callback({ ok: false });
    const sender = room.members.get(socket.id)?.name || "User";
    const msg = {
      id: crypto.randomUUID(),
      sender,
      senderId: socket.id,
      text: clean,
      time: Date.now()
    };
    room.messages.push(msg);
    if (room.messages.length > 60) room.messages.shift();
    io.to(room.code).emit("chat:message", msg);
    callback({ ok: true });
  });

  socket.on("music:add", (track, callback = () => {}) => {
    const room = getRoom(socket);
    if (!room) return callback({ ok: false, error: "Join a room first." });
    const item = buildTrackItem(track, room.members.get(socket.id)?.name || "Listener");
    if (!item) return callback({ ok: false
