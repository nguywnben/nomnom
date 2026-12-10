// Skip-to-content link (WCAG 2.4.1 Bypass Blocks): visually hidden until
// keyboard focus, then jumps straight to the layout's <main id="main-content">.
// Render as the first focusable element inside each layout shell.
export default function SkipLink() {
  return (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[200] focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-on-primary"
    >
      Bỏ qua tới nội dung chính
    </a>
  );
}
