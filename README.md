# Task card and idea graph contrast

Browser screenshots use a local Chorus workspace with sample data. The images show the blocked task card and the four color families used by idea status pills in the graph.

## Light

| View | Before | After |
| --- | --- | --- |
| Blocked by and Assign | ![Blocked by and Assign before](light-before-board.png) | ![Blocked by and Assign after](light-after-board.png) |
| Idea status pills | ![Idea status pills before](light-before-graph.png) | ![Idea status pills after](light-after-graph.png) |

## Dark

| View | Before | After |
| --- | --- | --- |
| Blocked by and Assign | ![Blocked by and Assign before](dark-before-board.png) | ![Blocked by and Assign after](dark-after-board.png) |
| Idea status pills | [Full screenshot](dark-before-graph.png) | [Full screenshot](dark-after-graph.png) |

## Contrast ratios

Measured from browser-rendered foreground and background colors. The canvas samples use the solid interior of each status pill. Each displayed status represents every other graph idea status that uses the same color pair.

| Text | Light before | Light after | Dark before | Dark after |
| --- | ---: | ---: | ---: | ---: |
| Blocked by | 3.46:1 | 5.37:1 | 6.48:1 | 6.48:1 |
| Assign on a blocked card | 3.19:1 | 5.59:1 | 3.72:1 | 6.48:1 |
| Assign on a regular card | 3.33:1 | 5.83:1 | 3.99:1 | 6.95:1 |
| Graph idea status · Open | 3.11:1 | 4.90:1 | 5.35:1 | 5.35:1 |
| Graph idea status · Researching | 3.25:1 | 5.26:1 | 5.70:1 | 5.70:1 |
| Graph idea status · Answer questions | 2.95:1 | 5.02:1 | 5.96:1 | 5.96:1 |
| Graph idea status · Done | 2.92:1 | 4.91:1 | 7.01:1 | 7.01:1 |
| Graph type label · IDEA | 4.81:1 | 4.81:1 | 5.19:1 | 5.19:1 |

[Before color samples](before.json) · [After color samples](after.json)
