# Bryant Chick

My résumé, at the bottom of a clear mountain river: **https://bryant-chick-site.vercel.app**

The page is ordinary HTML. Behind it, a WebGL scene draws a river seen from above: a real ripple simulation bends everything under the surface, including the résumé itself, which is painted onto the riverbed. Salmon from my Roblox game, Fat Bear Simulator, follow your cursor, and the game's bear wades in beside the project he comes from.

- **Effects off** shows the same page with no animation. Visitors who ask their device for reduced motion start there.
- **Sound on / off** toggles the river sounds. The splashes are real recordings (CC0, from Freesound); the rest is made in code with the Web Audio API.
- Links, keyboard navigation and screen readers use the real page, which sits invisibly over the art.
- It has been audited against WCAG 2.2 AA: see the [accessibility report](https://bryant-chick-site.vercel.app/accessibility) (`accessibility.html`).

## Run it

```bash
npm install
npm run dev
```

## How it is built

| File | What it does |
| --- | --- |
| `src/main.ts` | The scene, the frame loop, the salmon, and the river / plain switch |
| `src/shaders.ts` | Ripple simulation, riverbed stones and sand, and the water surface |
| `src/mirror.ts` | Paints the page's own text and pictures onto the riverbed, in tiles |
| `src/bear.ts`, `src/buildBear.ts` | The bear: built from the game's part spec, wading, catching and eating |
| `src/sound.ts` | The water, splashes and other sounds |

Built with TypeScript, three.js and Vite.
