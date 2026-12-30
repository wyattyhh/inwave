// Foreground line art on a 2D overlay: board tip and hands, prone.
// Outline + colour block, matching the scene's flat style.

export interface ForegroundHandle {
  draw(t: number, bob: number, paddlePhase: number): void;
  resize(): void;
}

const INK = "rgba(6, 42, 58, 0.85)";
const BOARD = "#f2ede2";
const STRIPE = "#0e7a8a";
const SKIN = "#c98d64";

export function createForeground(canvas: HTMLCanvasElement): ForegroundHandle {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d context unavailable");
  let w = 0;
  let h = 0;
  let dpr = 1;

  function resize(): void {
    dpr = Math.min(window.devicePixelRatio, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  resize();
  window.addEventListener("resize", resize);

  function hand(x: number, y: number, s: number, flip: number): void {
    ctx!.save();
    ctx!.translate(x, y);
    ctx!.scale(flip * s, s);
    ctx!.beginPath();
    // Palm with finger bumps, simple outline shape.
    ctx!.moveTo(-16, 26);
    ctx!.quadraticCurveTo(-20, -6, -12, -22);
    ctx!.quadraticCurveTo(-8, -34, -3, -26);
    ctx!.quadraticCurveTo(0, -38, 5, -27);
    ctx!.quadraticCurveTo(9, -36, 13, -24);
    ctx!.quadraticCurveTo(20, -30, 20, -12);
    ctx!.quadraticCurveTo(24, 8, 16, 26);
    ctx!.closePath();
    ctx!.fillStyle = SKIN;
    ctx!.fill();
    ctx!.lineWidth = 2.4;
    ctx!.strokeStyle = INK;
    ctx!.stroke();
    ctx!.restore();
  }

  function draw(t: number, bob: number, paddlePhase: number): void {
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx!.clearRect(0, 0, w, h);
    const cx = w / 2;
    const baseY = h + bob * h * 0.05;
    const boardW = Math.min(w * 0.34, 340);
    const boardLen = Math.min(h * 0.52, 460);
    const sway = Math.sin(t * 0.23) * 6;

    // Board: pointed tip toward the horizon, widening to the bottom edge.
    ctx!.save();
    ctx!.translate(cx + sway, baseY);
    ctx!.beginPath();
    ctx!.moveTo(0, -boardLen);
    ctx!.quadraticCurveTo(boardW * 0.34, -boardLen * 0.72, boardW * 0.5, -boardLen * 0.25);
    ctx!.quadraticCurveTo(boardW * 0.54, 0, boardW * 0.5, 40);
    ctx!.lineTo(-boardW * 0.5, 40);
    ctx!.quadraticCurveTo(-boardW * 0.54, 0, -boardW * 0.5, -boardLen * 0.25);
    ctx!.quadraticCurveTo(-boardW * 0.34, -boardLen * 0.72, 0, -boardLen);
    ctx!.closePath();
    ctx!.fillStyle = BOARD;
    ctx!.fill();
    ctx!.lineWidth = 3;
    ctx!.strokeStyle = INK;
    ctx!.stroke();
    // Centre stripe.
    ctx!.beginPath();
    ctx!.moveTo(0, -boardLen + 14);
    ctx!.lineTo(0, 40);
    ctx!.lineWidth = Math.max(5, boardW * 0.035);
    ctx!.strokeStyle = STRIPE;
    ctx!.stroke();
    ctx!.restore();

    // Hands gripping the rails; idle paddle sway, stronger when paddling.
    const s = Math.min(w, h) / 620 + 0.55;
    const stroke = Math.sin(paddlePhase);
    const lift = Math.max(0, Math.cos(paddlePhase)) * 14;
    hand(cx - boardW * 0.52 + sway, baseY - boardLen * 0.34 + stroke * 16, s, 1);
    hand(cx + boardW * 0.52 + sway, baseY - boardLen * 0.34 - stroke * 16 - lift * 0.4, s, -1);
  }

  return { draw, resize };
}
