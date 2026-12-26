import fs from 'node:fs';
import path from 'node:path';
import { CAINIAO_URLS } from './browser.mjs';

export async function inspectPage({ page, dataDir, emit, target }) {
  await page.goto(target === 'orders' ? CAINIAO_URLS.orders : CAINIAO_URLS.refunds, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000);
  emit({ type: 'progress', stage: 'inspect', message: '正在读取当前页面结构供接入核对' });
  const structure = await page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const pick = (selector) => [...document.querySelectorAll(selector)].filter(visible).slice(0, 250).map((element) => ({
      tag: element.tagName.toLowerCase(),
      text: (element.innerText || element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 160),
      className: typeof element.className === 'string' ? element.className.slice(0, 160) : '',
      role: element.getAttribute('role') || ''
    }));
    const inputs = [...document.querySelectorAll('input,textarea,select')].filter(visible).slice(0, 250).map((element) => ({
      tag: element.tagName.toLowerCase(), type: element.getAttribute('type') || '', placeholder: element.getAttribute('placeholder') || '',
      name: element.getAttribute('name') || '', id: element.id || '', className: typeof element.className === 'string' ? element.className.slice(0, 160) : '',
      ariaLabel: element.getAttribute('aria-label') || '', surroundingText: (element.closest('.ant-form-item,.next-form-item,.el-form-item')?.innerText || '').replace(/\s+/g, ' ').slice(0, 160)
    }));
    return {
      url: location.href, title: document.title, bodyText: (document.body.innerText || '').slice(0, 20000),
      buttons: pick('button,[role="button"],a'), inputs, tableHeaders: pick('th,[role="columnheader"]'),
      dialogText: pick('[role="dialog"],.ant-modal,.next-dialog,.el-dialog').map((item) => item.text)
    };
  });
  const dir = path.join(dataDir, 'diagnostics');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = Date.now();
  const jsonPath = path.join(dir, `inspect-${target}-${stamp}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(structure, null, 2), 'utf8');
  await page.screenshot({ path: path.join(dir, `inspect-${target}-${stamp}.png`), fullPage: true }).catch(() => {});
  return { file: jsonPath, url: structure.url, title: structure.title, buttons: structure.buttons.length, inputs: structure.inputs.length };
}
