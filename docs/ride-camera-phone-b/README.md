# Phone riding camera (branch `ride-camera-phone-b`)

Real ride frames captured from the running app (`npm run dev`, Playwright +
Chromium/SwiftShader). The scripted full loop is driven by the app's own
tune-panel harness with the wave seed `perfect-wave` and the catch outcome
forced to `ride`.

| file | viewport | what it shows |
| --- | --- | --- |
| `ride-portrait-390x844.png` | 390 x 844 | portrait phone, first ride frame: board nose, the wave's foam line running ahead to the shore, beach on the horizon |
| `ride-portrait-390x844-b.png` | 390 x 844 | portrait phone, ~2.3 s later in the same ride (board bottom-left, rider shadow on the face) |
| `ride-portrait-390x844-takeoff.png` | 390 x 844 | portrait phone, the take-off frame just before the ride starts |
| `ride-landscape-844x390.png` | 844 x 390 | landscape phone, the ride frame: the wave's foam/whitewater line runs down the middle of the frame to the shore |
| `ride-landscape-844x390-b.png` | 844 x 390 | landscape phone, the next ride frame (board and rider in frame) |

The landscape frames come from the same scripted journey: the capture harness
plays the loop at 390x844 (where the loop completes) and rotates the viewport
to 844x390 at the take-off, so the ride itself is rendered at the phone
landscape aspect.

## Measured framing (real ride frame, `inwave` seed, wave `inwave-0`)

`before` = the shipped behaviour (designed vertical FOV, no composition offset).
`after` = this branch.

| viewport | | vFOV | HFOV | aim yaw | wave-arm NDC x | exit-wave NDC x |
| --- | --- | --- | --- | --- | --- | --- |
| 390 x 844 | before | 94.0 deg | 52.7 deg | -153.8 deg | 0.80 | 0.17 |
| 390 x 844 | after | 111.2 deg | 68.0 deg | -141.8 deg | 0.29 | -0.17 |
| 844 x 390 | before | 84.0 deg | 125.7 deg | -153.8 deg | 0.20 | 0.04 |
| 844 x 390 | after | 84.0 deg | 125.7 deg | -153.8 deg | 0.20 | 0.04 |
| 16:9 | before/after | 84.0 deg | 116.0 deg | -153.8 deg | 0.25 | 0.05 |

* the horizontal FOV in portrait rises from 52.7 deg to the 68 deg floor;
* the aim turns 12.0 deg toward the wave-arm side in portrait and 0 deg in the
  wide aspects, so the landscape / desktop composition is unchanged;
* the wave arm moves from NDC x = 0.80 (the frame edge, effectively invisible)
  to NDC x = 0.29, and the wave exit stays inside the frame in both
  orientations.
