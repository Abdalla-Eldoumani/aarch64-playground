// jsdom doesn't implement window.matchMedia. react-hot-toast's
// `prefersReducedMotion()` calls it on first render, so without
// this stub any test that mounts <Toaster /> throws. It asks for reduced motion,
// so what a test reads is where a movement ends, unless the test says otherwise.
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}
