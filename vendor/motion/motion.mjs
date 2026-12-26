// ES module wrapper around the official Motion UMD build (motion.js, unchanged).
import "./motion.js";
const M = globalThis.Motion;
export const { animate, stagger, spring, frame, cancelFrame, inView, hover, press, mix } = M;
export default M;
