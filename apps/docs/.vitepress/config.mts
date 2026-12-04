import { defineConfig } from 'vitepress';
import { renderSearchPage, exampleSearchPlugin } from '../scripts/search.mjs';
import { exampleSEO, documentationSEO, sitemapItems } from '../scripts/seo.mjs';
import { docsUrl } from '../scripts/site.mjs';
import path from 'node:path';
import { discoverExamples, resolveExample, exampleSourcePath } from '../scripts/examples.mjs';
import { changelogPages, guideNavigation } from '../scripts/navigation.mjs';
import examples from './examples.generated.json';
import apiSections from './api.generated.json';
const guideSidebar = guideNavigation(path.resolve(import.meta.dirname,'../guides')).map(({text,items})=>({text,items}));
const apiSidebar = apiSections.map(({text,items},index)=>({
  text,collapsed:index>0,
  items:items.map(item=>item.items?{...item,collapsed:true}:item),
}));
const changelogSidebar = changelogPages.map(version => ({text: version, link: `/changelog/${version}`}));
export default defineConfig({
  lang: 'en-US',
  title: 'RZMPS',
  description: 'Modular particle effects for Three.js',
  srcExclude: ['public/**', 'README.md'],
  base: new URL(docsUrl).pathname,
  sitemap: { hostname: docsUrl, transformItems: sitemapItems },
  head: [['meta', {name:'theme-color',content:'#3451b2'}], ['link', {rel:'icon',type:'image/png',href: `${new URL(docsUrl).pathname}favicon.png`}]],
  transformHead: ({ pageData }) => {
    const example = discoverExamples().find(entry => entry.id === pageData.frontmatter.example);
    return example ? exampleSEO(example) : documentationSEO(pageData);
  },
  transformPageData(pageData) {
    pageData.frontmatter.lastUpdated = false;
    const example = discoverExamples().find(entry => entry.id === pageData.frontmatter.example);
    if (example) { pageData.title = example.title; pageData.description = example.description; }
  },
  vite: {
    define: {
      'import.meta.env.PREVIEW_MEDIA_BASE_URL': JSON.stringify(process.env.PREVIEW_MEDIA_BASE_URL || ''),
    },
    server: { port: 3001, strictPort: true },
    plugins: [exampleSearchPlugin(), {
      name: 'rzmps-source-regions',
      enforce: 'pre',
      configureServer(server) {
        const base = new URL(docsUrl).pathname;
        server.middlewares.use((req, _res, next) => {
          const url = new URL(req.url || '/', 'http://localhost');
          if (url.pathname === base.slice(0, -1)) req.url = base + url.search;
          next();
        });
      },
      transform(code, id) {
        if (!id.endsWith('.md') || !code.includes('<ExampleCode') || !/^example: /m.test(code)) return;
        const exampleId = code.match(/^example: ([\w-]+)$/m)?.[1];
        const example = discoverExamples().find(e=>e.id===exampleId);
        if (!example) throw new Error(`Unknown example: ${id}`);
        this.addWatchFile(exampleSourcePath(example));
        return resolveExample(code, example);
      },
    }],
  },
  themeConfig: {
    siteTitle: 'RZMPS',
    search: { provider: 'local', options: { _render: renderSearchPage } },
    nav: [
      { text:'Getting Started', link:'/guides/first-particle-system' },
      { text:'Guides', link:'/guides/' },
      { text:'API Reference', link:'/api/' },
      { text:'Examples', link:'/examples/' },
      { text:'AI Assistants', link:'/guides/ai-coding-assistants' },
      { text:'Changelog', link:changelogSidebar[0].link },
      { text:'Contributing', link:'/contributing' },
    ],
    sidebar: {
      '/api/': [{text:'API Reference',link:'/api/'},...apiSidebar],
      '/': [
        {text:'Guide Overview',link:'/guides/'},
        ...guideSidebar,
        {text:'API Reference',link:'/api/'},
        {text:'Examples',collapsed:true,items:examples.map(e=>({text:e.title,link:`/examples/${e.id}`}))},
        {text:'Changelog',collapsed:true,items:changelogSidebar},
        {text:'Contributing',link:'/contributing'},
      ],
    },
    socialLinks: [{icon:'github',link:'https://github.com/rzmay/rzmps'}],
  },
});
