import { defineConfig, type HeadConfig } from 'vitepress';

// Vyzorix Designer documentation site.
// Layout follows the EasyEDA docs model: a persistent, nested left sidebar
// tree that stays visible on every page, main content, and a right-hand
// "On this page" outline. Brand (colours + fonts) mirrors www.vyzorix.com.
export default defineConfig({
  title: 'Vyzorix Designer',
  titleTemplate: ':title · Vyzorix Designer Docs',
  description:
    'Documentation for Vyzorix Designer, the browser-native, open-source PCB engineering suite from VYZORIX EDA.',
  lang: 'en-US',
  cleanUrls: true,
  lastUpdated: true,
  // Contributor guide, kept in the repo but not rendered as a site page.
  srcExclude: ['CLAUDE.md'],
  appearance: 'dark', // brand is dark-first; toggle still available

  // Standalone docs site at docs.vyzorix.com (Cloudflare Pages project vyzorix-docs), served
  // from that project's root.

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo.svg' }],
    ['meta', { name: 'theme-color', content: '#08080a' }],
    // Site analytics, the same as every Vyzorix EDA website: www.vyzorix.com/stats.js says what is
    // collected. The key comes from the build environment, as the designer's does; a build without
    // it (a fork, a local preview) adds nothing.
    ...(process.env.VITE_POSTHOG_KEY
      ? [
          [
            'script',
            {
              src: 'https://www.vyzorix.com/stats.js',
              'data-key': process.env.VITE_POSTHOG_KEY,
              'data-site': 'docs',
              defer: '',
            },
          ] as HeadConfig,
        ]
      : []),
  ],

  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'Vyzorix Designer',

    nav: [
      { text: 'Documentation', link: '/' },
      { text: 'Changelog', link: '/changelog' },
      { text: 'vyzorix.com', link: 'https://www.vyzorix.com' },
      { text: 'Launch App', link: 'https://designer.vyzorix.com' },
    ],

    // Content is authored from scratch. Add sections here as pages are created,
    // nesting them under one top group so they render as a tight, uniform list
    // of collapsible items. Example:
    //   sidebar: [{ text: "Documentation", items: [
    //     { text: "Introduction", collapsed: false, items: [
    //       { text: "Overview", link: "/introduction/" },
    //     ]},
    //   ]}],
    sidebar: [],

    outline: { level: [2, 3], label: 'On this page' },

    socialLinks: [{ icon: 'github', link: 'https://github.com/Vyzorix EDA/vyzorix-designer' }],

    search: { provider: 'local' },

    editLink: {
      pattern: 'https://github.com/Vyzorix EDA/vyzorix-designer/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },

    lastUpdated: {
      text: 'Last updated',
      formatOptions: { dateStyle: 'medium' },
    },

    footer: {
      message: 'Released under the GPL-3.0-or-later License.',
      copyright: '© VYZORIX EDA · Vyzorix Designer',
    },

    docFooter: {
      prev: 'Previous',
      next: 'Next',
    },
  },
});
