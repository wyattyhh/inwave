# Roadmap

Each milestone is done only when Wyatt has played it and nodded.

## Milestone 1 — Screensaver
- [ ] Open the page and already be prone in the sea: calm sea + board tip + hands first frame, wave system fades in
- [ ] Analytic reef wave field: sets, right-hand peel, random quality (peel angle)
- [ ] Real-time sky/sea colour (noon glitter, sunset gold, moonlight + stars with brightness floor)
- [ ] Seconds-fast load within budget

## Milestone 2 — Wave selection
- [ ] Wave-reading visual cues (shoulder shape, peak, face darkening, set rhythm, glitter break)
  - 2027-01-02: opening-wave readability fixed on branch `fix/opening-wave-readable`
    (base `d2d0338b`: first readable wave 9.57 s -> 4.57 s, longest lull
    37 s -> 23 s cap, CPU/GPU parity bug in the face onset fixed) - pending
    Wyatt's harsh acceptance.
  - 2027-01-02 (owner playtest): branch `fix/opening-perfect-then-realistic`
    (base `8bacc8e`) - one fixed perfect opening wave at 15 s then realistic
    rhythm (gap 12-18 s, lull 30-55 s, no caps); first readable 4.52 s,
    longest arrival gap 53.70-54.96 s, 2.55-2.80 waves/min per seed - pending
    Wyatt's phone playtest.
- [ ] Turn-around animation, interruptible, stops at intermediate angle; push up again to paddle
- [ ] Paddling and catch judgement; missing a wave does nothing

## Milestone 3 — Riding
- [ ] Auto pop-up on catch, viewpoint rises, feet and board visible looking down
  - 2027-01-02: first-person body rig fixed on branch `fix/mobile-body-rig`
    (seated real-rail hands + shared board-pitch camera frame + 10 deg seated
    widen; complete standing torso/arms/legs/feet; prone portrait arms enter
    from the bottom) - merged into `main` with night-sea slice, full 526/526,
    build 250.0KB gzip, preview deployed; pending Wyatt's phone playtest.
  - 2027-01-02: night sea deep indigo + single moon reflection column
    (branch `visual/night-sea-moonlight`, display-only) - merged into `main`,
    full 526/526, build 250.0KB gzip, preview deployed; pending Wyatt's night
    playtest.
- [ ] Gaze steering: look at shoulder / shore / back; trim up and down the face; cutback
- [ ] Ride ends back into prone, no wipeout punishment

## Milestone 4 — Paddle back out
- [x] Paddle back to the lineup
- [x] Push over small waves, turtle-roll big ones (mid-length board)
- [x] Auto paddle-back to position after being pushed; no drift when idle
- [ ] Wyatt gate: plays the full loop and nods

## Milestone 5 — Finish
- [x] Procedural ocean sound, click toggle, default off
- [ ] `?tune` parameter panel complete; defaults frozen from Wyatt's tuning (panel done, freeze pending)
- [x] Corner identity: inwave, GitHub link, Wyatt
- [ ] Final production polish on inwave.cc (device pass, performance pass on real GPU, deploy switch pending)

## Later / parking lot
- Left-hand wave / direction switch (parameter hook left in place)
- Weather or real swell data (explicitly out for now)