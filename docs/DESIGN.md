# HavaTahmin — Design system

**Mode:** Operate (a tool someone checks before deciding to drive, ski or stay home).
**Direction:** iOS weather vocabulary — the sky *is* the canvas and reflects the location's real
condition and day/night; content sits on dark-tinted glass so white type keeps ≥ 4.5:1 contrast.
**Signature move:** the *Kar analizi* card — one sentence that states when snow starts, how much,
and whether it sticks, backed by four probabilities and a snow-depth projection with its 80 % band.

## Tokens (`css/tokens.css`)
Two layers, mirroring a Figma variable library: primitives (`--p-*`) → semantic roles
(`--text-*`, `--material-*`, `--glyph-*`, `--data-*`, `--space-*`, `--radius-*`, `--type-*`).
Components read only semantic tokens.

| Role | Value |
|---|---|
| Type | System stack (SF Pro on Apple devices). Display 200 weight, −0.04em tracking; body 17px, −0.012em; small text +0.01em |
| Spacing | 4pt grid in rem: 4 · 8 · 12 · 16 · 24 · 32 · 48 · 64 |
| Radius | Card 22, inner 14 (concentric: 22 − 8), control 12, pill |
| Materials | Card `rgba(8,20,40,.28)` + blur 28 / saturate 170 %; bar heavier; sheet heaviest |
| Skies | 14 palettes (7 conditions × day/night), no violet anywhere |

## Motion (`js/motion.js`)
Springs by damping ratio + response (Apple's parameters): default 1.0 / 0.32–0.35 s;
0.8 only after a flick. Sheet uses 1:1 drag with grab offset, rubber-band above the top,
momentum projection `v/1000 · 0.998/(1−0.998)` to decide dismissal, velocity hand-off.
Reduced motion → instant state changes, no falling snow. Reduced transparency → solid materials.

## Components
Segmented control (spring thumb, responds on press, arrow keys) · glass card · metric cell ·
facts list · vote chip · hourly strip · daily range bar · SVG chart with scrubber · bottom sheet ·
toast with retry · skeletons for every async region.

## Copy
Turkish, lead with the outcome ("Kar … başlayıp … sürebilir"), then the why. No filler words,
probabilities rounded to 10 % in glance views, exact in the analysis card.

## Logo
Six-arm snowflake with round caps above a snow-cover drift, on a deep-to-azure sky. It states the
app's two questions: will it snow, and will it stay on the ground. Squircle is a true superellipse
(n = 5, continuous curvature). Generated from code so every arm is exact: `icon.svg` (squircle,
favicon/header), `icons/icon-full.svg` (full-bleed source for iOS/Android, which apply their own
mask), PNG exports 32/180/192/512.
