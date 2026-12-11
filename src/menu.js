'use strict';

/* 托盘菜单页：渲染状态圆点、分发点击动作 */

const $ = (s) => document.querySelector(s);

window.menuApi.onState((state) => {
  $('#visibility-label').textContent = state.visible ? '隐藏窗口' : '显示窗口';
  const topmost = $('#dot-topmost');
  topmost.classList.toggle('on', !!state.topmost);
  topmost.title = `当前状态：${state.topmost ? '开' : '关'}`;
  const autolaunch = $('#dot-autolaunch');
  autolaunch.classList.toggle('on', !!state.autolaunch);
  autolaunch.title = `当前状态：${state.autolaunch ? '开' : '关'}`;
});

for (const btn of document.querySelectorAll('.mi')) {
  btn.addEventListener('click', () => window.menuApi.sendAction(btn.dataset.action));
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.menuApi.hide();
});
