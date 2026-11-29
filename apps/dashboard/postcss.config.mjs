// Tailwind 4 runs as a PostCSS plugin: Next passes every CSS file through PostCSS, and this
// plugin expands `@import "tailwindcss"` and the utility classes used in the code.
export default {
  plugins: {
    '@tailwindcss/postcss': {},
  },
};
