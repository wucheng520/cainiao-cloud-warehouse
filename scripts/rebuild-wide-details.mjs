import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/main/database.mjs';
import { readExportFile } from '../src/main/importer.mjs';

const dataDir = path.resolve(process.argv[2] || process.env.REFUND_RETURN_DATA_DIR || '');
if (!process.argv[2] && !process.env.REFUND_RETURN_DATA_DIR) {
  throw new Error('请传入数据目录，例如：node scripts/rebuild-wide-details.mjs C:/path/to/data');
}

const downloadsDir = path.join(dataDir, 'downloads');
if (!fs.existsSync(downloadsDir)) throw new Error(`找不到导出文件目录：${downloadsDir}`);

const exports = fs.readdirSync(downloadsDir)
  .filter((name) => name.endsWith('.xlsx'))
  .map((name) => ({ name, kind: name.startsWith('platform-orders-') ? 'orders' : name.startsWith('refund-returns-') ? 'returns' : '' }))
  .filter((item) => item.kind)
  .map((item) => ({ ...item, mtime: fs.statSync(path.join(downloadsDir, item.name)).mtimeMs }))
  .sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));

if (!exports.length) throw new Error('导出文件目录中没有可恢复的订单或销退单文件');

const store = await Store.open(dataDir);
try {
  const results = [];
  for (const item of exports) {
    const file = path.join(downloadsDir, item.name);
    const source = store.get('SELECT 编号 FROM 来源文件 WHERE 类型 = ? AND 文件名 = ? ORDER BY 编号 DESC LIMIT 1', [item.kind, item.name]);
    if (!source) throw new Error(`来源文件表中找不到已登记的导出文件：${item.name}`);
    const parsed = readExportFile(file, item.kind);
    const result = store.backfillWideDetails(parsed, source.编号, false);
    results.push({ 文件名: item.name, 类型: item.kind, 导出行数: result.details, 订单或销退单数: result.parents, 未匹配跳过: result.unmatched });
  }
  store.persist();
  store.close();
  console.log(JSON.stringify(results, null, 2));
  console.log('宽表明细恢复完成');
} catch (error) {
  // 未最终写回磁盘；直接关闭内存库，避免把部分文件的结果写入。
  store.db.close();
  throw error;
}

