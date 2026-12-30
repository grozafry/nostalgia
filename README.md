# Nostalgia Engine

**Type what you want. It appears in the world, and it works.**

Nostalgia is a small multiplayer 3D sandbox that runs in the browser. Press **T**, type an idea like *"a black hole that pulls rocks into it"* or *"a laser pistol that shoots yellow bullets"*, and the **AI Forge** builds it: the object's shape and colours, plus the code for how it behaves. It follows the engine's rules: physics, collisions, held items and live video. Every player can forge, and whatever anyone makes shows up for the whole room, ready for everyone to use.

![The AI Forge: type an idea, press Enter](docs/screenshots/forge-ui.png)

Each player forges on **their own machine**, through the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) (`claude -p`). There's **no API key to configure**: the Forge uses whatever Claude login each player already has. The finished objects are synced to everyone through one shared world server.

| | |
|---|---|
| ![A forged lighthouse, a spinning cube, a webcam TV and a black hole](docs/screenshots/world.png) | ![A forged black hole swallowing a rock](docs/screenshots/black-hole.png) |
| A lighthouse, a glowing cube, a webcam TV and a black hole: each one typed in a single sentence | The black hole pulls in rocks, blocks and players |

![A forged TV streaming a live webcam to the room](docs/screenshots/video-board.png)

*Ask for "a TV that shows my webcam" and the person who places it streams live video to everyone in the room.*

## Quick start

You need **Node.js 18+** and the **Claude Code CLI**, installed and logged in (`claude` must work in your terminal).

```bash
git clone https://github.com/grozafry/nostalgia.git
cd nostalgia
npm install
npm start
```

Open **http://localhost:3000**, pick a name and a room code, and click **Initialize World**.

### Playing together

Every player runs the game on their own machine (the steps above), so each of them forges with their own Claude CLI. One of you hosts the world:

1. **The host** leaves **World server** blank. On startup, their server prints the address to share, e.g. `Friends join your world by entering 192.168.1.20:3000`.
2. **Everyone else** opens their own `http://localhost:3000`, enters that address as the **World server**, and uses the same room code.

Everyone then forges on their own machine, and every object, held item and video stream is shared with the room. The address is remembered, and you can also pass it in the link: `http://localhost:3000/?server=192.168.1.20:3000`.

Don't have the Claude CLI? You can still join: open the host's address in your browser to play and use everything the others forge. To forge yourself, install the CLI, or ask the host to start with `FORGE_ALLOW_REMOTE=1` so you forge on their account.

## Controls

| Key | Action |
|---|---|
| **WASD** · Mouse | Move · look |
| **Space** | Jump |
| **T** | Type something to forge (Enter forges it, Esc goes back to the game) |
| **Click** | Place a block or the forged object |
| **E** | Use the object you're looking at, or fire / use the item you're holding |
| **Q** | Drop the held item |
| **R** | Delete the object you're looking at |
| **Tab** | Cycle through the Forge Library (every forge anyone in the room has made) |
| **C** · **M** | Block colours · map |
| **Esc** | Free the cursor to use the panels |

## What you can forge

The Forge decides the kind of object from your sentence:

- **World objects** stay where you place them: lamps, fountains, a black hole, a bouncing ball, a scoreboard that fetches live data.
- **Held items** go in your hand or on your body: guns, swords, flashlights, a skateboard you ride with WASD, a jetpack.
- **Video boards** are any TV, screen, mirror or camera. The person who places one shares their webcam, and it streams to everyone else in the room at about 10 frames a second.

Each forge can be built from up to 30 parts (boxes, spheres and cylinders), and it gets two pieces of code: `onTick`, which runs every frame, and `onUse`, which runs when someone presses E. The code can use the engine's API: physics, `getNearbyObjects`, `pullIntoPhysics`, player velocity, keyboard state, canvas textures and the webcam. The full rules the AI is given are in [`forge-prompt.js`](forge-prompt.js).

## How it works

```
 YOUR MACHINE                                                         HOST'S MACHINE
 ──────────────────────────────────────────────────────               ─────────────────────
 browser ── POST /api/forge ──▶ your server.js ──▶ claude -p
         ◀────── forge JSON ── (parse, check, clamp, compile)
 build + place it
         ── WebSocket: share_forge / place_object / video ──────────▶ world server.js ──▶ every player in the room
```

- **`game_mp.html`**: the whole game in one file (Three.js r128 from a CDN). World, physics, player, forge builder, multiplayer client and video relay.
- **`server.js`**: serves the game, runs the Forge for players on this machine, and (when someone uses it as the World server) relays the room over WebSocket on the same port. It starts `claude -p` with no tools, no MCP servers and no saved session, so the CLI only writes JSON. The server then:
  - parses the reply and checks its fields;
  - clamps scale and part counts;
  - checks that both code strings compile;
  - retries once, with the error fed back, if anything fails.
- **`forge-prompt.js`**: the engine's rules, sent to Claude as the system prompt.
- **`forges.json`**: built-in forges every room starts with.

### Configuration

| Variable | Default | |
|---|---|---|
| `PORT` | `3000` | HTTP and WebSocket port |
| `FORGE_MODEL` | `sonnet` | any `claude --model` value, e.g. `opus` or `haiku` |
| `FORGE_ALLOW_REMOTE` | off | set to `1` to let players on other machines forge through *your* Claude account (for friends without the CLI) |
| `FORGE_TRUSTED_ONLY` | off | set to `1` on the world server to relay only code that this server forged itself. Use it for a game where only the host forges |

A forge usually takes 5–25 seconds, depending on how detailed the object is.

## Safety notes

Forged objects carry JavaScript that runs in every player's browser. Because each player forges on their own machine, the world server can't tell AI-made code from hand-written code. **Play with people you trust.** Beyond that:

- **Strict mode:** if only the host forges, start the world server with `FORGE_TRUSTED_ONLY=1`. It then relays only code it made itself and strips anything else. Hashes of that code are kept in `.forged-code.json` so objects survive a restart.
- **Size cap:** code over 20,000 characters is never relayed.
- **Your Claude account is yours:** your Forge serves only your own machine unless you set `FORGE_ALLOW_REMOTE=1`.
- **Only the game files are served.** The HTTP server answers just `/` and `/forges.json`.
- **Webcam access is opt-in.** The camera opens only when *you* place a video board, and the browser asks for permission first. Other players' copies of your board show your stream and never open their own camera.

Play with people you trust, and don't expose the server to the open internet without putting authentication in front of it.

## Contributing

Ideas, bug fixes and new engine features are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Good first areas:

- new engine APIs for forged code (sound, particles, NPC movement), each documented in `forge-prompt.js`;
- better built-in forges in `forges.json`;
- terrain, more block types, persistence of rooms on the server;
- mobile / touch controls.

## License

[MIT](LICENSE)
