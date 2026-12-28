# Breaks the touch build of the Pixel View one way at a time and runs its tests (task 840c4a4e). CAUGHT = a test fails.
import subprocess, sys, re, os, signal
ROOT='/home/dev/worktrees/pixel-touch'
G='src/lib/iso/gesture.ts'
S='src/components/iso/scene-canvas.tsx'
B='src/components/iso/scene-zoom-buttons.tsx'
V='src/lib/iso/viewport.ts'
W='src/components/pixel-canvas-widget.tsx'
Z='src/lib/pixel-view-size.ts'
TESTS=['src/lib/iso/__tests__/gesture.test.ts','src/lib/iso/__tests__/viewport.test.ts','src/components/iso/__tests__/scene-canvas-touch.test.tsx','src/components/iso/__tests__/scene-canvas-zoom.test.tsx','src/components/__tests__/pixel-canvas-widget-zoom.test.tsx','src/components/__tests__/pixel-canvas-widget-size.test.tsx','src/components/__tests__/pixel-canvas-widget.test.tsx']
M=[
 ('G tap slop of 2 px', G, 'export const TAP_SLOP_PX = 10;', 'export const TAP_SLOP_PX = 2;'),
 ('G tap slop of 30 px', G, 'export const TAP_SLOP_PX = 10;', 'export const TAP_SLOP_PX = 30;'),
 ('G second finger keeps the tap', G, '      this.anchor = null;\n      this.tapping = false;\n    }\n    this.starting = false;', '      this.anchor = null;\n    }\n    this.starting = false;'),
 ('G third finger keeps the tap', G, 'but the touch is no tap any more.\n      this.tapping = false;', 'but the touch is no tap any more.'),
 ('G third finger counts', G, 'this.points.size >= 2', 'this.points.size >= 3'),
 ('G cancel keeps the tap', G, '    this.tapping = false;\n    this.up(id);', '    this.up(id);'),
 ('S a step that changes nothing is drawn', S, '    if (same) return;\n', ''),
 ('S every pan step counts as no change', S, 'const same = next === was || (next !== null && was !== null && next.scale === was.scale && next.gx === was.gx && next.gy === was.gy);', 'const same = next === was || (next !== null && was !== null && next.scale === was.scale);'),
 ('S the browser may scroll during the slide back', S, 'const touchAction = !fill && !sliding && zoomLimits.whole', 'const touchAction = !fill && zoomLimits.whole'),
 ('S the end of a slide is never told', S, '        // A slide that has ended gives the touch back to the browser where the table says so.\n        syncSliding();\n', ''),
 ('S the start of a slide is never told', S, '      syncLimits();\n      syncSliding();\n', '      syncLimits();\n'),
 ('B a tap without focus keeps the flag', B, '            byFingerRef.current = false;\n            if (enabled) onPress();', '            if (enabled) onPress();'),
 ('B a finger taken away keeps the flag', B, '        onPointerCancel={() => {\n          byFingerRef.current = false;\n        }}\n', ''),
 ('G two fingers have no dead zone', G, 'if (now !== before && (way === this.way || Math.abs(now - before) >= PINCH_TURN_PX)) {', 'if (now !== before) {'),
 ('G two fingers start at once and only turn late', G, '(way === this.way || Math.abs(now - before) >= PINCH_TURN_PX)', '(way === this.way || this.way === 0 || Math.abs(now - before) >= PINCH_TURN_PX)'),
 ('G two fingers never go on by less than the turn distance', G, '(way === this.way || Math.abs(now - before) >= PINCH_TURN_PX)', '(Math.abs(now - before) >= PINCH_TURN_PX)'),
 ('G the way is never noted', G, '      this.at = now;\n      this.way = way;', '      this.at = now;'),
 ('G the way outlives a rebase', G, '    this.at = at;\n    this.way = 0;', '    this.at = at;'),
 ('G the distance of a pinch outlives a rebase', G, '      this.reach.rest(span(a, b));\n', ''),
 ('G the point between the fingers outlives a rebase', G, '      this.midX.rest(at.x);\n', ''),
 ('G the point between the fingers follows every tremble', G, 'const x = this.midX.to(to.x);\n      const y = this.midY.to(to.y);', 'const x = this.midX.at;\n      const y = this.midY.at;\n      this.midX.at = to.x;\n      this.midY.at = to.y;'),
 ('G the point between the fingers is followed sideways only', G, 'const y = this.midY.to(to.y);', 'const y = this.midY.at;'),
 ('G a pinch step that did nothing is still a step', G, '      if (factor === 1 && dx === 0 && dy === 0) return null;\n', ''),
 ('G pinch does not move with the fingers', G, 'const dx = this.midX.at - x;\n      const dy = this.midY.at - y;', 'const dx = 0;\n      const dy = 0;'),
 ('G pinch around where the fingers are now', G, 'return { kind: "pinch", factor, x, y, dx, dy };', 'return { kind: "pinch", factor, x: this.midX.at, y: this.midY.at, dx, dy };'),
 ('S a mouse release over a button selects behind it', S, '        if (column && at.sx >= column.x && at.sx <= column.x + column.w && at.sy >= column.y && at.sy <= column.y + column.h) return;\n', ''),
 ('S a mouse press on the empty space keeps its click from selecting', S, '    // A drag that ended outside the scene may have had no click to skip: no later press inherits it.\n    skipClickRef.current = false;\n', '    // A drag that ended outside the scene may have had no click to skip: no later press inherits it.\n    skipClickRef.current = event.pointerType !== "touch" && event.target !== canvasRef.current;\n'),
 ('B the gaps between the buttons take the cursor of the scene', B, 'className="absolute left-2 flex cursor-default flex-col gap-1.5"', 'className="absolute left-2 flex flex-col gap-1.5"'),
 ('G pinch factor upside down', G, '? after / before : 1', '? before / after : 1'),
 ('G fingers on one spot divide by zero', G, 'before >= MIN_SPAN_PX && after >= MIN_SPAN_PX ? after / before : 1', 'after / before'),
 ('G finger left of a pinch drags from the old spot', G, '    this.anchor = { ...left };\n    this.starting = true;', '    this.anchor = this.origin;\n    this.starting = true;'),
 ('G finger left of a pinch is no new start', G, '    this.anchor = { ...left };\n    this.starting = true;', '    this.anchor = { ...left };'),
 ('G rebase keeps the old anchor', G, '      this.anchor = { ...only };\n      // The scene', '      // The scene'),
 ('G rebase leaves the start flag', G, '      this.starting = false;\n    }\n    this.settle();\n  }', '    }\n    this.settle();\n  }'),
 ('G rebase keeps the moves since the last step', G, '      this.starting = false;\n    }\n    this.settle();\n  }', '      this.starting = false;\n    }\n  }'),
 ('G a move within the slop already drags', G, '      if (span(now, this.origin) < TAP_SLOP_PX) return;', ''),
 ('G drag counts from where the slop was crossed', G, '      this.anchor = this.origin;\n      this.starting = true;\n      this.tapping = false;', '      this.anchor = now;\n      this.starting = true;\n      this.tapping = false;'),
 ('G reset keeps the tap', G, '    this.starting = false;\n    this.tapping = false;\n  }\n\n  /**\n   * The scene was moved', '    this.starting = false;\n  }\n\n  /**\n   * The scene was moved'),
 ('S every move applied at once', S, '    gesture.move(event.pointerId, sx, sy);\n  };', '    gesture.move(event.pointerId, sx, sy);\n    stepTouch();\n  };'),
 ('S no step in the frame loop', S, '        stepTouch();\n        settle(now, false);', '        settle(now, false);'),
 ('S no step before a finger comes up', S, 'the last moves before this are not lost.\n    stepTouch();', 'the last moves before this are not lost.'),
 ('S no step before a finger goes down', S, 'whatever this one starts.\n    stepTouch();', 'whatever this one starts.'),
 ('S stale fingers stay when a first finger arrives', S, '    if (event.isPrimary && gesture.fingers > 0) gesture.reset();\n', ''),
 ('S a finger does not stop a slide', S, '    if (slideRef.current) moveTo(settled(viewportAt(performance.now()), viewBox()), false);\n', ''),
 ('S no pointer capture for a finger', S, '    capture(event);\n  };\n\n  // The scene follows', '  };\n\n  // The scene follows'),
 ('S capture not released when a finger comes up', S, '    else gesture.up(event.pointerId);\n    letGo(event);', '    else gesture.up(event.pointerId);'),
 ('S click after a drag or pinch selects', S, '    if (counted > 0 && gesture.fingers === 0 && !gesture.tap) skipClickRef.current = true;\n', ''),
 ('S click after a tap is skipped', S, 'gesture.fingers === 0 && !gesture.tap) skipClickRef', 'gesture.fingers === 0) skipClickRef'),
 ('S a finger that was not counted skips the next click', S, 'if (counted > 0 && gesture.fingers === 0 && !gesture.tap)', 'if (gesture.fingers === 0 && !gesture.tap)'),
 ('S pointercancel counts as a finger up', S, 'if (event.pointerType === "touch") touchEnd(event, true);\n        else endDrag(event, false);', 'if (event.pointerType === "touch") touchEnd(event, false);\n        else endDrag(event, false);'),
 ('S lost capture of a finger ignored', S, '        if (event.pointerType === "touch") {\n          touchEnd(event, true);\n          return;\n        }', '        if (event.pointerType === "touch") return;'),
 ('S click selects while a finger is on the scene', S, 'if (dragRef.current?.moved || gesture.fingers > 0) return;', 'if (dragRef.current?.moved) return;'),
 ('S touch-action always none', S, '? "pan-y" : "none";', '? "none" : "none";'),
 ('S pan-y also at full size', S, 'const touchAction = !fill && !sliding && zoomLimits.whole', 'const touchAction = !sliding && zoomLimits.whole'),
 ('S pan-y also when zoomed in', S, 'const touchAction = !fill && !sliding && zoomLimits.whole && !zoomLimits.canPanX && !zoomLimits.canPanY ?', 'const touchAction = !fill ?'),
 ('S pan-y also when the whole scene can move sideways', S, 'zoomLimits.whole && !zoomLimits.canPanX && !zoomLimits.canPanY ?', 'zoomLimits.whole && !zoomLimits.canPanY ?'),
 ('S pan-y also when the whole scene can move up and down', S, 'zoomLimits.whole && !zoomLimits.canPanX && !zoomLimits.canPanY ?', 'zoomLimits.whole && !zoomLimits.canPanX ?'),
 ('S no touch-action on the canvas', S, 'block w-full" style={{ touchAction }} aria-hidden', 'block w-full" aria-hidden'),
 ('S no touch-action on the box', S, '      style={{ touchAction }}\n      onKeyDown', '      onKeyDown'),
 ('S buttons show where they do not fit', S, 'const buttonsShow = zoomLabels !== null && zoomButtonsRect(boxHeight, covered.bottom, largeButtons) !== null;', 'const buttonsShow = zoomLabels !== null;'),
 ('S a press on a button moves the scene', S, "      if (event.pointerType !== \"touch\") skipClickRef.current = true;\n      return;\n    }\n    if (dragRef.current) return;", "      if (event.pointerType !== \"touch\") skipClickRef.current = true;\n    }\n    if (dragRef.current) return;"),
 ('S a mouse press on a button released over an agent selects', S, '      if (event.pointerType !== "touch") skipClickRef.current = true;\n', ''),
 ('S a finger on a button swallows the next scene click', S, 'if (event.pointerType !== "touch") skipClickRef.current = true;', 'skipClickRef.current = true;'),
 ('S a pinch counts from the drawn state, so a key during it is cut short', S, 'next = panBy(zoomAt(was, box, step.factor', 'next = panBy(zoomAt(viewportAt(now), box, step.factor'),
 ('S a click on a button selects behind it', S, '        if (!onScene(event.target)) return;\n        if (skipClickRef.current) {', '        if (skipClickRef.current) {'),
 ('S a mouse press drags while a finger is down', S, 'if (gesture.fingers > 0 || (event.button !== 0 && event.button !== 2)) return;', 'if (event.button !== 0 && event.button !== 2) return;'),
 ('S a key during a drag is taken back by the finger', S, '      if (!byDrag && gesture.fingers > 0) {\n        touchFromRef.current = next;\n        gesture.rebase();\n      }\n', ''),
 ('S rebase without the new start state', S, '        touchFromRef.current = next;\n        gesture.rebase();', '        gesture.rebase();'),
 ('S revealed agent may be behind the buttons', S, 'if (rectsTouch(landed, column)) next = reveal(', 'if (false) next = reveal('),
 ('S no second look after a turn', S, 'if (revealAgent(asked, now)) revealAgainRef.current = asked;', 'revealAgent(asked, now);'),
 ('S a second look after every reveal, forever', S, 'return Boolean(tag && drawn && drawn.camera.pxPerM !== view.camera.pxPerM);', 'return true;'),
 ('S a resize keeps the scale of the smallest scene', S, 'viewportRef.current = was ? resized(viewportRef.current, was, viewBox()) : settled(viewportRef.current, viewBox());', 'viewportRef.current = settled(viewportRef.current, viewBox());'),
 ('S hits measured from the box', S, 'const bounds = canvasRef.current?.getBoundingClientRect();', 'const bounds = wrapRef.current?.getBoundingClientRect();'),
 ('S drag counts from the last frame, not its start', S, 'next = panBy(touchFromRef.current, box, step.dx, step.dy);', 'next = panBy(viewportAt(now), box, step.dx, step.dy);'),
 ('S drag start state not taken', S, '      if (step.start) touchFromRef.current = viewportAt(now);\n', ''),
 ('S pinch does not move with the fingers', S, 'next = panBy(zoomAt(was, box, step.factor, step.x, step.y), box, step.dx, step.dy);', 'next = zoomAt(was, box, step.factor, step.x, step.y);'),
 ('S a finger move slides', S, '    moveTo(next, false, true);\n  }, [gesture, moveTo, viewBox, viewportAt]);', '    moveTo(next, true, true);\n  }, [gesture, moveTo, viewBox, viewportAt]);'),
 ('S large buttons not passed on', S, '          large={largeButtons}\n', ''),
 ('S panel height not passed to the buttons', S, '          coveredBottom={covered.bottom}\n', ''),
 ('S reveal takes the small buttons column', S, 'zoomButtonsRect(heightRef.current, box.covered.bottom, buttons.large)', 'zoomButtonsRect(heightRef.current, box.covered.bottom, false)'),
 ('S reveal takes the column without the panel', S, 'zoomButtonsRect(heightRef.current, box.covered.bottom, buttons.large)', 'zoomButtonsRect(heightRef.current, 0, buttons.large)'),
 ('B tooltip opens on a tap', B, '          if (byFingerRef.current) event.preventDefault();', ''),
 ('B tooltip stays off after a tap, also for the keyboard', B, '        onBlur={() => {\n          byFingerRef.current = false;\n        }}', '        onBlur={() => {}}'),
 ('B a mouse press counts as a finger', B, 'byFingerRef.current = event.pointerType === "touch";', 'byFingerRef.current = true;'),
 ('B large buttons are 32 px', B, '            large && "size-11",\n', ''),
 ('B large buttons keep the small icon', B, 'large ? "size-5" : "size-4"', '"size-4"'),
 ('B buttons do not move above the panel', B, 'style={{ bottom: EDGE_PX + Math.max(0, coveredBottom) }}', 'style={{ bottom: EDGE_PX }}'),
 ('B hidden only when the column itself does not fit', B, 'if (covered > 0 && open < h + EDGE_PX) return null;', 'if (covered > 0 && open < h) return null;'),
 ('B hidden in a low box without a panel', B, 'if (covered > 0 && open < h + EDGE_PX) return null;', 'if (open < h + EDGE_PX) return null;'),
 ('B never hidden', B, '  if (covered > 0 && open < h + EDGE_PX) return null;\n', ''),
 ('B finger buttons of 40 px in the rule', B, 'finger: 44 }', 'finger: 40 }'),
 ('B column measured from the box bottom, not the panel', B, 'return { x: EDGE_PX, y: open - EDGE_PX - h, w: size, h };', 'return { x: EDGE_PX, y: boxHeight - EDGE_PX - h, w: size, h };'),
 ('V smallest scene keeps its scale in a new box', V, 'return settled(smallest ? { ...v, scale: frameOf(to).fitScale } : v, to);', 'return settled(v, to);'),
 ('V every resize goes to the smallest scale', V, 'return settled(smallest ? {', 'return settled(true ? {'),
 ('W panel height not measured', W, 'side === "bottom" ? panel.offsetHeight : 0);', '0);'),
 ('W panel width counted when along the bottom', W, 'cover(side === "right" ? panel.offsetWidth : 0,', 'cover(panel.offsetWidth,'),
 ('W no look after a turn', W, '      if (was && (was.side !== side || was.wide !== wide) && shownKey !== undefined) setRevealRequest({ key: shownKey });\n', ''),
 ('W a look at every measure', W, 'if (was && (was.side !== side || was.wide !== wide) && shownKey !== undefined)', 'if (was && shownKey !== undefined)'),
 ('W a turn seen only by the panel side', W, '(was.side !== side || was.wide !== wide)', '(was.side !== side)'),
 ('W a turn seen only by the window shape', W, '(was.side !== side || was.wide !== wide)', '(was.wide !== wide)'),
 ('W a closed panel is remembered for the next turn', W, '      turnedRef.current = null;\n      cover(0, 0);', '      cover(0, 0);'),
 ('W a closed panel still covers', W, '      turnedRef.current = null;\n      cover(0, 0);', '      turnedRef.current = null;'),
 ('W large buttons only in a phone window', W, 'largeButtons={phone || coarsePointer}', 'largeButtons={phone}'),
 ('W large buttons only for a coarse pointer', W, 'largeButtons={phone || coarsePointer}', 'largeButtons={coarsePointer}'),
 ('W panel not measured again for a new selection', W, '  }, [coversScene, selection, shownKey]);', '  }, [coversScene, shownKey]);'),
 ('W panel measured again at every refresh', W, '  }, [coversScene, selection, shownKey]);', '  }, [coversScene, selectedKeys, shownKey]);'),
 ('W selection reveals only with a mouse again', W, 'const revealAgent = useCallback((key: string) => setRevealRequest({ key }), []);', 'const revealAgent = useCallback((key: string) => { if (!coarsePointer) setRevealRequest({ key }); }, [coarsePointer]);'),
 ('W no buttons for a coarse pointer', W, '                  zoomLabels={zoomLabels}\n', '                  zoomLabels={coarsePointer ? null : zoomLabels}\n'),
 ('W flat view counts a covered scene', W, 'const coversScene = panelOpen && mode !== "flat";', 'const coversScene = panelOpen;'),
 ('Z any coarse pointer counts', Z, '"(pointer: coarse)"', '"(any-pointer: coarse)"'),
]
only = sys.argv[1:]
missed=[]
for name, path, old, new in M:
    if only and not any(o in name for o in only): continue
    full=f'{ROOT}/{path}'
    src=open(full).read()
    if src.count(old)!=1:
        print(f'SKIP (pattern found {src.count(old)} times): {name}', flush=True); continue
    open(full,'w').write(src.replace(old,new,1))
    proc=subprocess.Popen(['pnpm','exec','vitest','run',*TESTS],cwd=ROOT,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,start_new_session=True)
    try:
        out,_=proc.communicate(timeout=240); code=proc.returncode; hung=False
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL); out,_=proc.communicate(); code=1; hung=True
        subprocess.run(['pkill','-9','-f',ROOT+'/node_modules/.*vitest'])
    out=re.sub(r'\x1b\[[0-9;]*m','',out)
    failed=sorted(set(re.findall(r'^\s+× (.*?)(?: \d+ms)?$',out,re.M)))
    subprocess.run(['git','checkout','HEAD','--',path],cwd=ROOT,check=True)
    if not code: missed.append(name)
    print(f'{"CAUGHT" if code else "MISSED"}{" (never ends, stopped after 240 s)" if hung else ""}: {name} -> {len(failed)} failing: {"; ".join(f[:70] for f in failed[:3])}', flush=True)
print('MISSED:', missed)
print(subprocess.run(['git','status','--short'],cwd=ROOT,capture_output=True,text=True).stdout or 'tree clean')
