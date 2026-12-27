/**
 * @file 前端入口：挂载 React 应用
 *
 * 外层依次包裹：
 *   StrictMode    —— 开发时帮助发现潜在问题
 *   BrowserRouter —— 前端路由（/login、/、/game/:game/:id）
 *   StoreProvider —— 全局状态（登录、连接、大厅、牌桌）
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { initI18n } from './i18n.js';
import './styles.css';

// 推荐链接（/login?ref=推荐码）：先把推荐码存起来，注册时自动填上（中途跳转、刷新都不会丢）
const refCode = new URLSearchParams(window.location.search).get('ref');
if (refCode) localStorage.setItem('quwan_ref', refCode.slice(0, 32));

// 先加载当前语言的翻译表，再加载 App：各模块顶层的常量（标签、菜单）里直接调用 T() 也能拿到译文
// （不用顶层 await：要兼容 Safari 14 等老浏览器）
(async () => {
  await initI18n();
  const [{ default: App }, { StoreProvider }] = await Promise.all([import('./App.jsx'), import('./store.jsx')]);
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <BrowserRouter>
        <StoreProvider>
          <App />
        </StoreProvider>
      </BrowserRouter>
    </React.StrictMode>,
  );
})();
