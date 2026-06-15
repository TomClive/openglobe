# 🌍 OpenGlobe

An open-source globe-pinning geography game: **every feature free, no accounts,
no paywall.**

You're given the *name* of a place. You pin it on a photorealistic 3D globe with
**no labels and no borders** — just NASA Blue Marble satellite imagery.
Score is based on great-circle distance: 5,000 points for a bullseye,
decaying exponentially as you drift.

## Live Demo

[openglobe.tomlikesrobots.com](https://openglobe.tomlikesrobots.com)

## Play Locally

It's a fully static site — serve the folder with anything:

```sh
npx serve .
# or
python -m http.server 8000
```

then open `http://localhost:8000`. No build step, no dependencies to install
(Three.js is vendored in `vendor/`).

## Game modes

| Mode | Rules |
|---|---|
| **Classic** | 10 rounds, maximize points |
| **Daily Challenge** | 5 rounds, seeded by date — identical for every player, once per day, with emoji share results |
| **Streak** | Land within 2,000 km to keep going; one miss ends the run |
| **Time Attack** | 120 seconds, pin as many locations as you can |
| **USA States** | 10 states on a much tighter scoring curve; the borders lifeline shows state lines |
| **World IQ** | 12 questions sampled across all difficulty tiers, no lifelines — produces a thoroughly unscientific, highly shareable Geography IQ (55–145) with titles from “Flat Earth Curious” to “Carmen Sandiego” |

Miss badly and the result card gets sarcastic about it. This is a feature.

## Features

- 353 world locations: capitals, cities, landmarks, natural wonders, islands
- 3 difficulty tiers (Easy = world-famous → Hard = deep cuts)
- Category filters — practice just capitals, just islands, etc.
- Two lifelines per round, with stacking score penalties:
  **🧭 Continent reveal** (−50%) and **🗺️ show country borders** (−25%)
- Local stats: best scores, best streak, daily-challenge streak (localStorage only)
- NASA Blue Marble satellite globe with topographic bump relief — label-free
  by nature; borders render on a separate toggleable overlay shell

## Tech

- [Three.js](https://threejs.org/) — globe, atmosphere shader, pins, great-circle arcs
- NASA [Blue Marble](https://visibleearth.nasa.gov/collection/1484/blue-marble) imagery +
  topology bump map (via the [three-globe](https://github.com/vasturiano/three-globe) asset set)
- [world-atlas](https://github.com/topojson/world-atlas) (Natural Earth 1:110m) — border polygons,
  decoded by a ~40-line built-in TopoJSON reader
- Vanilla JS modules + import maps — zero build tooling

## Project layout

```
index.html          shell + screens
css/style.css       UI styling
js/main.js          screen flow, HUD, stats
js/game.js          modes, scoring, seeded daily
js/globe.js         Three.js scene, picking, markers, camera
js/locations.js     location database
js/topojson.js      minimal TopoJSON decoder
vendor/             three.js + OrbitControls (pinned 0.160.0)
data/               Natural Earth countries (TopoJSON)
```

## Ideas / contributions welcome

Antipode mode (pin the *opposite* point), multiplayer rooms, country-outline-only
mode, flag quiz rounds, elevation-styled terrain… PRs welcome.

## License

MIT — see [LICENSE](LICENSE). Map data: Natural Earth (public domain).
