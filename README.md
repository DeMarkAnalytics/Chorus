# Grey text, before and after

The light grey text (`#9A9A9A`) becomes the grey that the other secondary text already uses (`text-muted-foreground`). WCAG AA asks for a contrast of at least 4.5:1.

The pictures come from two local builds of `demark/main` at `2c5b454f`, with sample data. The numbers are measured in the browser, on the background each text stands on.

| Page | Light before | Light after | Dark before | Dark after |
|---|---|---|---|---|
| Tasks | 2.54 to 2.81 | 4.80 to 5.33 | 4.50 to 5.91 | 5.41 to 7.12 |
| Projects | 2.65 to 2.81 | 5.03 to 5.33 | 5.35 to 5.89 | 6.43 to 7.09 |
| Documents | 2.81 | 5.33 | 5.35 | 6.43 |
| Idea panel | 2.81 | 5.33 | 5.35 | 6.43 |
| Task panel (extra) | 2.65 to 2.81 | 5.03 to 5.33 | 5.35 to 5.89 | 6.43 to 7.09 |

The colors are `#9A9A9A` before, and `#6B6B6B` (Light) and `#B1A8A0` (Dark) after.

Small icons in the same grey change with their text. The gray dots in the activity list stay as they are.

## Tasks

![Tasks, Light](tasks-light.png)

![Tasks, Dark](tasks-dark.png)

## Projects

![Projects, Light](projects-light.png)

![Projects, Dark](projects-dark.png)

## Documents

![Documents, Light](documents-light.png)

![Documents, Dark](documents-dark.png)

## Idea panel

![Idea panel, Light](ideapanel-light.png)

![Idea panel, Dark](ideapanel-dark.png)

## Task panel (extra)

![Task panel (extra), Light](taskpanel-light.png)

![Task panel (extra), Dark](taskpanel-dark.png)

## Card of a blocked task

Added with the pull request. The "before" pictures show the old styles, set in the browser on the new build. The numbers are for the assignee line.

![Card of a blocked task, before and after](blocked-card.png)
