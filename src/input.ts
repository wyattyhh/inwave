// One input only: a continuous pointer drag (mouse + touch unified through
// Pointer Events). No keyboard, no buttons, no multi-touch required.
//
// Drag semantics (owner control scheme, 2026-12-31):
//   up              -> paddle forward / lie prone from sitting
//   up-left/up-right -> diagonal positioning
//   down            -> prone: sits up immediately (body action on input),
//                      then continuing the hold to turnHold (default 0.8 s)
//                      triggers the seated pivot turn in one fluid motion.
//                      Releasing earlier leaves the surfer sitting facing the
//                      sea; sitting + held pull also commits at turnHold.
//                      After pop-up (TAKEOFF/RIDING) all drag directions only
//                      sway the camera/gaze; a down swipe never sits or lies
//                      the standing rider down.
//   distance        -> intensity
//   pointer speed   -> intent change rate
//   release         -> gradual release
//
// The layer below only produces a continuous DragFrame. It never drives
// animation directly; Intent -> Locomotion -> Pose consume it.

export type DragAction = "idle" | "paddle" | "positioning" | "turn";

export interface DragFrame {
  active: boolean;
  action: DragAction;
  /** Drag offset from the press point in CSS pixels, +x right, +y down. */
  dx: number;
  dy: number;
  /** Unit drag direction while active, zero when idle. */
  dirX: number;
  dirY: number;
  /** Normalised intensity 0..1 with the dead zone removed. */
  distance: number;
  /** Smoothed pointer speed in reference widths per second (0..4). */
  speed: number;
  /** Reference drag distance in CSS pixels for this viewport. */
  refPx: number;
  pressX: number;
  pressY: number;
  pointerId: number;
  /** True for the first sample after the pointer is released. */
  released: boolean;
}

export const DEAD_ZONE_PX = 10;
export const UP_CONE = (35 * Math.PI) / 180;
export const DOWN_CONE = (35 * Math.PI) / 180;
export const REFERENCE_FRACTION = 0.38;
export const MIN_REFERENCE_PX = 120;
export const MAX_SPEED_NORM = 4;

export function referenceDistance(viewportMin: number): number {
  return Math.max(MIN_REFERENCE_PX, viewportMin * REFERENCE_FRACTION);
}

/** Classify a drag vector by angle from straight up. */
export function classifyDrag(dx: number, dy: number, deadZone = DEAD_ZONE_PX): DragAction {
  const mag = Math.hypot(dx, dy);
  if (mag < deadZone) return "idle";
  const angle = Math.atan2(dx, -dy);
  if (Math.abs(angle) <= UP_CONE) return "paddle";
  if (Math.abs(angle) >= Math.PI - DOWN_CONE) return "turn";
  return "positioning";
}

export function idleFrame(speed = 0, released = false): DragFrame {
  return {
    active: false,
    action: "idle",
    dx: 0,
    dy: 0,
    dirX: 0,
    dirY: 0,
    distance: 0,
    speed,
    refPx: 0,
    pressX: 0,
    pressY: 0,
    pointerId: -1,
    released,
  };
}

/** Pure frame builder, shared by the DOM controller and unit tests. */
export function buildDragFrame(
  active: boolean,
  dx: number,
  dy: number,
  pointerSpeedPx: number,
  viewportMin: number,
  pressX = 0,
  pressY = 0,
  pointerId = 0,
  released = false,
): DragFrame {
  if (!active) return { ...idleFrame(0, released), refPx: referenceDistance(viewportMin), pressX, pressY, pointerId };
  const ref = referenceDistance(viewportMin);
  const mag = Math.hypot(dx, dy);
  const action = classifyDrag(dx, dy);
  const dirX = mag > 1e-6 ? dx / mag : 0;
  const dirY = mag > 1e-6 ? dy / mag : 0;
  const trimmed = Math.max(0, mag - DEAD_ZONE_PX);
  const distance = Math.min(1, trimmed / Math.max(1, ref - DEAD_ZONE_PX));
  const speed = Math.min(MAX_SPEED_NORM, Math.max(0, pointerSpeedPx / ref));
  return {
    active: true,
    action,
    dx,
    dy,
    dirX,
    dirY,
    distance,
    speed,
    refPx: ref,
    pressX,
    pressY,
    pointerId,
    released: false,
  };
}

/** Pointer Events controller; one active pointer at a time. */
export class PointerDrag {
  private readonly el: HTMLElement;
  private pointerId: number | null = null;
  private pressX = 0;
  private pressY = 0;
  private lastX = 0;
  private lastY = 0;
  private lastTime = 0;
  private velocityPx = 0;
  private smoothX = 0;
  private smoothY = 0;
  private frame: DragFrame = idleFrame();
  private releasePending = false;

  constructor(el: HTMLElement) {
    this.el = el;
    el.addEventListener("pointerdown", this.onDown);
    el.addEventListener("pointermove", this.onMove);
    el.addEventListener("pointerup", this.onUp);
    el.addEventListener("pointercancel", this.onUp);
    el.addEventListener("lostpointercapture", this.onLostCapture);
    window.addEventListener("blur", this.onBlur);
    // Fallback when pointer capture is unavailable: the release may land on
    // the window instead of the element.
    window.addEventListener("pointerup", this.onUp);
    window.addEventListener("pointercancel", this.onUp);
  }

  private viewportMin(): number {
    const w = this.el.clientWidth || window.innerWidth || 360;
    const h = this.el.clientHeight || window.innerHeight || 640;
    return Math.min(w, h);
  }

  private onDown = (e: PointerEvent): void => {
    // Single input: ignore extra touches and non-primary mouse buttons.
    if (this.pointerId !== null) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    this.pointerId = e.pointerId;
    this.pressX = e.clientX;
    this.pressY = e.clientY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.lastTime = performance.now();
    this.velocityPx = 0;
    this.smoothX = 0;
    this.smoothY = 0;
    this.releasePending = false;
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // Capture can fail on synthetic or already-released pointers.
    }
    this.frame = buildDragFrame(true, 0, 0, 0, this.viewportMin(), this.pressX, this.pressY, e.pointerId);
    e.preventDefault();
  };

  private onMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.pointerId) return;
    // Stale mouse drag after the button was released outside the window
    // without a delivered pointerup (capture unavailable): stop steering.
    if (e.pointerType === "mouse" && e.buttons === 0) {
      this.release();
      return;
    }
    const now = performance.now();
    const dt = Math.max((now - this.lastTime) / 1000, 1 / 240);
    const step = Math.hypot(e.clientX - this.lastX, e.clientY - this.lastY);
    const inst = step / dt;
    this.velocityPx += (inst - this.velocityPx) * (1 - Math.exp(-dt / 0.09));
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.lastTime = now;
    // Action executes immediately on input: the drag vector follows the raw
    // pointer offset (no low-pass ramp). The dead zone still absorbs jitter.
    this.smoothX = e.clientX - this.pressX;
    this.smoothY = e.clientY - this.pressY;
    this.frame = buildDragFrame(
      true,
      this.smoothX,
      this.smoothY,
      this.velocityPx,
      this.viewportMin(),
      this.pressX,
      this.pressY,
      e.pointerId,
    );
    e.preventDefault();
  };

  private onUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.pointerId) return;
    this.release();
  };

  private onLostCapture = (e: PointerEvent): void => {
    if (e.pointerId === this.pointerId) this.release();
  };

  private onBlur = (): void => {
    if (this.pointerId !== null) this.release();
  };

  private release(): void {
    this.pointerId = null;
    this.releasePending = true;
    this.velocityPx = 0;
    this.smoothX = 0;
    this.smoothY = 0;
    this.frame = idleFrame(0, true);
  }

  /** Latest continuous frame; the release edge is reported exactly once. */
  sample(): DragFrame {
    if (this.pointerId !== null) {
      const now = performance.now();
      const dt = (now - this.lastTime) / 1000;
      if (dt > 0) {
        // Hold the raw pointer offset (action already applied immediately)
        // and let the pointer speed decay while the finger rests.
        this.smoothX = this.lastX - this.pressX;
        this.smoothY = this.lastY - this.pressY;
        this.velocityPx *= Math.exp(-dt / 0.09);
        this.lastTime = now;
        this.frame = buildDragFrame(
          true,
          this.smoothX,
          this.smoothY,
          this.velocityPx,
          this.viewportMin(),
          this.pressX,
          this.pressY,
          this.pointerId,
        );
      }
    }
    const out = this.frame;
    if (this.releasePending) {
      out.released = true;
      this.releasePending = false;
    } else {
      out.released = false;
    }
    return out;
  }

  dispose(): void {
    this.el.removeEventListener("pointerdown", this.onDown);
    this.el.removeEventListener("pointermove", this.onMove);
    this.el.removeEventListener("pointerup", this.onUp);
    this.el.removeEventListener("pointercancel", this.onUp);
    this.el.removeEventListener("lostpointercapture", this.onLostCapture);
    window.removeEventListener("blur", this.onBlur);
    window.removeEventListener("pointerup", this.onUp);
    window.removeEventListener("pointercancel", this.onUp);
  }
}
