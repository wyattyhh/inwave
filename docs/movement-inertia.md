# Character movement and inertia

Core experience requirement (Wyatt, 2026-12-30). The character is not
a game object responding to commands, but a real surfer with their
own movement laws and body inertia. This is not an instant-response
platformer; it emphasises continuous motion, action transitions and
real surfing feel.

Input is guidance, not direct control. The character is an
independent body with a centre of mass and inertia, gradually
adjusting its movement state under the user's guidance.

## Requirements

1. Progressive acceleration: pressing forward does not reach max
   speed instantly. Animation, posture and speed change together,
   showing gradual effort.
2. Natural deceleration: releasing forward does not stop instantly.
   Speed and body motion decay with inertia to a smooth stop or the
   matching natural state.
3. Complete direction change: forward to backward never reverses
   instantly. Decelerate, shift centre of mass, change posture,
   apply reverse effort, then complete the turn.
4. Interruptible actions: every transition supports real-time
   interruption. New input blends from the current actual action
   state; never force-finish the old animation, never snap posture.
5. Action-physics consistency: posture, centre of mass, limbs, board
   direction and speed stay coordinated. No speed change with stale
   posture, no body/board disconnect.
6. No mechanical animation: operations are not independent
   fixed-duration clips. Animation varies continuously with speed,
   acceleration, inertia and current action state.

Goal: the user feels they are guiding a real surfer, not operating a
model. Every acceleration, deceleration, turn and posture change has
process, weight and continuity, even under rapid input changes.

## Implementation principle

Input never drives animation directly. Input drives the target
movement state; movement and animation systems compute the actual
performance together.

- Input layer: user wants forward, backward, or stop.
- Movement layer: target velocity, actual velocity, acceleration,
  inertia.
- Animation layer: posture, centre of mass and action from actual
  movement state.
- Transition layer: target state may change at any moment, blending
  smoothly from current state.
