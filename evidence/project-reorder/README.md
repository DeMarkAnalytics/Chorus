Manual check for Chorus task 052b9f19 (same-group project reorder on /projects), run against a local
dev instance built from homer/project-reorder-ui @ 8459937f on a fresh database. Not part of any PR.

- 01 initial order (list view, Alpha Group newest first, Ungrouped)
- 02 browser A after dragging "Alpha One" from last to first within Alpha Group
- 03 browser B (second context, no reload) already shows the new order
- 04 browser A after reload keeps the order
- 05/06/07 the same for Ungrouped: drag, second browser without reload, reload
- 08a/08/09 cross-group drop of "Loose-B" between Alpha One and Alpha Four: confirmation dialog, PATCH /group sent afterProjectUuid, project lands second and survives reload
