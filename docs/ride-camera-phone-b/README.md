# Phone riding camera (branch `ride-camera-phone-b`)

Real ride frames captured from the running app (`npm run dev`, Playwright +
Chromium/SwiftShader) at the two phone aspects, on the seeded wave schedule
`perfect-wave` with the catch outcome forced to `ride`.

| file | viewport | what it shows |
| --- | --- | --- |
| `ride-portrait-390x844.png` | 390 x 844 | portrait phone, first ride frame |
| `ride-portrait-390x844-b.png` | 390 x 844 | portrait phone, ~2.3 s later in the same ride |
| `ride-landscape-844x390.png` | 844 x 390 | landscape phone, same ride moment |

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
  wide aspects, so the landscape / desktop composition is bit-for-bit unchanged;
* the wave arm moves from NDC x = 0.80 (the frame edge, effectively invisible)
  to NDC x = 0.29, and the wave exit stays inside the frame in both
  orientations.
