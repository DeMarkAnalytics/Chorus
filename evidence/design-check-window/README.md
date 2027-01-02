# Approve window: changed designs side by side

Screenshots of the built approve window next to the approved design. This folder is evidence for the approve window of pull request 385 (first opened as pull request 387). It is not for merge.

## How the pictures were made

- A local production build of the pull request, with a database that holds made-up data only: one project "Help center", one person, and proposals whose designs are simple wireframes drawn by a script.
- All pictures are of the commit `3f764a390`. Compared with the pictures of `a683ad9ad`, the window itself differs on sheets 6 and 17 only (the count line of difference 16); sheets 25 and 26 are new. On the other sheets nothing of the window changed: a few pictures differ in the page behind the window or in the position of the spinner.
- Every state in Light, in Dark and in a window 390 px wide, on the proposal page and, where the two windows differ, on the Pending page.
- Sheets whose title starts with "Row" show the approved frame first. Sheets that start with "Without a frame" show states of the table "States without a frame" of the Tech Design; they have no approved picture.

## Sheets

- [Row 1: two designs changed (proposal page)](01-changed-proposal-page.png)
- [Row 1 on a phone](02-changed-phone.png)
- [Row 4: the same on the Pending page](03-changed-pending-page.png)
- [Row 2: after the confirmation, Approve works](04-confirmed.png)
- [Checking the designs, and the second line after 5 seconds](05-checking.png)
- [Row 6: the design tool didn't answer](06-no-answer.png)
- [Row 3: a design was added and one was removed](07-added-removed.png)
- [No picture from the submission](08-no-submitted-picture.png)
- [Row 7: it changed again while the window was open](09-changed-again.png)
- [Row 8: many changed designs (screen 1010 px high; the middle scrolls)](10-many.png)
- [Rows 9 and 10: a picture opened large](11-large.png)
- [Without a frame: the request for the check fails](12-t-request-failed.png)
- [Without a frame: refused, and nothing is left to confirm](13-t-refused-same.png)
- [Without a frame: a changed and an unchecked design together; a known change of a design without an answer](14-t-two-boxes.png)
- [Without a frame: a design that is gone in the design tool](15-t-not-found.png)
- [Without a frame: added without any picture; newest picture; no picture at all](16-t-no-preview.png)
- [Without a frame: not checked for another reason than an outage](17-t-not-checked-other.png)
- [Without a frame: large view of a design with one picture (Submitted is off)](18-t-large-one-side.png)
- [Without a frame: Check again while it runs](19-t-check-again-running.png)
- [Not in the table: the request failed, then the click on Approve is refused with a list](20-t-failed-then-refused.png)
- [Not in the table: refused, and a design of the earlier list looks the same again (mark on the last line)](21-t-back-same.png)
- [A plan without a design change: no new block](22-no-change.png)
- [A plan without designs: as today](23-no-designs.png)
- [Without a frame: the only design without an answer has a known change, so the second box has no row](24-t-box-without-rows.png)
- [Not in the table: refused, nothing is left to confirm, but a design could not be checked](25-t-refused-not-checked.png)
- [Not in the table: no change, designs that could not be checked beside designs that look the same (count at the bottom of the box)](26-t-same-count-second-box.png)

## Differences from the approved pictures

1. **Name of the design tool.** The approved frames say "OpenPencil". The pictures say "Fake design provider" or "sketchpad": the test build has only made-up design tools.
2. **Font.** The app draws its text in the system font. The pictures were taken with Geist forced, the font of the design.
3. **Colors of the app.** The Approve button, the set checkbox (sheet 4) and the amber title of a box have the colors that the app uses today for its Approve button, its checkboxes and its review notice. The approved frames show the colors of the design file: there the button and the set checkbox are dark teal.
4. **Review notice.** "No current PASS" comes from an edited reply: the made-up project has no review team.
5. **Two states need an edited reply of the check**, because the made-up design tool can't produce them: "The design tool didn't answer" (row 6) and "Not found". One word, or one design, of the real reply was changed. All other states are real replies of the server.
6. **Large view.** The hint for the arrow keys is at the bottom of the view. A picture is not drawn larger than its own size. On a phone the picture is in the middle of the view.
7. **"Added" mark.** Its blue border is lighter than in the frame.
8. **Phone.** A design with two or more marks shows them under its name. One mark stays beside the name, as in the frame.
9. **Many designs (row 8).** The frame shows 25 changed designs in a browser window 900 px high. The picture shows 7 designs in a window 1010 px high. The behavior is the same: only the middle scrolls, the checkbox and the buttons stay at the bottom.
10. **Request failed, then refused** (not in the table). On the proposal page the refusal text appears as a toast, which is outside the picture. On the Pending page it is the red line above the checkbox.

11. **Refused, and a design of the earlier list looks the same again** (not in the table, sheet 21). That design is no row any more. The line "4 other designs look the same as at submission." gets the mark "New since you looked". No frame shows this state.
12. **While the approval runs**, the pictures can't be opened large. No frame shows this state, and nothing looks different.

13. **The text of the box of unchecked designs** (sheets 14, 16 and 24). It counts the rows of its own box. Beside a list to confirm it leaves out "You can still approve". When every design without an answer already stands in the first box, the box has no row and says: The design marked "Not checked" may have changed again. No frame shows these texts.
14. **The title of the second box on sheets 14 and 24.** The made-up design tool can't be stopped, so the design without an answer fails there for another reason than an outage, and the box is titled "The designs could not be checked". When the design tool doesn't answer, the same box is titled "The design tool didn't answer", as on sheet 6.
15. **Refused, nothing is left to confirm, but a design could not be checked** (not in the table, sheet 25). The message under "Not approved" says: No change is left to confirm. The design below could not be checked. It does not say "You can approve"; the box below says that. No frame shows this state.
16. **Count of the designs that look the same, without a list to confirm** (sheets 6, 17, 25 and 26). The line "3 other designs look the same as at submission." stands at the bottom of the box of unchecked designs when that box stands alone. The approved frame of row 6 shows two designs, both not checked, and no such line; the made-up plan has three more designs, which look the same. After a refusal the line carries the mark "New since you looked" under the same rule as in the first box (sheet 25).

## Contrast

Every text of the new block has a contrast of 4.5 or more in both themes, with one exception: the amber title of a box in Light reads 3.9. It is the same color as the title of the review notice that the app has today (Dark: 8.1).
