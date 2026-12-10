export function isDemoModeEnabled(value) {
  return value === 'true';
}

// Direct comparison (not via the helper) so Vite can fold this to a literal
// at build time and drop the demo-only branches from production bundles.
export const DEMO_MODE_ENABLED = import.meta.env?.VITE_DEMO_MODE === 'true';
