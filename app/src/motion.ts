/** True when the OS asks for reduced motion. CSS animations handle this in
 *  styles/06-motion.css; this is for motion driven from JS (viewport pans). */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}
