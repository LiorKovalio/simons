# create-svelte

Everything you need to build a Svelte project, powered by [`create-svelte`](https://github.com/sveltejs/kit/tree/master/packages/create-svelte).

## Creating a project

If you're seeing this, you've probably already done this step. Congrats!

```bash
# create a new project in the current directory
npm create svelte@latest

# create a new project in my-app
npm create svelte@latest my-app
```

## Developing

Once you've created a project and installed dependencies with `npm install` (or `pnpm install` or `yarn`), start a development server:

```bash
npm run dev

# or start the server and open the app in a new browser tab
npm run dev -- --open
```

## Building

To create a production version of your app:

```bash
npm run build
```

You can preview the production build with `npm run preview`.

> To deploy your app, you may need to install an [adapter](https://kit.svelte.dev/docs/adapters) for your target environment.


## Simons
Play the all-time favorite memory game: watch the pads flash a sequence, then repeat it back. Each round adds one more pad to the sequence.

### How to play
* **Regular** — solo play with a randomly growing sequence. Use the step setting to grow by more than one pad per round.
* **Daily 5 / Daily 10** — solo play with a fixed daily sequence; finish it to win.
* **Duel** — connect with a player name, then invite an opponent who is online by entering their name. You and your opponent take turns: one player extends the sequence by a pad, the other repeats it and extends it back. Mistake on your repeat and you lose; if your opponent never continues, their disconnect ends the game.

### Developing
See the sections above: `npm run dev` to develop, `npm run build` and `npm run preview` for the production build, `npm run test` and `npm run test:browser` for the test suites.

### Dreams and ideas
* More ways to play with friends, beyond two-player duels
