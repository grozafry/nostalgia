# Contributing to Nostalgia Engine

Thanks for wanting to help. The project is intentionally small: one HTML file for the game, one Node file for the server. Please keep it that way where you can.

## Running it locally

```bash
npm install
npm start            # http://localhost:3000
```

You need Node.js 18+ and the Claude Code CLI, logged in, for the Forge. Everything else works without it, and the Forge panel shows a clear error if the CLI is missing.

To test multiplayer, open two browser tabs with the same room code. To test the real setup (each player forging on their own machine), run a second server with `PORT=3001 npm start`, open `http://localhost:3001` and enter `localhost:3000` as the World server.

## Where things live

| File | What's in it |
|---|---|
| `game_mp.html` | The game: world, physics, player, forge builder (`buildGeomFromForgeDef`, `makeForgeMesh`), the Forge client (`forgeItem`), multiplayer client, video relay |
| `server.js` | Static files, `POST /api/forge` (Claude CLI, local players), WebSocket rooms for the shared world, code relay checks |
| `forge-prompt.js` | The rules the AI follows when it designs an object |
| `forges.json` | Built-in forges |

## Adding an engine API for forged objects

1. Expose it on `window` in `game_mp.html` (for example `window.playSound = …`).
2. Document it in `forge-prompt.js` under **ENGINE API & RULES**, with a short exact example. The AI copies examples much more reliably than it follows descriptions.
3. Forge two or three objects that should use it, and check that they do.

## Pull requests

- Keep each PR to one change, and describe how you tested it (which objects you forged, how many players).
- Check the browser console: a forge whose code throws logs one warning, `[forge] <name> onTick error`. Fix the cause rather than hiding it.
- Don't loosen the safety checks in `server.js` (static file allowlist, forge limits, trusted code) without explaining why in the PR.
- Never commit `.forged-code.json`, `.claude/` or `node_modules/` (they are in `.gitignore`).

## Reporting bugs

Open an issue with:

- what you typed into the Forge;
- what you expected and what happened;
- any errors from the browser console or the server log.

If the bug is in a forged object, the JSON from the server log or the Forge Library helps a lot.
