# Decision: complete flat-cartoon human model (~1.78 m) with eye-mounted GoPro camera

Date: 2027-01-02 (Wyatt)
Status: accepted, refactor in progress. Supersedes body-rig-v2 ("no torso mesh / invisible anchors")
and the independent tuned first-person camera constants as a source of eye positions.

## Owner requirement
- One complete flat-colour cartoon human model, ~1.78 m tall, real proportions relative to the
  real 7'8" surfboard (2.34 m × 0.55 m; BOARD_DIMS unchanged).
- Camera rigidly at the person's eyes (first-person GoPro / head-mounted). Body parts outside the
  lens / behind the camera are hidden naturally; no floating detached limbs or pieces appearing
  out of nowhere. Looking down on the board shows a connected body.
- Correct foundation/algorithm first: if current architecture conflicts, refactor it — do not
  patch symptoms onto the wrong model (recorded in AGENTS.md "Correct-layer rule").

## Conflict audit (current main at 2027-01-02)
1. **Camera is independent of any body/eye.** `src/scene.ts` builds the eye from tuned constants
   (`proneY = 0.450`, `proneZ = portrait ? 0.04 : -0.04`, `sitY = seated.eyeY`,
   `standY = RIDE_CAMERA.standEyeY = 1.02`, `standEyeZ = 0.16`, lerped by `bodySit`/`popUpS`).
   There is no head/eye joint; `src/params.ts` `RIDE_CAMERA` and many tests parse these literals.
   This directly conflicts with "camera at skeleton eye".
2. **No complete body exists.** `src/scene.ts` renders MakeHuman arm meshes + separate rigid
   thigh/knee/shin/foot meshes + underwater tint copies; the torso mesh was deliberately removed
   (`body-rig-v2`, 2027-01-01/02) leaving only invisible shoulder anchors (`TORSO_CAPSULE` in
   `src/body-pose.ts`); no head/neck mesh. Looking down exposes disconnected limbs (verified in
   `ride_lookdown.png` / `ride_lookright.png`).
3. **Body dimensions are not 1.78 m real proportions.** `BODY_LIMBS` uses thigh 0.34 m / shin
   0.34 m and a low crouch hip (deck + 0.48 m), far shorter than a 1.78 m human (thigh ≈ 0.45,
   shin ≈ 0.44, hip height ≈ 0.93 upright, shoulder ≈ 1.46, eye ≈ 1.66; arm mesh 0.554 m scaled
   ~1.06 to ≈ 0.59 m). Feet/leg anchors, prone placement, seated anchors and tests were solved
   around those short fake limbs.
4. **Prone A-deck hand placement was solved against the old camera + short arms**, not against a
   full prone torso/head position on the real board; eye at z ≈ +0.04 with a 1.78 m body would
   overhang the 2.34 m board tail by ~0.35 m, so the prone body/camera must be re-placed with real
   proportions (head forward third, feet near tail, within arm reach; no clipping).
5. **Tests encode the old fake architecture**: `seated-body-frustum.test.mjs` ("no torso mesh or
   material is rendered in any first-person state", standing short-limb contracts),
   `body-composition.test.mjs` / `camera-body-clearance.test.mjs` / `body-clipping.test.mjs`
   parse scene camera literals (`proneY`, `proneZ`, `nonRideFov`, `proneWiden`, `pitch lift`),
   `opening-wave.test.mjs` / board framing tests measure the old prone view, `ride-camera-phone`
   / `camera-rig` use `RIDE_CAMERA.standEyeY/Z`.
   These are stale contracts of the wrong foundation: rewrite them against the new skeleton eye
   anchor and recalibrate framing measurements from fresh captures; never weaken invariants.

Board geometry (`src/board-physics.ts` BOARD_DIMS length 2.34 m, width 0.55 m) already matches a
7'8" funboard and is kept. Sea/wave/gameplay logic, steering/pose-feel lanes and board rollback
are orthogonal and stay as they are.

## Refactor architecture
1. **Skeleton contract (`src/body-pose.ts`)**: `HUMAN` constants (1.78 m) and full-body pose
   (`FullBodyPose`/existing pose types extended) with eye, head center/axes, neck base/top,
   spine base/mid/top, torso frame, shoulders, hips, legs, eye anchor; single pose solver for
   prone/seated/standing plus blends; all lengths/anchors derived from real proportions relative
   to the board.
2. **Flat-cartoon body mesh module (`src/human-body.ts`)**: procedural toon meshes for torso/chest
   (rashguard), shorts hips/thighs, knees, shins, feet, neck/head (head hidden inside in
   first-person, present in model/third-person), using the scene palette; limb meshes attach to
   skeleton joints with overlapping joint caps (no gaps/no floating); arms reuse existing MakeHuman
   SkinnedMesh scaled to 1.78 m proportions and attached at the same shoulder anchors.
3. **Eye camera**: renderer camera position = `pose.eye` transformed into world (board frame);
   head orientation/gaze/glance adds look rotation; gimbal stabilization stays. FOV/framing
   retuned only on top of the correct eye anchor; old independent `proneY/sitY/standY` literals
   removed as a source. Near plane safety and GoPro visibility tests.
4. **Migration**: land skeleton + mesh module first with unit tests, then wire scene/camera/arms,
   then rewrite stale body/camera tests with new measured baselines, then full-action real-WebGL
   captures (portrait + landscape, noon + night) through `scripts/body-motion-check.mjs`, strict
   no-clipping, full `npm test`, build ≤ 300 KB gzip; preview-only until Wyatt's phone approval.

## Verification invariants
- Upright standing skeleton height 1.779–1.781 m (soles→head top), eye ≈ 1.66 m; limb lengths in
  human ratios; board fit verified (prone body lies on board without undue tail/nose overhang;
  feet on deck in standing; seated hips/knees/feet relative to 2.34×0.55 m board).
- Camera position equals eye anchor for every pose; no independent tuned eye-height constants.
- All body meshes stay connected at joints across pose blends; no body vertex inside board hull,
  no arm/leg/torso interpenetration, no body geometry within near sphere 0.10 m of camera.
- GoPro acceptance: prone hands enter from edges; sitting hands/knees/feet natural; riding forward
  shows no floating fragments; swipe-down look shows connected chest/hips/legs/feet/arms; look
  left/right/up clean; portrait+landscape+night captures reviewed by Leader before preview.
