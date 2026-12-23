# Pixel View full size: evidence (not for merge)

Evidence for Chorus task c7d190e5 (Pixel View: fit the window to the screen, add the full size toggle and the details panel).

Everything here except the frame rate run was produced from a local production build of the change on `demark/main` at `2a08afbb`, with 20 seeded agents, in headless Chrome 156 driven by Playwright. It was all produced again after the local review's fixes (the scene now sets its height in the next frame, not inside the resize observer's callback). The size measurements with drawn scrollbars, the interaction checks and the resize check were run once more on a build of the PR head `bdf28548`, and all pass; the screenshots and the hidden-scrollbar run are from `e797ecf1`, and the later commits do not change what is drawn at pixel ratio 1 or above. The frame rate run is from before those fixes, with the change built on `demark/main` at `05d4e58d`.

## screenshots/

Light and dark, 1 × pixel ratio on desktop and 2 × on phones.

- `<viewport>-normal-<theme>.png`: normal size
- `<viewport>-normal-details-<theme>.png`: normal size with an agent selected (the window has scrolled to the details)
- `<viewport>-full-<theme>.png`: full size
- `<viewport>-full-details-<theme>.png`: full size with the details panel open
- `phone-390x844-*`, `phone-844x390-*`: phone sizes, where the window always fills the screen

## results/

- `final-measure-classic.txt`, `measure-classic.json`: window, scene area and canvas boxes at 1280 × 720, 1440 × 900, 1920 × 1080 and 2560 × 1440, both sizes, fresh and after live resizes. Scrollbars are drawn and take layout space.
- `final-measure-hidden.txt`, `measure-hidden.json`: the same with the headless default, where scrollbars are not drawn. This Chrome still reserves their 15 px gutter, so the boxes are identical. True overlay scrollbars (macOS) could not be produced here and are not tested.
- `final-checks.txt`, `checks.json`: 113 interaction checks (size button by mouse and keyboard, remembered size, blocked storage, Esc and focus return, notices, details at both sizes, phones, flat view).
  - **One check changed with the review fixes.** The earlier script selected several agents by shrinking the browser to phone size and resizing back, and expected the window to scroll to the details after that. Since `0e18b910` a switch of size does not scroll the window, so that check failed (109 of 110) on a build of `0e18b910`. The script now grows the selection at 640 × 720, the narrowest browser that still shows the normal size, and checks that the details stay in view there. Two new checks cover the switch back from full to normal size: the window stays at its top with the size button in view, and the details are below the scene.
- `final-resize-observer.txt`: the browser's `error` events while the normal size window is resized through seven sizes. Each line ends with the errors seen, and all are empty. Before the fix each resize raised "ResizeObserver loop completed with undelivered notifications".
- `fps-final.txt`, `fps-final.json`: 20-agent frame rate at the 862 px scene and at full size 1920 × 1080, pixel ratio 1 and 2, two rounds in one session, on a software renderer.
- `screenshot-boxes.txt`: the measured boxes behind each screenshot, in capture order.

## harness/

The Playwright scripts that produced the results. They expect a local build on port 8741 and a local Postgres with the seed in `seed.sql`.

## design-renders/

The new `docs/design.pen` frames, rendered with `scripts/design/convert.mjs` and OpenPencil's headless renderer, and the generator that wrote them (`gen.py`). The renderer does not draw the link underline.
