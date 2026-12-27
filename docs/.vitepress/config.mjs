import { defineConfig } from 'vitepress';

export default defineConfig({
  base: '/AIStudioBridge/',
  cleanUrls: true,
  lastUpdated: true,
  rewrites(id) {
    if (id.endsWith('.en.md')) {
      return `en/${id.replace(/\.en\.md$/, '.md')}`;
    }
    return id;
  },
  locales: {
    root: {
      label: '简体中文',
      lang: 'zh-CN',
      title: 'AIStudioBridge',
      description: '零本地进程、浏览器原生跨标签页 Google AI Studio 会话桥接器',
      themeConfig: {
        nav: [
          { text: '首页', link: '/' },
          { text: '使用指南与稳定链接', link: '/guide' },
          { text: 'Releases', link: 'https://github.com/jiozhaoyue/AIStudioBridge/releases' },
        ],
        sidebar: [
          {
            text: '文档导航',
            items: [
              { text: '项目概览', link: '/' },
              { text: '安装、稳定脚本链接与排错', link: '/guide' },
            ],
          },
        ],
        socialLinks: [{ icon: 'github', link: 'https://github.com/jiozhaoyue/AIStudioBridge' }],
        search: { provider: 'local' },
      },
    },
    en: {
      label: 'English',
      lang: 'en-US',
      link: '/en/',
      title: 'AIStudioBridge',
      description: 'Zero-backend browser-native cross-tab bridge for Google AI Studio',
      themeConfig: {
        nav: [
          { text: 'Home', link: '/en/' },
          { text: 'Guide & Stable URLs', link: '/en/guide' },
          { text: 'Releases', link: 'https://github.com/jiozhaoyue/AIStudioBridge/releases' },
        ],
        sidebar: [
          {
            text: 'Documentation',
            items: [
              { text: 'Overview', link: '/en/' },
              { text: 'Install, Stable URLs & Troubleshooting', link: '/en/guide' },
            ],
          },
        ],
        socialLinks: [{ icon: 'github', link: 'https://github.com/jiozhaoyue/AIStudioBridge' }],
        search: { provider: 'local' },
      },
    },
  },
});
