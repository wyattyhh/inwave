import { WebGLRenderer } from "three";

// Slice 1.1 boot stub: prove the toolchain and the Three.js bundle size.
// The scene itself lands in slice 1.4; the wave system in 1.5.
const canvas = document.querySelector<HTMLCanvasElement>("#scene");
if (!canvas) throw new Error("missing #scene canvas");

const renderer = new WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x0a4a63, 1);
renderer.clear();

window.addEventListener("resize", () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.clear();
});
