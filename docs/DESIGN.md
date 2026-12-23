# Design

How the console looks, moves and speaks. `docs/brief.txt` and `CONTRACTS.md` win over this file.

- **[BUILT]**: in the code now: the map page with orders, the driver and zone panels, the AI screens (suggestions, copilot, incidents) and the driver page.
- **[LATER]**: a plan. Do not build any of it yet, not even an empty version.

## 1. The idea
An order that needs you is an Indian kilometre stone: white, with a round top and a painted cap.
Time and distance are measured with a painted kerb: black and white bands of equal size, as on real Indian roads.
Everything else is a plain road map with white sign boards, and it stays quiet.

Rules that follow from it:

1. **A colour has one meaning.** Green = free. Blue = has an offer or a job. Yellow = the person at *this* screen must decide. Red = late. Nothing else may use them.
2. **A shape always says the same thing as the colour.** The page must work in black and white.
3. **A kerb always measures something.** Every band has a known size. A kerb is never decoration.
4. **Errors are ink, not red.** A lost connection is not a late order.
5. **Real data only.** If the page does not know a number, it shows "–" or says so.

**Look:** the map fills the window. The header and the panels are white boards with 12 px corners that float over it, 8 px from the edge. Small things keep 8 px corners, thin soft-grey edges, and the same one soft shadow.
Stones and kerbs keep their 2 px ink: they are the road-sign idea.

## 2. Tokens [BUILT]
Put these in one shared file, `web/src/theme.css`, imported by `main.tsx`. Both pages use only these. Drawing code reads the same hex values from `palette.ts`.

```css
:root {
  --ink: #1c2326;      /* text, main buttons, errors, stones and kerbs */
  --slate: #4f5b61;    /* second text, offline drivers, past trail */
  --free: #006b3f;     /* driver is free */
  --busy: #0b4ea2;     /* driver has an offer or a job; planned route */
  --decide: #f5b700;   /* you, at this screen, must decide */
  --late: #b3121a;     /* late, or will be late */
  --asphalt: #30363a;  /* deadline strip only (later) */
  --white: #ffffff;    /* page, boards, stone faces */
  --land: #eef0ee;     /* map ground, phone page behind the stone */
  --water: #cbe0ef;    /* map water, a soft pale blue */
  --road: #a6b0b5;     /* main roads on the map */
  --road-small: #cdd3d5; /* small roads */
  --rest: #e3e7e7;     /* disabled button, hovered row or outlined button */
  --ink-hover: #38434a;
  --ink-press: #0e1214;
  --line: #d5dadc;        /* around boards and panels, rules between rows */
  --line-strong: #7c878d; /* around controls: inputs and outlined buttons */
  --zone-line: #929ca1;   /* zone borders: grey, so it cannot be read as a state */

  --space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px; --space-6: 24px;
  --corner: 8px;                        /* buttons, inputs and small boards */
  --corner-panel: 12px;                 /* the header, both panels, the latency details */
  --gap-panel: 8px;                     /* between those and the edge of the window */
  --rule: 1px solid var(--line);
  --control-edge: 1px solid var(--line-strong);
  --stone-edge: 2px solid var(--ink);   /* stones and kerbs: the road-sign idea */
  --shadow: 0 2px 10px rgb(28 35 38 / 0.18); /* only on things that float over the map */
  --font: "Overpass Variable", "Segoe UI", "Noto Sans", sans-serif;
}
```

Contrast, calculated with the WCAG formula. Text needs 4.5, marks and the edges of controls need 3.0.

| Colour | white | land | water | main road | small road | rest | Use |
|---|---|---|---|---|---|---|---|
| ink | 15.9 | 13.9 | 11.7 | 7.2 | 10.5 | 12.8 | text anywhere |
| slate | 7.0 | 6.1 | 5.1 | 3.2 | 4.6 | 5.6 | text on white, land, water, rest; marks anywhere |
| free | 6.6 | 5.8 | 4.9 | 3.0 | 4.4 | 5.3 | mark |
| busy | 8.0 | 7.0 | 5.9 | 3.6 | 5.3 | 6.4 | mark, line |
| late | 7.0 | 6.1 | 5.1 | 3.1 | 4.6 | 5.6 | mark; text on white only |
| line-strong | 3.7 | 3.2 | 2.7 | 1.7 | 2.4 | 3.0 | edge of a control, only on white and land |
| line | 1.4 | 1.2 | 1.0 | 1.6 | 1.1 | 1.1 | decoration only: boards and rules |
| decide | 1.8 | 1.6 | 1.3 | 1.2 | 1.2 | 1.4 | always with an ink edge |

Other pairs: ink on yellow 8.9. White on green 6.6, on blue 8.0, on red 7.0. Slate on disabled grey 5.6.
The sea and the busy blue are 5.9 apart, so they cannot be confused.
Red on asphalt is only 1.8, so on the strip red is always inside a white shape. All driver markers have a white edge as well.

**Colour blindness.** Simulated (Machado matrices): the free green and late red become close for protan vision (distance 13.5,
against 100 for normal vision) and are easier for deutan vision (31.5). So colour alone would fail. A free driver is a
small disc; a late driver is an arrow cut by a white band. They never share a shape.

## 3. Font [BUILT]
- **Overpass**, from the npm package `@fontsource-variable/overpass`, version **5.3.1**, licence OFL-1.1 (free, may be self-hosted). It was drawn after US road-sign lettering. Indian signs use Transport Medium (IRC:67); Overpass is the free road-sign font we chose, not a copy of the Indian one.
- Add `import "@fontsource-variable/overpass";` to `main.tsx`. Family name: `Overpass Variable`. Vite serves the files from our own server.
- **No own subset.** The package is already split by script, and the browser only loads the Latin file (39 KB). It has the `tnum` feature (checked), and `×`, `…`, `–`, `−`.
- Put `font-variant-numeric: tabular-nums` on both page roots. It is needed: without it, `1` is much narrower than `0`.
- **Test** (Playwright, after `document.fonts.ready`): at 20 px, `1111111111` and `0000000000` have equal width with `tabular-nums` (measured: 123.2 px both, at 400, 600 and 700). With `normal` they must differ (74.6 and 127.0). The second check proves that Overpass loaded and not a fallback.

| Use | Size / line height | Weight |
|---|---|---|
| Dispatcher small: table heads, hints, latency | 13 / 18 | 400, heads 600 |
| Dispatcher text, table numbers, buttons | 15 / 20 | 400, numbers and buttons 600 |
| Dispatcher titles (section, panel, order status) | 17 / 22 | 700 |
| Dispatcher header sentence, clock time | 20 / 24 | 600 |
| Driver small: hints, coordinates | 16 / 22 | 400 |
| Driver text | 18 / 24 | 400, values 600 |
| Driver cap title, buttons, second facts | 22 / 26 | 700 |
| Driver one giant number | 56 / 56, its unit 24 | 700 |

Sentence case everywhere. No all-caps, no letter spacing, no text below 13 px. Three clear steps: 17 title, 15 body, 13 small.

## 4. Shapes
All shapes are SVG path strings in one file, `web/src/shapes.ts`. The map (`new Path2D(d)` on a canvas), the table heads and the
phone all draw from the same strings, so they cannot disagree. Parts are painted in the order given.

### 4.1 Driver markers [BUILT]
Grid 32×32, centre (16,16). "White edge" is part of the shape. Draw at 2× and call `addImage(name, data, { pixelRatio: 2 })`.
A disc of radius r: `M{16-r} 16a{r} {r} 0 1 0 {2r} 0a{r} {r} 0 1 0 {-2r} 0Z`. A diamond of half-size h: `M16 {16-h}L{16+h} 16L16 {16+h}L{16-h} 16Z`.

| State | Parts, bottom to top | Turns? |
|---|---|---|
| Free | disc 9 white, disc 7 green | no |
| Offered | diamond 14 white, diamond 11 blue, diamond 6 white | no |
| Busy | `M16 4L25 26L16 21L7 26Z` stroked 4 px white with round joins, then filled blue | yes, north is up |
| Busy, direction unknown | disc 11 white, disc 9 blue, disc 3.5 white | no |
| Offline (any status) | disc 10 white; line `M7 25L25 7` white 7 px; disc 6.5 white with 3 px slate stroke; line `M8 24L24 8` slate 3 px | no |
| Late (busy, and its order is late) | busy arrow in red, then white band `M9 15.5H23V18.5H9Z` | yes |
| Late, direction unknown | disc 11 white, disc 9 red, white "!" `M14.5 9.5H17.5V17.5H14.5ZM14.5 19.5H17.5V22.5H14.5Z` | no |
| Selected ring (driver of the open order) | disc 14.5 stroked 3 px white, disc 14 stroked 2 px ink; drawn under the marker | no |

- Offline wins over every other state, because the position is old. A late order of an offline driver still shows in the list and on the strip.
- Draw order: offline 0, free 1, busy 2, offered 3, late 4 (`symbol-sort-key`; higher is on top).
- One size at every zoom.
- The unknown-direction mark is a dot, not the bar the panel wanted. A disc with a bar looks like the No Entry sign.

### 4.2 The kilometre stone [small stone BUILT, full stone LATER]
- **Full stone, 72×40.** Outline `M1 39V17Q1 1 17 1H55Q71 1 71 17V39Z`, white fill, 1.5 px ink edge. The cap fills y 0–12 inside the outline. Two centred lines at 13 px: order name (700, baseline y 24) and the fact (400, baseline y 36).
- **Small stone, 24×24.** Outline `M1 23V11Q1 1 11 1H13Q23 1 23 11V23Z`, cap y 0–16.
- **Needs a driver:** yellow cap, ink ring in the cap (an empty seat). Small: centre (12,8.5), radius 3.5, stroke 2. Full: centre (36,6.5), radius 3, stroke 1.5.
- **Will be late, or is late:** red cap, white "!". Small: `M10.5 3.5H13.5V9H10.5ZM10.5 10.5H13.5V13.5H10.5Z`. Full: `M35 2.5H37V7H35ZM35 8.5H37V10.5H35Z`.
- If an order is both without a driver and past its deadline, it stays yellow, because you must act. Its words say "8 past due".
- An order that is on time never gets a stone.

### 4.3 The phone stone [BUILT]
The width of the page minus 12 px on each side (336 at 360). 2 px ink edge, top corners 40 px, bottom corners 8 px, white face. Cap 72 px high, its colour is the driver's state (section 7.2).
The cap mark is the marker shape from 4.1 in one colour, 32 px, without its white edge: disc 7, diamond 11, or arrow. White on green and blue, ink on yellow. A yellow or white cap has a 2 px ink line under it.

### 4.4 The kerb [BUILT]
Bands of ink and white, starting with ink at the left. **The left end is always "now" or "here".** What is left is drawn; it slides left as time or road is used up.

| Kerb | Height | One band |
|---|---|---|
| Phone, time to answer | 12 | 5 seconds (30 s = 6 bands) |
| Phone, road left on this leg | 12 | 500 m; if the leg is over 15 km, 5 km |
| Map scale | 8 | one fifth of the distance written next to it |
| Deadline strip [LATER] | 8 | 5 simulated minutes |

**Build of the phone kerb:** an outer box with `overflow: hidden` and a 2 px ink line at the bottom. Inside, a full-width piece with
a 2 px ink border and `repeating-linear-gradient(90deg, ink 0 b, white b 2b)`, where `b` is the band as a percentage of the full length.
Move it with `transform: translateX(-used%)`. Its right border shows where the kerb ends. Do not use `scaleX`: it would change the band size.
Full leg = `remaining_m / (1 - progress)`. When it is not known, or the driver has arrived, show no kerb.

## 5. Components [BUILT]
- **Header (dispatcher), 48 px.** A floating white board. No dark bar.
- **Latency line:** a quiet button in the header, "Update latency p95 342 ms", 13 px slate. Over 2 seconds the number is ink, weight 700, not red. A click opens a 264 px box under it with p50, p95, the count and the target. Escape or a click outside closes it and focus goes back to the button. Escape closes only the box, not the right panel.
- **Order names:** people read "Order 2"; the data, the calls, the links and the copilot check keep `O00002` (`web/src/orderName.ts`). This covers rows, titles, links, server messages and copilot answers. The driver's own note is shown as written.
- **Hover and selected:** a row gets a grey fill on hover. The selected order row has a 2 px ink edge; the picked driver row is white on ink; the open zone's table row is grey and bold.
- **Connection mark:** an unbroken ink line, 20x4 px, for live; the same line with a 6 px gap in the middle while connecting or reconnecting. Words next to it. While reconnecting, the whole item is white on ink. Not green: green means a free driver.
- **Table:** no outer border and no stripes. Rows 28 px with a rule between them. Names left, numbers right. The last row, "All drivers", has a `--line-strong` line above it and weight 600.
- **Zone board:** white, `--shadow`, 8 px corners, padding 2x8, 13/18. Name 700, "12 free" 400, 8 px gap. It sits 6 px inside the top left corner of the visible part of its zone, and is hidden when that part cannot hold it. A click on it opens the zone; while a point is being picked it places the point. It sits inside the map's own event area, so dragging and zooming work on it, and a driver next to it stays clickable.
- **Buttons.** Dispatcher: at least 36 px high, padding 0 12. Phone: 64 px in the dock, 56 px in the page. Corners 8 px.

| State | Main (ink) | Outlined |
|---|---|---|
| Normal | ink, white text | white, 1 px `--line-strong` edge, ink text |
| Hover | `--ink-hover` | `--rest` fill |
| Pressed | `--ink-press` | `--road-small` fill |
| Focus | 3 px ink outline, 2 px away from the button (white outline when on ink) | same |
| Disabled | `--rest`, slate text, no edge, default cursor | same |
| Working | disabled, and the words change ("Assigning…") | same |

- **Inputs:** white, 1 px `--line-strong` edge (ink when wrong), 36 px high on the dispatcher page, same focus as buttons. The label is above and always visible. The error is under the field, with the ink "!" mark.
- **Notice:** a white board with a 1 px `--line` edge, padding 12x16, `--shadow` when over the map. No coloured side stripe. An error starts with an ink "!" mark (16 px) and weight 600. A notice with an action has an outlined button on the right.
- **Empty and loading:** one plain sentence in the place where the content will be. No spinner, no grey blocks, no drawing.
- **Zoom buttons and attribution (MapLibre):** 32 px, white, `--line` edge, 8 px corners, `--shadow`. The attribution text stays; the licence needs it.
- **A name that opens something** (order ID, driver ID, zone name in the table): underlined ink text, at least 24 px high.
- **Tab icon:** the small stone with a yellow cap.
- **Shadow:** only on what floats over the map: the header, both panels, zone boards, pins, zoom buttons, attribution and notices.

## 6. Motion [BUILT]
| What | How |
|---|---|
| Markers move | as today: 1250 ms, straight, new data at most every 33 ms, 500 ms when nothing moves |
| Arrows turn | 300 ms, linear, the short way round |
| Phone kerb | moves every 200 ms with the timer, no transition |
| Header numbers, table | change at once, twice a second; zone counts once a second |
| Right panel | slides in 24 px with a fade, 180 ms, when a panel opens. Not when one panel replaces another or its content changes. Closes at once |
| Map, when the right panel opens or closes | moves in 200 ms so the zones stay in the free part; never after the dispatcher has panned or zoomed |
| Everything else | does not move. No pulse, no flashing |

**Direction of a busy arrow.** The contract sends no heading to this page, so we calculate it from positions. Each driver keeps `anchor`, `heading` and `candidate`:

1. First point: `anchor` = point, `heading` = unknown.
2. A point that made the marker jump (`moveTo` did not slide): start again from step 1.
3. New point less than 25 m from `anchor`: change nothing.
4. Otherwise take the bearing from `anchor` to the point, and set `anchor` = point.
5. `heading` is unknown, or the bearing is within 60° of it: use the bearing, clear `candidate`.
6. A bigger turn: if `candidate` exists and is within 60° of the bearing, use the bearing and clear `candidate`. If not, `candidate` = bearing and wait.

This stops one bad GPS reading (20–80 m off) from spinning an arrow. Calculate it for all drivers, so an arrow is right as soon as a driver becomes busy.
Unit tests: straight road, a 90° turn, a U-turn, standing still with noise, one 80 m spike, a jump.

**Map layer:** one `symbol` layer. `icon-allow-overlap: true`, `icon-ignore-placement: true`, `icon-rotation-alignment: "map"`, `icon-rotate` from the data. No text in it, so no font files are needed. Add the images again on every `style.load`.
**Reduced motion** (`prefers-reduced-motion`): markers step to each new point, arrows snap, the countdown kerb moves once a second, the panel does not slide and the map moves at once.
**Budget:** 95% of frames under 20 ms with 50 drivers on the demo laptop. Measured on 23 Dec: 95% under 6.2 ms, still and panning, slowest 12.1 ms. Update latency must not be worse than before. If the symbol layer is slower than the circles, keep the circles and say so. After the floating panels (same day, fake backend, 50 drivers, 1366x768, order panel open): 95% under 6.2 ms still and panning, the same as before them.

## 7. Screens
### 7.1 Map page [BUILT]
The map is the whole window. Everything else floats on it.
```
0 8      328 336                                  1030 1038     1366
| [ Fleet Dispatch Console  2 orders need a driver.   latency  clock  Live ] |  48
|                                                                            |
| [ Orders  [Create order] ]  [Copilot][Incidents 2]        [+] [ Order 12 ] |
| [  Needs a driver     2  ]        |North Zone 12 free|    [-] [          ] |
| [  # Order 12   due in 20]        |Central Zone 9 free|       [          ] |
| [  Will be late       3  ]        |South Zone 6 free  |       [          ] |
| [ Drivers by zone        ]        |OMR Zone 4 free    |       [          ] |
| [ 50 of 50 drivers online]  # # # 3 km             attribution[          ] |
```

**Header:** title, then the sentence at 20 px: "2 orders need a driver. 3 will be late.", or "Every open order has a driver and none is late." Then, pushed right, the latency line, the clock and the connection (at least 116 px wide).

**Left panel, 320 px, top to bottom:**
1. *Orders* (section 8). It takes the height that is left and scrolls inside.
2. *Drivers by zone.* One table that is also the key to the map. Columns: name (takes the rest), Free 46, Offered 54, Busy 46, Offline 50. Each head has the marker shape (18 px) above its word. A zero is slate, weight 400. Zones run north to south, sorted by the north edge of the polygon (the layout of an Indian distance sign, IRC:67). Hint: "Offline means no GPS for 10 seconds."
3. "50 of 50 drivers online. 31 free." The `<span class="figure">` stays: `check-resilience.mjs` and a test read it.

**Zone counts** are made in the page, once a second: take each driver's last position, find the first zone polygon that contains it, and count by state. `/api/zones/summary` and `zone_id` exist in the contract, but `locations` has no zone. Drivers outside every zone, or without a position, go in a row "No zone", shown only when it is above 0. So the rows always add up to "All drivers". An empty polygon contains nobody and must not crash.

**Map:**
- *Free part of the map:* what no panel covers (`mapFrame.ts`). The zones are fitted into it with 16 px to spare when they first load, and again when the right panel opens or closes. Once the dispatcher has panned or zoomed by hand, the map no longer moves by itself. Zoom buttons, scale, attribution, notices and zone boards all stay in the free part.
- *Street map colours.* Change the loaded style once, next to `withoutRoadShields`:

| Layers in the `positron` style | Change |
|---|---|
| `background` / `water`, `waterway` | `--land` / `--water` |
| `highway_major_inner`, `highway_major_subtle` | `--road` for class `trunk` and `primary`, else `--road-small` |
| `highway_motorway_inner`, `highway_motorway_subtle`, `highway_motorway_bridge_inner`, `tunnel_motorway_inner` | `--road` |
| all `*_casing` of roads | `--land` |
| `highway_minor` | `#dfe3e3` |
| `building`, `highway_path`, `boundary_3`, `landuse_residential`, `landcover_wood` | remove |
| all labels (`symbol` layers) | text `--slate`, white halo 1 px without blur |
| `label_other` | also 12 px and no capitals |

  Skip a layer that does not exist, so a change at OpenFreeMap cannot break the page. Why: drivers can only be on roads, so roads are what the dispatcher reads.
- *Zone borders:* 1 px `--zone-line`, only between two zones. No outer box and no fill. The line lies under the water of the street map, so it ends at the coast (and is hidden where it crosses a lake). Without the street map there is no coast, so the full line shows.
- *Zone boards:* HTML markers inside their zone (section 5), updated on the map's `move` event.
- *Order pins:* a small white board "Pickup" or "Drop-off" above an ink dot, for the open order or the order being created.
- *Scale:* MapLibre's scale control, bottom left, restyled: five kerb bands, 1 px ink edge, the number above.
- *Notices:* over the sea, at the top right of the free part, 56 px from its edge, max width 312. The street-map notice: bottom right of the free part, 52 px up, max width 340. While the right panel is open, the top notice moves to the left, under the two buttons.
- *Missing tiles:* a street map tile that fails is asked for again after 1, 3 and 10 seconds. Then the street-map notice shows.

**Every state in the code**

| State | What shows |
|---|---|
| Connecting, no snapshot | "–" in all number cells and in the sentence; "Waiting for orders…"; notice "Waiting for driver positions…" |
| Live | as above |
| Reconnecting, with drivers | drivers stay where they were; notice; connection item white on ink; "Connection lost. This list may be out of date." |
| Reconnecting, never connected | notice "The server is not answering. Trying again…" |
| Server error | notice with the server's words |
| 0 drivers / all offline | the two existing notices |
| No open orders | "No open orders. Create one, or start a scenario." |
| Clock unknown, paused, stopped | existing words in the clock; no deadline can be set while unknown |
| Zones loading / failed / none | the "All drivers" row stays; under it the existing words; failed has "Try again" |
| Latency: none / over 2 s | the line says "p95 –" / a heavier number. The box has the existing words, and over target adds "Slower than the 2 second target." Not red |
| Map loading / no WebGL | existing words, centred in the map area |
| Street map failed | plain `--land` ground; zones and drivers still work; "Load street map" |

At other widths: the panels stay 320 and the free map grows. Smallest supported size is 1366x768.

### 7.2 Driver page [BUILT]
```
| Arun K  D0001            === Online |  48, sticky, white, rule
|  /-------------------------------\  |  12 margin
| |  <>  New order 1                | |  72 cap, yellow
| |---------------------------------| |
| |  24 s                           | |  56 giant number
| |  ##__##__##                     | |  12 kerb
| |  Pickup      2.2 km away        | |  22, bold
| |  Deliver by  09:40              | |  22, bold
| |  Drop-off    13.0418, 80.2341   | |  16
|  \_______________________________/  |
| [ Reject 96 ]  24  [   Accept     ] |  dock: 12 + 64 + 12 + safe area
```

- Page ground `--land`, max width 480, centred. There are no cards. The stone is the only framed thing.
- **Dock:** fixed at the bottom, white, a rule on top, padding 12 plus `env(safe-area-inset-bottom)`. Add `viewport-fit=cover` to the viewport tag. The page gets the same space at its bottom. No dock when there is no action.
- **Order buttons:** Reject outlined, 96 px; gap 24; Accept ink, the rest (216 at 360). No red or green buttons: those colours have other meanings.
- **Facts:** label slate 18, value on the same line, 8 px between rows. Coordinates are small, because a driver cannot use them; the contract has no address.

| State | Cap | Face | Dock |
|---|---|---|---|
| Loading / server not reachable | white | existing words | – / "Try now" |
| Driver not found, storage blocked | white | existing words | – |
| Not taken over, or taken over elsewhere | white, "Take over this driver" or "Taken over in another tab" | existing words | "Take over" / "Take over again" / "Taking over…" |
| Free | green, disc, "Waiting for an order" | existing words | – |
| Offer | yellow, diamond, "New order 1" | seconds, kerb, facts | Reject, Accept |
| Offer, time is up | white, "Time is up" | existing words | – |
| To pickup / to drop-off | blue, arrow, "Drive to the pickup" and "Step 1 of 2" | distance, "to the pickup", kerb, Order, Deliver by, "Delivery" with "expected 09:26" (the time at the drop-off, also in step 1), coordinates | "Picked up" / "Delivered" |
| Same, route loading or failed | same | existing words at 22 px instead of the number, no kerb | same button |
| Same, arrived | "At the pickup" / "At the drop-off" | no number, no kerb, no sentence: the cap says it | same button |
| Same, `at_risk` | same, plus a red band under the cap, at least 40 px (it may wrap): white "!" and "Late, delivery expected 09:52" | the Delivery row is left out; a row "Delay", "15 min" shows when `delay_min` is above 0 | same |

A white cap means "this phone is not in charge of a job": an unpainted stone. The order button appears only when `leg` exists, as today.

**Pressing before arrival.** If the driver has not arrived and is more than 100 m away, or the distance is unknown, "Picked up" and "Delivered" ask first.
The dock grows upward: the question, then "Yes, picked up" (outlined, full width), then "Go back" (ink) **in the place of the button just pressed**. So a double tap opens and closes the question and does nothing else. If the phase changes, the question closes.

**Read aloud.** Texts with a number that keeps changing (the offline band, the early question) are not live regions. A visually hidden message says the change once: "You are offline. The page reconnects by itself.", "You may not be there yet. Choose yes or go back."

**Under the stone**
- *Connection.* Online is one word in the top bar. Every other state is a band under the top bar. Offline: white on ink, broken line. "Connecting…" and "Online. Sending 5 updates…": white, ink text. The dock does not move, so the buttons stay under the thumb.
- *Notices, paused, no position:* boards between the top bar and the stone, 12 px apart. "Close" is 64×48. The notice "This driver was taken over in another tab." is left out when the stone says it; "Not confirmed by the server: …" always shows.
- *Report a problem:* one outlined button, 56 px, below the stone. It opens the existing form in place, scrolled into view without animation, and then says "Close report". The form closes when the note is saved; if saving fails, it stays open with the text. Hidden during an offer, but kept in memory so typed text is not lost; if it was listening, listening stops. While listening, the speak button is ink.
- *Give back to the simulator:* outlined, 56 px, only when free or while releasing. Disabled when offline, with the existing hint.

Check at 360×640: with no notice, the offer's number, both bold facts and the dock are visible without scrolling. Also check 320 px width: no sideways scroll.

## 8. Orders and the right panel
**Frame:** header 48 and both panels 320 wide, floating 8 px inside the window over a full-window map. The deadline strip (later) goes at the bottom.
The panel shows one thing at a time and has a title and "Close" (Escape works, and first cancels map picking). Focus moves to the title, and back to where it came from on close.

**[BUILT]**

| Screen | Layout | Filled from | Empty / error |
|---|---|---|---|
| **Orders** (left panel) | Three groups with counts; headings stay visible: Needs a driver (nearest deadline first), Will be late (worst first), On time (least spare first). Rows 52 px in two lines: small stone (first two groups only), order name, driver ID, fact right ("due in 20", "8 past due", "12 late", "14 spare", "No ETA yet"); drop-off name under them | `snapshot.orders`, then `order.*` events; the late rule of CONTRACTS.md 2.1 against the page's simulated clock | "No open orders. Create one, or start a scenario." Lost connection: list stays with a hint |
| **Create order** (panel) | "Pickup" and "Drop-off": type "lat, lng", or "Pick on map" and click. "Deliver by": time, plus +30, +45, +60 min | `POST /api/orders` | Errors under each field; the server's message under the button; values are kept |
| **Order** (panel) | From the top: status in words, offer countdown in real seconds, the top 3 suggestions, "Choose another driver", then pickup, drop-off, driver and times, and "Cancel order" while not assigned. "Choose another driver" is closed at first; it holds "Assign to D0007" (stays in sight while the list scrolls) and the online free drivers, nearest first in a straight line (at most 20 listed). A click on a free driver on the map opens it with that driver picked; closing it forgets the choice | `Order`, `offer.expires_at` | 409 and other refusals: the panel stays open with the server's words and what to do next, scrolled into view |
| **Zone view** (panel) | A zone name in the table, or a click on its board. Drivers by state; orders by status (needs a driver, assigned, on the way, delivered) with how many will be late; the open orders, late first; the drivers, free first (at most 50 listed). Each row opens its order or driver | The live state of the page: drivers by where they are (as in the table), orders by `zone_id` (where they are delivered), late by the rule of CONTRACTS.md 2.1. `/api/zones/summary` is not used, so the panel cannot disagree with the rest of the page | "No open orders in North Zone." "No drivers in North Zone." Zones not loaded: message and "Try again" |
| **Driver** (panel and map) | A click on a driver when no other mode waits for it, or an ID in the order and zone panels. Name, ID, state (and "driven from a phone"), current order, time of the last position, a key for the two lines. Map: route 5 px blue with a white edge; last 30 minutes 3 px slate, dashed 2–2, under the route; the driver has the selected ring | State, order and position from the live feed; lines from `/drivers/{id}/route` and `/trail?minutes=30`, read on opening, every 5 s, and when the status or order changes | "No route now." "No movement in the last 30 minutes." Error: message and "Try again", the last good lines stay |
| **Top 3 suggestions** (in the Order panel, above "Choose another driver") | Asked once when an order without a driver is opened, again only with "Ask again" or "Try again". Each: rank, driver ID and name, "Assign", "6.5 min to pickup, 2.1 km, 22 spare" ("4 late" when the slack is negative), reason. Pointer or focus on one rings that driver. Who ranked: "Ranked by: AI", "Ranked by: Nearest driver rule", or "AI did not answer. Ranked by nearest driver." Assign sends source `ai` or `rule`. A driver who is no longer free has "Assign" disabled and says why | `POST …/suggestions` `{"mode":"ai"}` | Loading: "can take up to 25 seconds", the driver list works meanwhile. "No free driver is online." Error with "Try again". Closing cancels the request |
| **Copilot** (button "Copilot", top left of the map) | Answers above, one input (1 to 500 characters) at the bottom. Driver and order IDs listed by the reply and known to the page are links. Under each: "From live data at 09:13:36. Looked up: late orders in North Zone." ("Asked at …" for a refused answer, "No live data was looked up" without tools). Answers and typed text survive closing | `POST /api/copilot` | Three example questions. Loading: "up to 40 seconds". Error: the message, the question stays. Rejected: the server's sentence, plain. Rule fallback: "The AI was not available. A simple rule answered." |
| **Incidents** (button "Incidents 2", list and one incident) | Newest first. One: type, place, delay, driver (link), time, "Read by" AI or keyword rule, the raw note in quotes, affected orders with current ETA and "+15 min". On the map a white 20 px square board with an ink "!", up and right of the place so the driver stays visible; a click opens it | `snapshot.incidents`, `incident.created`, `order.eta_updated` | "No incidents reported." A new one is a notice with "Show" over the map (errors come first); focus does not move. A delayed order's row says "Delayed by I00003", its panel links the incident |

**[LATER]**

| Screen | Layout | Filled from | Empty / error |
|---|---|---|---|
| Order list additions | Order holds while the pointer or focus is inside, then "2 changes waiting". Orders delayed by one incident sit under one line: "I00003, traffic: 4 orders" | `incidents[].affected_order_ids` | – |

The zone table has no "Orders" column: at 320 px the zone names would not fit beside a fifth number. Orders per zone are in the zone view.

Map clicks while the create form is open do nothing except place the point being picked, so a half filled order is not lost.

Late driver tags on the map: at most 5 white boards, "12 late", worst first. The others keep their red arrows, and all are in the list.
Notes, names and AI text are untrusted: show them as text, never as HTML.

### 8.1 Deadline strip [LATER]
An asphalt road with a thin kerb as its time scale. 1366×112, from the top: kerb 8, gap 4, stone lane 40, gap 4, stone lane 40, tick lane 16. Both are used: the road carries the orders, the kerb measures them. The kerb stays 8 px high so it does not beat the stones.

- **Scale:** 12 px per simulated minute, so one kerb band is 60 px. "Now" is a post at x = 160, 6 px wide, banded, full height, with "Now" beside it. About 100 minutes ahead are visible. A time label ("09:30") every 30 minutes in the tick lane.
- **Position:** the left edge of a stone or tick is the order's `deadline`.
- **On time:** a white tick, 2×12, in the tick lane, and a white 4 px dot at its ETA. No label. Ticks may merge into a number.
- **Will be late:** red stone, "Order 12", "12 late". A white 2 px line runs right to a red 8 px dot with a white edge at the ETA.
- **Needs a driver:** yellow stone, "Order 31", "due in 20". No line: there is no ETA, and we do not guess.
- **Assigned, no ETA yet:** a hollow tick. The list says "No ETA yet".
- **Crowded:** place by deadline. Use a full stone if one of the two lanes is free; if not, a small stone; if that does not fit, move the small stone right by up to one band (60 px). If there is still no room, a counter with its kind, "+3 late" or "+2 need a driver", which opens that group in the list. Late and driverless stones never merge with ticks or with each other's kind.
- **Past the deadline:** left of the post, small stones, worst first, 12 places, then the same kind of counter.
- **More than 100 minutes away:** "6 later" at the right end.
- **Nothing is ever only here.** Every order is also a row in the list, and that list never folds. So no late or driverless order can disappear.
- **Motion:** one parent moves left in whole pixels, at most 4 times a second. Paused clock: it stands still. Every stone is a button; the small ones are 24×24, the smallest allowed target.
- **Empty:** the road, the kerb and "No open deadlines."

### 8.2 Decided for the contract
1. An incident carries `affected_order_ids`, also in the snapshot.
2. Orders have `pickup_label` and `dropoff_label`: the nearest road name, or the zone name.
3. No times on the trail line.
4. An order with no driver is at risk once its deadline has passed.
5. No assignment history list.

## 9. Words [BUILT]
Every text in the code stays, except these. Update tests on purpose, never by loosening them.

| Where | Now | New | Why | Test that changes |
|---|---|---|---|---|
| Header | "50 of 50 online" under "Drivers" | "50 of 50 drivers online. 31 free." | It left its section, so it needs the noun | `DispatcherApp.test.tsx`: "of 2 online" becomes "of 2 drivers online" |
| Table head | "Offer sent" | "Offered" | Fits its column | – |
| Table head | "Offline, faded" | "Offline" | The mark is now a slashed ring, not a faded dot | – |
| Section titles | "Drivers", "Zones" | "Drivers by zone" | One table | – |
| Zone names | one comma list | one table row each, full name ("OMR Zone") | – | none: "OMR Zone" is still found once |
| Zone board | "North Zone" | "North Zone", "12 free" | Shows where the free drivers are | – (map is mocked) |
| Phone offline band | "1 is not GPS." | "1 step or note not sent yet." | A driver does not think in GPS items | – ("Offline. N updates waiting." stays) |
| Late job | "09:52 (late)" | band "Late, delivery expected 09:52" | Seen at a glance; without "delivery" it reads as the pickup time | `JobCard.test.tsx` |
| Expected time | "Expected", "09:26" | "Delivery", "expected 09:26" | It is the delivery time, also on the way to the pickup | `JobCard.test.tsx` |
| Arrived | "You are at the drop-off." under "Drive to the drop-off" | cap "At the drop-off" / "At the pickup" | Said once, and true | `JobCard.test.tsx` |
| Problem button, form open | "Report a problem" | "Close report" | Says what the press does | `ReportProblem.test.tsx` |
| Early press | – | "Still 2.0 km away. Picked up anyway?", "Yes, picked up", "Go back" | Stops a false status | `DriverApp.test.tsx`: answer the question after "Picked up" and "Delivered" |
| Same, drop-off | – | "Still 2.0 km away. Delivered anyway?", "Yes, delivered", "Go back" | same | same |
| Same, no distance | – | "The distance is not known. Picked up anyway?" (or "Delivered anyway?") | same | same |
| Release hint | "Finish or reject the order first." | removed; the button shows only when free | One less grey button | – |
| Orders, dispatcher page | "O00002" | "Order 2" | Easier to read and say | `OrdersPage`, `panels` and `ai` tests |
| Driver list in the order panel | heading "Choose a driver", always open | button "Choose another driver" | Suggestions come first | `OrdersPage` and `ai` tests press it |
| Suggestions loading | "choose from the list below now" | "choose another driver below now" | Matches the button | – |

Must not change: "Live", "Connecting", "Reconnecting", "Paused", "p95", region "Update latency", timer text "30s" and its label, "Accept", "Reject", "Picked up", "Delivered", "Take over", "Waiting for an order", "Time is up", "Driver not found", "Send note", "Speak a note", "Stop listening".
On the ASCII sketch the table says "North"; the real table says "North Zone".

Style: short sentences, "will be late" not "at risk", minutes as "12 late", "14 spare", "due in 20". Words are never cut to "Err" or "N/A".

## 10. What we don't do
- No dark header, dark mode, gradients, glass, coloured side stripes, pills, stat tiles, charts, clusters, pulsing dots or fade-ins.
- No kerb, stone or road texture that does not carry a number or a state. No painted autos.
- No red for errors, for Reject or for slow latency. No green for Accept or Live.
- No Tamil on the boards. Real local signs often have it, but the contract has no Tamil names and we would have to invent the list.
- No sound, swipe or press-and-hold. No map on the phone.
- No new UI library. The font is the only new package; it needs one line in `DECISIONS.md`.

## 11. How it was decided

This records the first round. Later the look was softened (sections 2 and 5): ink edges stayed only on stones and kerbs.
**Votes:** dispatcher 2 (from motion and driver), critic 1 (from dispatcher), visual 1 (from critic), motion 1 (from visual), driver 0. Four of five was needed, so the judge decided.

**Base:** the dispatcher's proposal. It has the clearest rule for what stands out. Added: the kerb from motion, the stone and boards from visual, the crowding rule from visual and motion, the header sentence and white marks from the critic, the phone as one stone and the early question from the driver.

**Conflicts settled**

| Question | Decision | Reason |
|---|---|---|
| Yellow | Only for the person at this screen. Offered driver on the map: white diamond, blue edge | The dispatcher can do nothing while a driver thinks |
| Asphalt or kerb | Both, one object, kerb 8 px | Each does a different job |
| Is the kerb real? | Yes | IRC:35-2015, 14.3.5: traffic-island kerbs get black and white stripes 500 mm wide |
| Crowded stones | Shrink, move, then a counter with its kind | A counter without a kind hides what matters |
| Header | One sentence; the key and counts are the table | Same number shown once in each place it is used |
| Red lateness line | White line, red dot with white edge | Red on asphalt is 1.8 |

**Vote notes.** MUST CHANGE, all five taken: one meaning for yellow; group orders by incident; "Deliver by" and "Late" on the phone; white line and no merging on the strip; thin kerb with a source.
KEEP, all five taken, two with a change: early question; counters with a kind; shrinking stones (small stones may also become a counter, see 8.1); white zone boards (outside the strip first, then pinned); the same stone everywhere.
**Refused:** a 500–800 ms lock after each step. The early question already makes a double tap harmless, without a hidden timer. Also refused: "All steps sent" shown all the time; only problems are shown.

**Changed by the judge because it could be any other app**

| Was | Now |
|---|---|
| Pale default street map | Roads first; paths, buildings and borders removed |
| Colour legend list, "50" as a big figure, zone names as text | One table: key, counts and zones, set like a distance sign |
| Green dot for "Live" | Unbroken or broken road line |
| Plain progress bars on the phone | Kerbs with bands of known size |
| White rounded cards on grey | One stone, everything else flat |
| Notices with an orange side stripe | White sign boards with an ink edge |
| Default scale bar, zoom buttons and blue tab icon | Kerb scale, plain buttons, stone icon |

**Opened by the judge**
- IRC:35-2015, *Code of Practice for Road Markings*, 14.3.5 and 14.3.6: https://law.resource.org/pub/in/bis/irc/irc.gov.in.035.2015.pdf
- IRC:67-2012, *Code of Practice for Road Signs*. Table 8.3: sign colours (city roads blue with white, village roads white with black). Annexure III, item 7: place names left, kilometres right on the same line. https://www.sir.advancedleadership.harvard.edu/s/ircgovin0672012.pdf (a 2022 edition exists; not opened)
- Milestones with a white base and a coloured cap; real cap colours mean the type of road, ours mean the state of an order: https://www.orissapost.com/why-do-roads-in-india-have-colored-milestones
- The npm package files of `@fontsource-variable/overpass` 5.3.1, and the street map style: https://tiles.openfreemap.org/styles/positron

**Opened by the panel** (their reading, not checked again)
- Colour used sparingly, alarms as shape + colour + text: https://www.isa.org/web/acom/article/the-high-performance-hmi
- Colour is never the only code; no flashing: https://rosap.ntl.bts.gov/view/dot/92012/dot_92012_DS1.pdf
- Direction in the symbol made controllers faster: https://hf.tc.faa.gov/publications/2010-moving-toward-an-air-traffic-control-display-standard/full_text.pdf
- Unassigned jobs have their own fixed place: https://help.servicetitan.com/commercial/docs/use-the-job-tray-on-the-daily-dispatch-board
- Large, well separated targets, readable in 2 seconds: https://developers.google.com/cars/design/design-foundations/visual-principles
- Targets of at least 24 px: https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html

**Not proven yet:** marker shapes, stones and kerbs were drawn once at real size on the three map colours and could be read. The full pages, the frame budget, sunlight reading and a strip with 40 orders were not tested.
