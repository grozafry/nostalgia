# Nostalgia Engine

**Type what you want. It appears in the world, and it works.**

Nostalgia is a small multiplayer 3D sandbox that runs in the browser. Press **T**, type an idea like *"a black hole that pulls rocks into it"* or *"a laser pistol that shoots yellow bullets"*, and the **AI Forge** builds it: the object's shape and colours, plus the code for how it behaves. It follows the engine's rules: physics, collisions, held items and live video. Everyone in your room sees it, and everyone can use it.

![The AI Forge: type an idea, press Enter](docs/screenshots/forge-ui.png)

Generation runs through the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) (`claude -p`) on the machine that runs the server. There's **no API key to configure**: the Forge uses whatever Claude login that machine already has.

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

To play with friends on your network, they open `http://<your-ip>:3000` and enter the same room code.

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
 browser (game_mp.html)                     server.js                          Claude CLI
 ──────────────────────                     ─────────                          ──────────
 T → "a black hole"  ── POST /api/forge ──▶  claude -p --system-prompt …  ──▶   forge JSON
                                             parse, check, clamp, compile
 build + place it    ◀────── forge ───────   remember its code as trusted
 share with room     ── WebSocket ────────▶  relay only trusted code ─────▶ other players
```

- **`game_mp.html`**: the whole game in one file (Three.js r128 from a CDN). World, physics, player, forge builder, multiplayer client and video relay.
- **`server.js`**: serves the game, relays multiplayer over WebSocket on the same port, and runs the Forge. It starts `claude -p` with no tools, no MCP servers and no saved session, so the CLI only writes JSON. The server then:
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
| `FORGE_ALLOW_REMOTE` | off | set to `1` to let players on other machines use the Forge. By default only the host machine can, because every forge runs on the host's Claude account |

A forge usually takes 5–25 seconds, depending on how detailed the object is.

## Safety notes

Forged objects carry JavaScript that runs in every player's browser, so:

- **The server relays only code it made itself.** That means code from the Forge or from `forges.json`. Hand-written code sent over the WebSocket is stripped before anyone else receives it. Hashes of forged code are kept in `.forged-code.json` so objects keep working after a restart.
- **Only the host machine can forge** unless you set `FORGE_ALLOW_REMOTE=1`.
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
