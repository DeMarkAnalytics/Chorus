# The LineShaft brand

How to write the name, how to use the logo and the colors, who may use them, and how to replace them.

All files are in [`public/brand/`](../public/brand/). No file, folder or color name contains the product name, so a new
name or a new logo changes the content of the files and never their names.

The app takes its name, links, logo, colors and icons from this folder. In code, `src/lib/brand.ts` has the name, the links
and the addresses of the pictures, and `src/components/brand-logo.tsx` shows the logo.

## The name

Write **LineShaft**: one word, with a capital L and a capital S, in every text.

| Right | Wrong |
|---|---|
| LineShaft | Lineshaft, Line Shaft, LINESHAFT, lineshaft |

In running text, use the font of that text. Only the logo has its own letters. They are shapes, so nobody needs the
font (Barlow SemiBold) to show the logo.

## The logo

| | Use it | Files |
|---|---|---|
| <img src="../public/brand/icon.svg" height="64" alt="Icon"> | **Icon**, 64 px and larger | `icon.svg` |
| <img src="../public/brand/icon-small.svg" height="32" alt="Small icon"> | **Small icon**, 16 to 48 px. It has no small holes, and a larger mark and dot. | `icon-small.svg` |
| <picture><source media="(prefers-color-scheme: dark)" srcset="../public/brand/mark-on-dark.svg"><img src="../public/brand/mark-on-light.svg" height="48" alt="Mark"></picture> | **Mark**: the shape without the tile and without the name | `mark-…svg` |
| <picture><source media="(prefers-color-scheme: dark)" srcset="../public/brand/logo-on-dark.svg"><img src="../public/brand/logo-on-light.svg" height="40" alt="Logo"></picture> | **Logo**: the mark and the name | `logo-…svg` |
| <picture><source media="(prefers-color-scheme: dark)" srcset="../public/brand/name-on-dark.svg"><img src="../public/brand/name-on-light.svg" height="24" alt="Name"></picture> | **Name alone**: where the mark is already next to it, or where the logo would be too small | `name-…svg` |

Logo, mark and name each have three files:

- `…-on-light.svg` for light backgrounds.
- `…-on-dark.svg` for dark backgrounds, and for the green of the brand.
- `…-one-color.svg` for places with one color. It takes the text color around it when the SVG is part of the page. In an
  `<img>` it is black.

The icon has one version for light and dark. Do not put it on its own green; use the mark or the logo there.

### Free space

Keep free space of half the logo's height on every side. A logo that is 64 px high needs 32 px. The same rule holds for
the mark. No text, no other logo and no edge of a card or picture goes into this space. The icon needs none, because its
tile already has it.

### Smallest sizes

| | Smallest height on a screen |
|---|---|
| Logo | 24 px |
| Mark | 24 px |
| Name alone | 12 px |
| Small icon | 16 px |

Below 24 px the small holes of the mark close up. Use the small icon there. There is no size for print yet.

### Do not

- Stretch, squeeze, turn or tilt the logo.
- Put the dark logo on a dark background, or the light one on a light background.
- Type the name next to the mark. Use the logo file.
- Put text or pictures into the free space, for example "LineShaft Cloud" made from the logo and a word.
- Use other colors, a shadow or an outline.
- Use a part of the mark as a pattern.

## Pictures for other places

| File | Place | The rule behind its size (checked 2026-12-29) |
|---|---|---|
| `favicon.ico` | Browser tab: 16, 32 and 48 px in one file | |
| `search-result-96.png` | Search results | Google [recommends](https://developers.google.com/search/docs/appearance/favicon-in-search) a square of more than 48 px and does not list SVG |
| `home-screen-180.png` | Home screen of an iPhone or iPad | Apple [names](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications/ConfiguringWebApplications.html) 180 px for iPhone, and [asks](https://developer.apple.com/design/human-interface-guidelines/app-icons) for a square, because the system rounds the corners |
| `home-screen-192.png`, `home-screen-512.png` | Home screen of an Android phone | An installed web app [needs](https://developer.chrome.com/docs/lighthouse/pwa/installable-manifest) both sizes. A phone may cut them to [a circle of 80 % of the width](https://web.dev/articles/maskable-icon), so the mark is at 92 % |
| `organization-500.png` | GitHub organization | GitHub [asks](https://docs.github.com/en/account-and-profile/reference/profile-reference) for less than 1 MB and recommends about 500 px |
| `chat-app-512.png` | Slack app | Slack [accepts](https://docs.slack.dev/reference/methods/apps.icon.set/) 512 to 2000 px |
| `plugin.svg` | Agent plugins in a plugin list | |
| `link-preview-1200x630.png` | Links that someone shares | Facebook [recommends](https://developers.facebook.com/docs/sharing/webmasters/images/) 1200 x 630 px. The logo also fits the middle square, for sites that show only that |

These pictures are full squares, except the browser, search and plugin icons. Do not round their corners yourself.

## Colors

[`colors.json`](../public/brand/colors.json) is the list. Each color has a name that says what it is for, and a light
and a dark value. Use the name, never the value.

`pnpm brand:build` writes all of them into `src/app/globals.css`. Each one is a class name there, for example
`bg-success-surface`, `text-link` or `border-border`. A test fails when a color is typed in somewhere in `src/`. Files that
still have typed-in colors are listed in `src/__tests__/typed-in-colors.not-done.json`. Take a file off the list when it is done.

- **`background` to `sidebar-ring`** are the colors of pages, cards, texts, buttons, charts and the sidebar.
- **`link`** is for links in a text, and **`ring-halo`** for the soft edge around `ring`.
- **`highlight`, `highlight-foreground`** are for the count of unread items and the Yolo button, and for nothing else.
- **`logo`, `logo-dot`, `logo-tile`, `logo-on-tile`** are the colors of the drawings.
- **`status-…`** are the task statuses. **`success`, `warning`, `error`, `info`** are the messages. Each has three
  colors: `-surface` for the background, `-text` and `-border`. Some have the same values today. Keep their own names,
  so that each can change alone. `src/lib/status-colors.ts` has the class names for each status of a task, a proposal and
  an idea.
- **`icon-1` to `icon-8`** are pairs of `-surface` and `-text` for the letters of a person, an agent, a project or a
  workspace. `nameIconColors()` in `src/lib/icon-colors.ts` gives the pair for a name.
- **`kind-idea`, `kind-proposal`, `kind-task`, `kind-document`** say what an item is. Put them on `card`, not on `secondary`.

The states of an idea have no colors of their own:

| State of an idea | Colors |
|---|---|
| A person has to act | `warning-…` |
| An agent works | `info-…` |
| Open | `secondary`, `muted-foreground` and `border`, not the orange of an open task |
| Done | `status-done-…` |

**Readable text.** Text needs a contrast of 4.5 to 1. The tests check these pairs in light and dark:

- `foreground`, `muted-foreground` and `link` on `background`, `card`, `secondary` and `accent`
- `destructive` on `background` and `card`
- `primary-foreground`, `destructive-foreground`, `sidebar-accent-foreground` and `highlight-foreground` on their color
- the text of each status, message and icon on its own surface
- the `kind-…` colors on `card`

Do not use `destructive` for text on `secondary`, `accent` or `sidebar-accent`, or `muted-foreground` on
`sidebar-accent`. In dark they are hard to read. An error message on a colored surface uses the `error-…` colors.

## Who may use the name and the logo

The name LineShaft and its logo are reserved. That covers the drawings and pictures in `public/brand/`.

**You may**, without asking:

- use the name to refer to LineShaft, for example "works with LineShaft" or in an article about it
- show the unchanged logo for the same purpose, following the rules on this page

**You may not**:

- use the name or the logo for your own product
- use them for a changed version of LineShaft. Give it its own name and logo first; the steps are below

**The code license does not cover the name and the logo.** The license in [`LICENSE.txt`](../LICENSE.txt) is for the
code. It gives you no right to the name, the logo, or the drawings and pictures of the logo. The color list and the
build command are code.

## Replace the brand

You change up to seven files by hand: the five drawings in `public/brand/source/`, `colors.json` and `identity.json`.
One command makes all the others.

1. **Replace the drawings** in `public/brand/source/` and keep their file names.

   | Drawing | Content | Color names it uses |
   |---|---|---|
   | `logo.svg` | Mark and name | `logo`, `logo-dot` |
   | `name.svg` | Name | `logo` |
   | `mark.svg` | Mark | `logo`, `logo-dot` |
   | `icon.svg` | Square icon | `logo-tile` once, for the background; `logo-on-tile`, `logo-dot` |
   | `icon-small.svg` | Square icon for 16 to 48 px | the same as `icon.svg` |

   Each drawing is one `<svg>` with a `viewBox` that fits the drawing closely. It holds only plain shapes: `path`,
   `rect`, `circle`, `ellipse` and `polygon`. Turn text into shapes, and resolve groups, strokes, styles and transforms. Then
   write the color name on each shape: `data-role="logo"`. The `fill` of a shape only helps your drawing tool; the
   command replaces it.

2. **Change the colors** in `colors.json`. The main color is there once, in two versions under `main`. These ten colors
   follow it:

   | Value | In light | In dark |
   |---|---|---|
   | `main-deep` | `primary`, `ring`, `ring-halo`, `sidebar-primary`, `sidebar-ring`, `sidebar-accent-foreground`, `logo`, `logo-tile`, `highlight-foreground` | `logo-tile`, `highlight-foreground` |
   | `main-bright` | | `primary`, `ring`, `ring-halo`, `sidebar-primary`, `sidebar-ring`, `chart-1` |

   `{main-deep}40` means the main color with a transparency of `40`. Then look at the colors that suit today's green but
   do not follow it: `link`, `chart-1` in light, `sidebar-accent`, and the page and text colors. A design tool that
   cannot point one color to another needs all ten changed by hand.

3. **Make the files.** Node.js and the packages of this repository are needed (`pnpm install`).

   ```bash
   pnpm brand:build
   ```

   This also writes the colors into `src/app/globals.css` and replaces the browser icon `src/app/favicon.ico`. No other file
   of the app has to change.

   To try a new brand first, copy the folder and give the command the copy. The app stays as it is:

   ```bash
   rm -rf /tmp/brand-test
   cp -r public/brand /tmp/brand-test
   pnpm brand:build /tmp/brand-test
   ```

4. **Run the tests.** They fail when a text color is too weak, when the mark leaves the circle that Android keeps, or
   when a made file does not match the drawings.

   ```bash
   pnpm vitest run scripts/brand
   ```

5. **Look at the pictures**, also at their real size: the browser icon at 16 px, and the logo on light and dark.

6. **For a new name,** change `name` in `identity.json`, and this page. All texts of the app follow. Texts in code read
   the name from `src/lib/brand.ts`, and the files in `messages/` hold the marker `%PRODUCT%` in its place. Then read the
   Korean texts: the particle after the name follows its last sound. `pnpm vitest run src/__tests__/product-name.test.ts`
   finds a name that is typed in somewhere else. A name has letters, digits, spaces and hyphens. Add the name that you
   replaced to `FORMER_NAMES` in that test, so that it cannot come back, and to `PRODUCT_NAMES` in
   `scripts/brand/__tests__/brand.test.mjs`. `docs/LOGGING.md` and `docs/CONNECT_OPENPENCIL.md` quote texts of the app with
   the name.

   **For a new address,** change `links` in the same file. `sourceCode` must name the `repository` of
   [`config/publishing.json`](../config/publishing.json).

7. **Commit** the files that you changed and all made files together, also the two in `src/app/`. Upload the new pictures by hand where another
   service keeps its own copy, for example GitHub and Slack.
