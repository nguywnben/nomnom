// Image URL builders extracted from the former mock dataset.
//   • Food photography + restaurant hero banners → Unsplash photo IDs that
//     have been stable since 2018+. We append ?w=…&q=80 sizing params.
//   • Avatars + restaurant logos → DiceBear (deterministic SVG, no auth).
// Both have generous CORS + no API key required for hot-link.

export const unsplash = (id, w = 800) =>
  `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${w}&q=80`;

export const avatar = (seed, style = 'avataaars') =>
  `https://api.dicebear.com/9.x/${style}/svg?seed=${encodeURIComponent(seed)}&radius=50`;

export const logo = (seed, style = 'shapes') =>
  `https://api.dicebear.com/9.x/${style}/svg?seed=${encodeURIComponent(seed)}&backgroundColor=171717&shape1Color=ffffff&shape2Color=cfe7ff&shape3Color=a8c8e8`;

export const helpers = { unsplash, avatar, logo };
