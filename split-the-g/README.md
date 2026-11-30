# Split the G · InTheFells

A camera scorekeeper for the split-the-G game, played with foamy soft drinks. Static site: no build step, no server, nothing uploaded.

- `index.html`: live game for 2 to 9 players, plus a demo round.
- `photo.html`: score a single photo.

Host the folder on any https static host (the camera needs https). Tests: `npm install && npm test`.

An independent game. Not affiliated with or endorsed by Guinness or Diageo.

## Measuring the reader

- `label.html` is a page for marking the truth on a photo: the G, the bottom of the foam, the sides of the glass. It is a tool for the people working on the reader and is not linked from the game.
- `test/labels/` holds one label per photo. `tools/truth.js` turns a label into the true gap and its spread.
- `npm run eval -- "what changed"` reads every labelled photo as taken and under mild changes, judges each reading against the truth, and adds a row to `SCORECARD.md`.
- The photos themselves are private and are not in the repository; without them the scorecard has nothing to read.
