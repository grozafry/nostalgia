/**
 * Nostalgia Engine – Multiplayer Server
 * Serves the game over HTTP, relays multiplayer over WebSocket on the SAME port,
 * and runs the AI Forge: POST /api/forge turns a player's idea into a forge definition
 * by asking the Claude CLI (`claude -p`) on this machine. No API key is needed:
 * the CLI uses whatever Claude login this machine already has.
 *
 * Every player runs this server on their own machine: their page forges through it with their own
 * Claude CLI. For the shared world, players join ONE of these servers (the "World server" field),
 * and forges made on any machine are shared with the whole room over that server.
 *
 * Run locally:   npm install && npm start
 * Env:
 *   PORT                 HTTP / WebSocket port (default 3000)
 *   FORGE_MODEL          model for the Forge (default "sonnet"; any `claude --model` value)
 *   FORGE_ALLOW_REMOTE   set to 1 to let players on other machines forge through THIS machine's
 *                        Claude account (by default each player forges on their own machine)
 *   FORGE_TRUSTED_ONLY   set to 1 to relay only code this server forged itself (for a host-only game
 *                        where nobody else forges); by default code forged on every player's machine is shared
 */

const { WebSocketServer, WebSocket } = require('ws');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { SYSTEM_PROMPT } = require('./forge-prompt');

const PORT = process.env.PORT || 3000;
const FORGE_MODEL = process.env.FORGE_MODEL || 'sonnet';
const FORGE_ALLOW_REMOTE = process.env.FORGE_ALLOW_REMOTE === '1';
const FORGE_TRUSTED_ONLY = process.env.FORGE_TRUSTED_ONLY === '1';
const MAX_CODE_CHARS = 20_000;
const FORGE_TIMEOUT_MS = 180_000;
const FORGE_MAX_PARALLEL = 2;

// ── HTTP: static files ────────────────────────────────────────────────────────
// Only these files are served (never the server code, .git or anything else on disk).
const STATIC = {
    '/': ['game_mp.html', 'text/html; charset=utf-8'],
    '/index.html': ['game_mp.html', 'text/html; charset=utf-8'],
    '/forges.json': ['forges.json', 'application/json'],
};

function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/api/forge') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
        return handleForgeRequest(req, res);
    }

    const entry = req.method === 'GET' && STATIC[url.pathname];
    if (!entry) {
        res.writeHead(404);
        res.end('Not found');
        return;
    }
    fs.readFile(path.join(__dirname, entry[0]), (err, data) => {
        if (err) { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': entry[1], 'Cache-Control': 'no-cache' });
        res.end(data);
    });
});

// ── AI FORGE: Claude CLI ─────────────────────────────────────────────────────
let forgesRunning = 0;

function isLoopback(addr) {
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function readBody(req, limit = 16 * 1024) {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', (d) => {
            body += d;
            if (body.length > limit) { reject(new Error('request too large')); req.destroy(); }
        });
        req.on('end', () => resolve(body));
        req.on('error', reject);
    });
}

async function handleForgeRequest(req, res) {
    if (!FORGE_ALLOW_REMOTE && !isLoopback(req.socket.remoteAddress)) {
        return sendJson(res, 403, { error: 'Forging runs on your own machine: start the game there (npm start), open http://localhost:3000 and enter this server as the World server.' });
    }
    let idea;
    try {
        idea = String(JSON.parse(await readBody(req)).idea || '').trim().slice(0, 500);
    } catch {
        return sendJson(res, 400, { error: 'Send JSON: {"idea": "..."}' });
    }
    if (!idea) return sendJson(res, 400, { error: 'Describe the object you want.' });
    if (forgesRunning >= FORGE_MAX_PARALLEL) return sendJson(res, 429, { error: 'The Forge is busy, try again in a moment.' });

    forgesRunning++;
    const started = Date.now();
    try {
        const forge = await forgeFromIdea(idea);
        console.log(`[FORGE] "${idea}" -> ${forge.name} (${forge.itemType}) in ${((Date.now() - started) / 1000).toFixed(1)} s`);
        sendJson(res, 200, { forge });
    } catch (e) {
        console.error(`[FORGE] "${idea}" failed:`, e.message);
        sendJson(res, 502, { error: e.message });
    } finally {
        forgesRunning--;
    }
}

/** One `claude -p` call: system prompt + user prompt in, the model's text out. */
function askClaude(system, prompt) {
    return new Promise((resolve, reject) => {
        const env = { ...process.env };
        // When the server itself is started from inside Claude Code, do not let the child think it is nested.
        delete env.CLAUDECODE;
        delete env.CLAUDE_CODE_ENTRYPOINT;
        const args = [
            '-p', '--model', FORGE_MODEL,
            '--tools', '', '--strict-mcp-config', '--setting-sources', '',
            '--no-session-persistence', '--system-prompt', system, '--output-format', 'json',
        ];
        let child;
        try {
            child = spawn('claude', args, { cwd: os.tmpdir(), env });
        } catch (e) {
            return reject(new Error(`could not start the Claude CLI: ${e.message}`));
        }
        let out = '';
        let err = '';
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('the Claude CLI timed out')); }, FORGE_TIMEOUT_MS);
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        child.on('error', (e) => {
            clearTimeout(timer);
            reject(new Error(e.code === 'ENOENT'
                ? 'the Claude CLI (`claude`) is not installed or not on PATH'
                : `could not start the Claude CLI: ${e.message}`));
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            try {
                const envelope = JSON.parse(out);
                if (envelope.is_error) return reject(new Error(envelope.result || 'the Claude CLI returned an error'));
                resolve(String(envelope.result || ''));
            } catch {
                reject(new Error(`the Claude CLI exited with code ${code}: ${(err || out).trim().slice(0, 300) || 'no output'}`));
            }
        });
        child.stdin.end(prompt);
    });
}

function extractJson(text) {
    const clean = String(text).replace(/```(?:json|javascript|js)?/gi, '');
    const start = clean.indexOf('{');
    const end = clean.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('no JSON object in the reply');
    return JSON.parse(clean.slice(start, end + 1));
}

const GEOMETRIES = ['box', 'sphere', 'cylinder'];
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const vec3 = (v, d) => (Array.isArray(v) && v.length >= 3 ? [num(v[0], d[0]), num(v[1], d[1]), num(v[2], d[2])] : d);
const scale3 = (v) => vec3(v, [1, 1, 1]).map((s) => clamp(Math.abs(s) || 1, 0.02, 20));

function color(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return '0x' + (v & 0xffffff).toString(16).padStart(6, '0');
    const m = String(v || '').trim().match(/^(?:0x|#)?([0-9a-f]{6}|[0-9a-f]{3})$/i);
    if (!m) return '0xffffff';
    const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    return '0x' + hex.toLowerCase();
}

/** Clean up whatever the model returned into a forge definition the game can always build. */
function normaliseForge(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('the reply is not a JSON object');
    const held = d.itemType === 'held';
    const forge = {
        name: String(d.name || 'AI Object').replace(/\s+/g, ' ').trim().slice(0, 40) || 'AI Object',
        itemType: held ? 'held' : 'world',
        attachTo: d.attachTo === 'player' ? 'player' : 'camera',
        holdOffset: held && Array.isArray(d.holdOffset) ? vec3(d.holdOffset, [0.3, -0.3, -0.8]) : null,
        holdRotation: held && Array.isArray(d.holdRotation) ? vec3(d.holdRotation, [0, 0, 0]) : null,
        geometry: GEOMETRIES.includes(d.geometry) ? d.geometry : 'box',
        color: color(d.color),
        scale: scale3(d.scale),
        physics: !held && d.physics === true,
        onTickCode: typeof d.onTickCode === 'string' ? d.onTickCode.slice(0, 20000) : '',
        onUseCode: typeof d.onUseCode === 'string' ? d.onUseCode.slice(0, 20000) : '',
        parts: (Array.isArray(d.parts) ? d.parts : []).slice(0, 30).map((p) => ({
            geometry: GEOMETRIES.includes(p && p.geometry) ? p.geometry : 'box',
            color: color(p && p.color),
            scale: scale3(p && p.scale),
            offset: vec3(p && p.offset, [0, 0, 0]),
            rotation: vec3(p && p.rotation, [0, 0, 0]),
        })),
    };
    // The game runs these with new Function(): make sure they at least compile (this does not run them).
    for (const key of ['onTickCode', 'onUseCode']) {
        try { new Function(forge[key]); } catch (e) { throw new Error(`${key} does not compile: ${e.message}`); }
    }
    return forge;
}

// ── Shared code ───────────────────────────────────────────────────────────────
// A forge carries JavaScript that runs in every player's browser. Players forge on their own
// machines, so by default the code they share is relayed to the room (play with people you trust).
// Oversized code is always dropped. With FORGE_TRUSTED_ONLY=1 the server relays only code it
// produced itself (its own Forge or forges.json); hashes of forged code are kept in
// .forged-code.json so objects stay alive after a restart.
const TRUST_FILE = path.join(__dirname, '.forged-code.json');
const trustedCode = new Set();
const hashCode = code => crypto.createHash('sha256').update(code).digest('hex');
try { JSON.parse(fs.readFileSync(TRUST_FILE, 'utf8')).forEach(h => trustedCode.add(h)); } catch { /* first run */ }
try {
    for (const f of JSON.parse(fs.readFileSync(path.join(__dirname, 'forges.json'), 'utf8'))) {
        [f.onTickCode, f.onUseCode].forEach(c => { if (typeof c === 'string') trustedCode.add(hashCode(c)); });
    }
} catch (e) { console.warn('forges.json could not be read:', e.message); }

function trustForge(forge) {
    [forge.onTickCode, forge.onUseCode].forEach(c => trustedCode.add(hashCode(c)));
    fs.writeFile(TRUST_FILE, JSON.stringify([...trustedCode]), () => { });
}

/** Blank any code field of obj that may not be relayed. Returns true if something was removed. */
function stripUntrustedCode(obj, keys) {
    let stripped = false;
    if (!obj || typeof obj !== 'object') return false;
    for (const k of keys) {
        const c = obj[k];
        if (c == null || c === '') continue;
        const ok = typeof c === 'string' && c.length <= MAX_CODE_CHARS && (!FORGE_TRUSTED_ONLY || trustedCode.has(hashCode(c)));
        if (!ok) { obj[k] = ''; stripped = true; }
    }
    return stripped;
}

async function forgeFromIdea(idea) {
    let prompt = `The player wants: "${idea}"`;
    let lastErr;
    for (let attempt = 1; attempt <= 2; attempt++) {
        // A CLI failure (not installed, logged out, timed out) is thrown straight away: retrying will not help.
        const text = await askClaude(SYSTEM_PROMPT, prompt);
        try {
            const forge = normaliseForge(extractJson(text));
            trustForge(forge);
            return forge;
        } catch (e) {
            lastErr = e;
            prompt = `The player wants: "${idea}"\n\nYour previous reply could not be used (${e.message}). Reply again with ONE valid raw JSON object.`;
        }
    }
    throw new Error(`the Forge could not build that (${lastErr.message})`);
}

httpServer.listen(PORT, () => {
    const lan = Object.values(os.networkInterfaces()).flat()
        .filter(a => a && a.family === 'IPv4' && !a.internal).map(a => `${a.address}:${PORT}`);
    console.log(`🎮 Nostalgia Engine running on http://localhost:${PORT}`);
    if (lan.length) console.log(`   Friends join your world by entering ${lan.join(' or ')} as the World server`);
    console.log(`   AI Forge: Claude CLI, model "${FORGE_MODEL}"${FORGE_ALLOW_REMOTE ? ' (open to every player)' : ' (players on this machine)'}`);
    if (FORGE_TRUSTED_ONLY) console.log('   Relaying only code forged by this server (FORGE_TRUSTED_ONLY=1)');
});

// ── WebSocket: attach to the same HTTP server ──────────────────────────────────
// rooms: Map<roomCode, { clients: Map<playerId, {ws, name, pos, rotY}>, objects: objData[] }>
const rooms = new Map();

function getRoom(code) {
    if (!rooms.has(code)) rooms.set(code, { clients: new Map(), objects: [], forges: [], heldItems: new Map() });
    return rooms.get(code);
}

function broadcast(room, msg, excludeId = null) {
    const data = JSON.stringify(msg);
    room.clients.forEach((client, id) => {
        if (id !== excludeId && client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(data);
        }
    });
}

const wss = new WebSocketServer({ server: httpServer, maxPayload: 2 * 1024 * 1024 });

wss.on('connection', (ws) => {
    let playerId = null;
    let roomCode = null;
    let playerName = 'Unknown';

    ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw); } catch { return; }
        if (!msg || typeof msg !== 'object') return;

        switch (msg.type) {

            case 'join': {
                if (playerId) return; // one join per connection
                playerId = `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
                roomCode = String(msg.room || 'default').slice(0, 20);
                playerName = String(msg.name || `Player_${playerId.slice(-4)}`).slice(0, 16);

                const room = getRoom(roomCode);
                room.clients.set(playerId, { ws, name: playerName, pos: { x: 0, y: 1.6, z: 5 }, rotY: 0 });

                // Send welcome with world state and existing players
                const existingPlayers = [];
                room.clients.forEach((c, id) => {
                    if (id !== playerId) existingPlayers.push({
                        playerId: id, name: c.name, pos: c.pos, rotY: c.rotY,
                        heldItem: room.heldItems.get(id) || null
                    });
                });
                ws.send(JSON.stringify({
                    type: 'welcome',
                    playerId,
                    worldState: room.objects,
                    roomForges: room.forges,
                    players: existingPlayers,
                }));

                // Announce to others
                broadcast(room, { type: 'player_joined', playerId, name: playerName }, playerId);
                console.log(`[JOIN] ${playerName} (${playerId}) → room "${roomCode}"`);
                break;
            }

            case 'player_move': {
                if (!playerId || !roomCode || !msg.pos) return;
                const room = getRoom(roomCode);
                const client = room.clients.get(playerId);
                if (client) { client.pos = msg.pos; client.rotY = msg.rotY; }
                broadcast(room, { type: 'player_move', playerId, name: playerName, pos: msg.pos, rotY: msg.rotY }, playerId);
                break;
            }

            case 'place_object': {
                if (!playerId || !roomCode || !msg.objData || !msg.objData.pos) return;
                const room = getRoom(roomCode);
                if (stripUntrustedCode(msg.objData, ['onTickString', 'onUseString'])) console.warn(`[TRUST] stripped hand-written code from ${playerName}'s object`);
                room.objects.push(msg.objData);
                broadcast(room, { type: 'place_object', playerId, objData: msg.objData }, playerId);
                break;
            }

            case 'delete_object': {
                if (!playerId || !roomCode || !msg.pos) return;
                const room = getRoom(roomCode);
                // Remove from server-side world state by position proximity
                room.objects = room.objects.filter(o => {
                    const dx = o.pos.x - msg.pos.x, dy = o.pos.y - msg.pos.y, dz = o.pos.z - msg.pos.z;
                    return Math.sqrt(dx * dx + dy * dy + dz * dz) > 0.1;
                });
                broadcast(room, { type: 'delete_object', playerId, pos: msg.pos }, playerId);
                break;
            }

            case 'share_forge': {
                if (!playerId || !roomCode) return;
                const room = getRoom(roomCode);
                if (!msg.forge || typeof msg.forge !== 'object') return;
                if (stripUntrustedCode(msg.forge, ['onTickCode', 'onUseCode'])) console.warn(`[TRUST] stripped hand-written code from ${playerName}'s forge`);
                if (!room.forges.find(f => f.name === msg.forge.name)) {
                    room.forges.push(msg.forge);
                }
                broadcast(room, { type: 'forge_shared', forge: msg.forge, playerName }, playerId);
                break;
            }

            case 'hold_item': {
                if (!playerId || !roomCode) return;
                const room = getRoom(roomCode);
                stripUntrustedCode(msg.forgeDef, ['onTickCode', 'onUseCode']);
                room.heldItems.set(playerId, msg.forgeDef);
                broadcast(room, { type: 'hold_item', playerId, forgeDef: msg.forgeDef }, playerId);
                break;
            }

            case 'unhold_item': {
                if (!playerId || !roomCode) return;
                const room = getRoom(roomCode);
                room.heldItems.delete(playerId);
                broadcast(room, { type: 'unhold_item', playerId }, playerId);
                break;
            }

            case 'video_frame': {
                // Relay a compressed video frame from a board's camera to all other players
                // msg.boardPos: {x,y,z}  msg.frameData: base64 jpeg string
                if (!playerId || !roomCode || !msg.boardPos || typeof msg.frameData !== 'string') return;
                if (!msg.frameData.startsWith('data:image/jpeg;base64,')) return;
                const room = getRoom(roomCode);
                broadcast(room, {
                    type: 'video_frame',
                    playerId,
                    name: playerName,
                    boardPos: msg.boardPos,
                    frameData: msg.frameData,
                }, playerId);
                break;
            }
        }
    });

    ws.on('close', () => {
        if (!playerId || !roomCode) return;
        const room = getRoom(roomCode);
        room.clients.delete(playerId);
        room.heldItems.delete(playerId);
        broadcast(room, { type: 'player_leave', playerId, name: playerName });
        console.log(`[LEAVE] ${playerName} left room "${roomCode}"`);
        // Clean up empty rooms
        if (room.clients.size === 0) rooms.delete(roomCode);
    });

    ws.on('error', (err) => console.error('WS error:', err.message));
});
