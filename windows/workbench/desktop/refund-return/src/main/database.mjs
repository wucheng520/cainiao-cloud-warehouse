import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';
import { SCHEMA, CANONICAL_COLUMNS, LEGACY_TABLES, LEGACY_COLUMNS, LEGACY_INDEXES, ORDER_DETAIL_COLUMNS, RETURN_DETAIL_COLUMNS, quoteName } from './schema.mjs';
import { assessReturn, hasUsableOriginalLogistics, isTerminalStatus, shanghaiDateKey } from '../shared/policy.mjs';
import { analyzeWaybillMerge, buildMergedTimeline, normalizeWaybill } from '../shared/waybill-merge.mjs';

import { mapRecords } from './importer.mjs';

const orderKey = (row) => row.订单号 || row.仓储单号 || row.ERP单号 || row.原发运单号 || row.平台单号;
const require = createRequire(import.meta.url);
const nowIso = () => new Date().toISOString();
const json = (value) => JSON.stringify(value ?? null);
const parseJson = (value, fallback = null) => {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
};

// 导出解析器仍产出英文标准键；入库前映射为数据库的中文字段，外部导入格式保持兼容。
function localizeCanonical(row, table) {
  const localized = { ...row };
  for (const [legacy, current] of Object.entries(LEGACY_COLUMNS.get(table) || {})) {
    if ((localized[current] == null || localized[current] === '') && row[legacy] != null) localized[current] = row[legacy];
  }
  return localized;
}

const DETAIL_RESERVED_COLUMNS = new Set(['平台订单编号', '销退单编号', '行号', '来源文件编号']);
const detailColumnName = (header) => DETAIL_RESERVED_COLUMNS.has(header) ? `原始_${header}` : header;

export class Store {
  constructor(SQL, file) {
    this.file = file;
    this.db = fs.existsSync(file) && fs.statSync(file).size
      ? new SQL.Database(fs.readFileSync(file))
      : new SQL.Database();
    this.db.run('PRAGMA foreign_keys = OFF');
    this.migrateLegacySchema();
    this.db.run(SCHEMA);
    this.migrateStructuredDataOnly();
    this.ensureDetailColumns('平台订单明细', ORDER_DETAIL_COLUMNS);
    this.ensureDetailColumns('销退单明细', RETURN_DETAIL_COLUMNS);
    this.ensureDefaults();
    this.migrateShippingLinks();
    this.persist();
  }

  static async open(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    const wasm = require.resolve('sql.js/dist/sql-wasm.wasm');
    const SQL = await initSqlJs({ locateFile: () => wasm });
    return new Store(SQL, path.join(dataDir, 'refund-returns.sqlite'));
  }

  migrateLegacySchema() {
    const target = this.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '销退单'");
    const legacy = this.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'refund_returns'");
    if (target && legacy) throw new Error('数据库同时存在旧版英文表和中文表，已停止自动迁移');
    if (!legacy) return;

    // 先把更早版本缺少的英文列补齐，再整体升级表名和列名。
    const columns = this.all('PRAGMA table_info(return_fields)').map((column) => column.name);
    if (!columns.includes('row_no')) {
      this.run('ALTER TABLE return_fields RENAME TO return_fields_legacy');
      this.run(`CREATE TABLE return_fields (
        return_id INTEGER NOT NULL,
        row_no INTEGER NOT NULL DEFAULT 1,
        field_name TEXT NOT NULL,
        field_order INTEGER NOT NULL,
        value_text TEXT NOT NULL DEFAULT '',
        PRIMARY KEY(return_id, row_no, field_name),
        FOREIGN KEY(return_id) REFERENCES refund_returns(id) ON DELETE CASCADE
      )`);
      this.run('INSERT INTO return_fields(return_id, row_no, field_name, field_order, value_text) SELECT return_id, 1, field_name, field_order, value_text FROM return_fields_legacy');
      this.run('DROP TABLE return_fields_legacy');
    }
    const logisticsColumns = this.all('PRAGMA table_info(logistics_current)').map((column) => column.name);
    if (!logisticsColumns.includes('shipment_kind')) {
      this.run("ALTER TABLE logistics_current ADD COLUMN shipment_kind TEXT NOT NULL DEFAULT 'return_shipment'");
    }
    if (!logisticsColumns.includes('packages_json')) {
      this.run("ALTER TABLE logistics_current ADD COLUMN packages_json TEXT NOT NULL DEFAULT '[]'");
    }

    this.transaction(() => {
      for (const name of LEGACY_INDEXES) this.run(`DROP INDEX IF EXISTS ${quoteName(name)}`);
      for (const [oldName, chineseName] of LEGACY_TABLES) {
        this.run(`ALTER TABLE ${quoteName(oldName)} RENAME TO ${quoteName(chineseName)}`);
      }
      for (const [oldTable, chineseTable] of LEGACY_TABLES) {
        for (const [oldColumn, chineseColumn] of Object.entries(LEGACY_COLUMNS.get(oldTable))) {
          this.run(`ALTER TABLE ${quoteName(chineseTable)} RENAME COLUMN ${quoteName(oldColumn)} TO ${quoteName(chineseColumn)}`);
        }
      }
    });

    const violations = this.all('PRAGMA foreign_key_check');
    if (violations.length) throw new Error(`中文结构迁移后发现 ${violations.length} 条外键异常，数据库未写回`);
    const rows = this.all('PRAGMA table_info(销退单)').map((row) => row.name);
    if (!CANONICAL_COLUMNS.every((column) => rows.includes(column))) throw new Error('中文结构迁移未完整完成，数据库未写回');
  }

  migrateStructuredDataOnly() {
    const hasOrderRawFields = this.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '平台订单原始字段'");
    const hasReturnRawFields = this.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '销退单原始字段'");
    const orderColumns = this.all('PRAGMA table_info(平台订单)').map((column) => column.name);
    const returnColumns = this.all('PRAGMA table_info(销退单)').map((column) => column.name);
    const hasOrderRawJson = orderColumns.includes('原始数据');
    const hasReturnRawJson = returnColumns.includes('原始数据');
    if (!hasOrderRawFields && !hasReturnRawFields && !hasOrderRawJson && !hasReturnRawJson) return;
    this.transaction(() => {
      if (hasOrderRawFields) this.run('DROP TABLE 平台订单原始字段');
      if (hasReturnRawFields) this.run('DROP TABLE 销退单原始字段');
      if (hasOrderRawJson) this.run('ALTER TABLE 平台订单 DROP COLUMN 原始数据');
      if (hasReturnRawJson) this.run('ALTER TABLE 销退单 DROP COLUMN 原始数据');
    });
  }

  migrateShippingLinks() {
    if (this.getSetting('shippingLinksV2', false)) return;
    this.transaction(() => {
      this.run("ALTER TABLE 销退单 ADD COLUMN 导出原发运单号 TEXT NOT NULL DEFAULT ''");
      this.run("ALTER TABLE 销退单 ADD COLUMN 导出原发快递 TEXT NOT NULL DEFAULT ''");
      for (const order of this.all('SELECT * FROM 平台订单')) {
        const details = this.all('SELECT * FROM 平台订单明细 WHERE 平台订单编号 = ? ORDER BY 行号', [order.编号]);
        const groups = new Map();
        for (const detail of details) {
          const row = mapRecords([detail], 'orders')[0]?.canonical;
          if (!row?.订单号) continue;
          const key = orderKey(row);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push({ row, detail });
        }
        // 已覆盖的主记录可由旧宽表里的原始系统单号恢复，明细沿用原来源文件。
        for (const [key, entries] of groups) {
          if (key === orderKey(order)) continue;
          const row = entries.at(-1).row;
          const fields = Object.keys(row);
          this.run(`INSERT OR IGNORE INTO 平台订单(记录键, ${fields.join(', ')}, 来源文件编号, 首次发现时间, 最近发现时间)
            VALUES(${Array(fields.length + 4).fill('?').join(', ')})`,
          [key, ...Object.values(row), order.来源文件编号, order.首次发现时间, order.最近发现时间]);
          const target = this.get('SELECT 编号 FROM 平台订单 WHERE 记录键 = ?', [key]).编号;
          for (const { detail } of entries) {
            const nextLine = this.get('SELECT COALESCE(MAX(行号), 0) + 1 AS 行号 FROM 平台订单明细 WHERE 平台订单编号 = ?', [target]).行号;
            this.run('UPDATE 平台订单明细 SET 平台订单编号 = ?, 行号 = ? WHERE 平台订单编号 = ? AND 行号 = ?', [target, nextLine, order.编号, detail.行号]);
          }
        }
        this.run('UPDATE OR IGNORE 平台订单 SET 记录键 = ? WHERE 编号 = ?', [orderKey(order) || order.记录键, order.编号]);
      }
      for (const row of this.all("SELECT 编号, 平台单号, 平台单号来源, 原发运单号, 原发快递 FROM 销退单 WHERE 原发运单号 <> '' OR 原发快递 <> ''")) {
        const details = this.all('SELECT * FROM 销退单明细 WHERE 销退单编号 = ? ORDER BY 行号', [row.编号]);
        let tracking = '';
        let carrier = '';
        for (const item of mapRecords(details, 'returns')) {
          tracking = item.canonical.原发运单号 || tracking;
          carrier = item.canonical.原发快递 || carrier;
        }
        // 无原始明细的旧库仍保留无法识别为订单管理回填的原发信息。
        if (!details.length && row.平台单号来源 !== 'order_management' &&
            !this.get('SELECT 编号 FROM 平台订单 WHERE 平台单号 = ? AND 原发运单号 = ? AND 原发运单号 <> ?', [row.平台单号, row.原发运单号, ''])) {
          tracking = row.原发运单号;
          carrier = row.原发快递;
        }
        this.run('UPDATE 销退单 SET 导出原发运单号 = ?, 导出原发快递 = ? WHERE 编号 = ?', [tracking, carrier, row.编号]);
      }
      this.backfillSharedReturnLogistics();
    });
    this.reconcilePlatformOrders(nowIso(), false);
    this.setSetting('shippingLinksV2', true, false);
  }

  backfillSharedReturnLogistics() {
    const returns = this.all("SELECT 编号, 退货运单号 FROM 销退单 WHERE 退货运单号 <> ''");
    const snapshots = new Map();
    for (const source of this.all('SELECT j.*, r.退货运单号 AS 当前运单 FROM 退回物流 j JOIN 销退单 r ON r.编号 = j.销退单编号 ORDER BY j.查询时间, j.销退单编号')) {
      const tracking = normalizeWaybill(source.退货运单号);
      if (tracking && tracking === normalizeWaybill(source.当前运单)) snapshots.set(tracking, source);
    }
    for (const row of returns) {
      const source = snapshots.get(normalizeWaybill(row.退货运单号));
      if (!source || source.销退单编号 === row.编号) continue;
      const fields = Object.keys(source).filter((key) => key !== '销退单编号' && key !== '当前运单');
      this.run(`INSERT INTO 退回物流(销退单编号, ${fields.join(', ')}) VALUES(${Array(fields.length + 1).fill('?').join(', ')})
        ON CONFLICT(销退单编号) DO UPDATE SET ${fields.map((key) => `${key} = excluded.${key}`).join(', ')}
        WHERE 退回物流.退货运单号 <> excluded.退货运单号 OR 退回物流.查询时间 < excluded.查询时间`,
        [row.编号, ...fields.map((key) => source[key])]);
    }
  }

  ensureDetailColumns(table, headers) {
    const existing = new Set(this.all(`PRAGMA table_info(${quoteName(table)})`).map((column) => column.name));
    for (const header of headers) {
      const column = detailColumnName(header);
      if (existing.has(column)) continue;
      this.run(`ALTER TABLE ${quoteName(table)} ADD COLUMN ${quoteName(column)} TEXT NOT NULL DEFAULT ''`);
      existing.add(column);
    }
  }

  insertDetailRow(table, parentColumn, parentId, rowNo, sourceFileId, cells, headers) {
    const columns = [parentColumn, '行号', '来源文件编号', ...headers.map(detailColumnName)];
    const values = [parentId, rowNo, sourceFileId, ...headers.map((header) => cells[header] || '')];
    this.run(
      `INSERT INTO ${quoteName(table)}(${columns.map(quoteName).join(', ')}) VALUES(${columns.map(() => '?').join(', ')})`,
      values
    );
  }

  // 从仍保留在磁盘上的导出文件恢复当前宽表明细；只写明细表，不改结构化主表、来源记录或判断结果。
  backfillWideDetails(parsed, sourceFileId, save = true) {
    let details = 0;
    let parents = 0;
    let unmatched = 0;
    const isOrders = parsed.kind === 'orders';
    const table = isOrders ? '平台订单明细' : '销退单明细';
    const parentColumn = isOrders ? '平台订单编号' : '销退单编号';
    this.transaction(() => {
      this.ensureDetailColumns(table, parsed.headers);
      const localRows = new Map();
      const firstYear = Number(this.getSetting('initialImportYear', new Date().getFullYear()));
      for (const item of parsed.rows) {
        const row = localizeCanonical(item.canonical, isOrders ? 'platform_orders' : 'refund_returns');
        let parentId = null;
        if (isOrders) {
          const rowKey = orderKey(row);
          if (rowKey) parentId = this.get('SELECT 编号 FROM 平台订单 WHERE 记录键 = ?', [rowKey])?.编号 || null;
        } else {
          const createdYear = Number(String(row.创建时间 || '').slice(0, 4));
          if ((!createdYear || createdYear >= firstYear) && (row.菜鸟单号 || row.仓储单号 || row.ERP单号)) {
            parentId = this.get(`SELECT 编号 FROM 销退单
              WHERE (菜鸟单号 <> '' AND 菜鸟单号 = ?) OR (仓储单号 <> '' AND 仓储单号 = ?) OR (ERP单号 <> '' AND ERP单号 = ?)
              ORDER BY CASE WHEN 菜鸟单号 = ? THEN 0 WHEN ERP单号 = ? THEN 1 ELSE 2 END LIMIT 1`, [
              row.菜鸟单号 || '', row.仓储单号 || '', row.ERP单号 || '', row.菜鸟单号 || '', row.ERP单号 || ''
            ])?.编号 || null;
          }
        }
        if (!parentId) { unmatched += 1; continue; }
        const rowNo = (localRows.get(parentId) || 0) + 1;
        if (rowNo === 1) {
          this.run(`DELETE FROM ${quoteName(table)} WHERE ${quoteName(parentColumn)} = ?`, [parentId]);
          parents += 1;
        }
        this.insertDetailRow(table, parentColumn, parentId, rowNo, sourceFileId, item.cells, parsed.headers);
        localRows.set(parentId, rowNo);
        details += 1;
      }
    });
    if (save) this.persist();
    return { details, parents, unmatched };
  }

  ensureDefaults() {
    const defaults = {
      scheduleEnabled: true,
      scheduleTime: '21:00',
      timezone: 'Asia/Shanghai',
      initialImportYear: new Date().getFullYear(),
      baselineCompleted: false,
      thresholdDays: 15,
      lastScheduledDate: '',
      loginState: '未登录',
      lastSyncStatus: '尚未同步',
      lastSyncAt: ''
    };
    for (const [key, value] of Object.entries(defaults)) {
      if (this.getSetting(key, undefined) === undefined) this.setSetting(key, value, false);
    }
  }

  persist() {
    const data = this.db.export();
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, Buffer.from(data));
    try {
      fs.renameSync(temp, this.file);
    } catch {
      fs.copyFileSync(temp, this.file);
      fs.rmSync(temp, { force: true });
    }
  }

  close() {
    this.persist();
    this.db.close();
  }

  all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    const rows = [];
    try {
      stmt.bind(params);
      while (stmt.step()) rows.push(stmt.getAsObject());
    } finally {
      stmt.free();
    }
    return rows;
  }

  get(sql, params = []) {
    return this.all(sql, params)[0] || null;
  }

  run(sql, params = []) {
    this.db.run(sql, params);
  }

  getSetting(key, fallback = null) {
    const row = this.get('SELECT 配置值 FROM 设置 WHERE 配置项 = ?', [key]);
    return row ? parseJson(row.配置值, fallback) : fallback;
  }

  setSetting(key, value, save = true) {
    this.run(`INSERT INTO 设置(配置项, 配置值, 更新时间) VALUES(?, ?, ?)
      ON CONFLICT(配置项) DO UPDATE SET 配置值 = excluded.配置值, 更新时间 = excluded.更新时间`, [key, json(value), nowIso()]);
    if (save) this.persist();
  }

  allSettings() {
    return Object.fromEntries(this.all('SELECT 配置项, 配置值 FROM 设置').map((row) => [row.配置项, parseJson(row.配置值)]));
  }

  transaction(work) {
    this.run('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.run('COMMIT');
      return result;
    } catch (error) {
      try { this.run('ROLLBACK'); } catch { /* preserve original error */ }
      throw error;
    }
  }

  registerFile(parsed, filePath, now) {
    this.run('INSERT INTO 来源文件(类型, 文件名, 文件校验码, 导入时间, 行数, 工作表名称, 列信息) VALUES(?,?,?,?,?,?,?)', [
      parsed.kind, parsed.filename, parsed.sha256, now, parsed.rows.length, parsed.sheetName || '', json(parsed.headers)
    ]);
    return this.get('SELECT last_insert_rowid() AS 编号').编号;
  }

  importParsed(parsed, filePath, now = nowIso()) {
    if (parsed.kind === 'orders') return this.importOrders(parsed, filePath, now);
    return this.importReturns(parsed, filePath, now);
  }

  importReturns(parsed, filePath, now) {
    const stats = { kind: 'returns', rows: parsed.rows.length, rawRows: 0, inserted: 0, updated: 0, skipped: 0, outOfScope: 0, platformMissing: 0 };
    const firstYear = Number(this.getSetting('initialImportYear', new Date().getFullYear()));
    this.transaction(() => {
      const fileId = this.registerFile(parsed, filePath, now);
      this.ensureDetailColumns('销退单明细', parsed.headers);
      const localRows = new Map();
      const goodsByReturn = new Map();
      for (const item of parsed.rows) {
        const row = localizeCanonical(item.canonical, 'refund_returns');
        const createdYear = Number(String(row.创建时间 || '').slice(0, 4));
        if (createdYear && createdYear < firstYear) {
          stats.outOfScope += 1;
          stats.skipped += 1;
          continue;
        }
        if (!row.菜鸟单号 && !row.仓储单号 && !row.ERP单号) {
          stats.skipped += 1;
          continue;
        }
        const existing = this.get(`SELECT * FROM 销退单
          WHERE (菜鸟单号 <> '' AND 菜鸟单号 = ?) OR (仓储单号 <> '' AND 仓储单号 = ?) OR (ERP单号 <> '' AND ERP单号 = ?)
          ORDER BY CASE WHEN 菜鸟单号 = ? THEN 0 WHEN ERP单号 = ? THEN 1 ELSE 2 END LIMIT 1`, [
          row.菜鸟单号 || '', row.仓储单号 || '', row.ERP单号 || '', row.菜鸟单号 || '', row.ERP单号 || ''
        ]);
        let returnId;
        let firstRowForReturn = false;
        if (existing) {
          returnId = existing.编号;
          firstRowForReturn = !localRows.has(returnId);
          const assignments = [];
          const values = [];
          for (const column of CANONICAL_COLUMNS) {
            const incoming = row[column] || '';
            if (!incoming) continue;
            assignments.push(`${column} = ?`);
            values.push(incoming);
          }
          if (row.平台单号) {
            assignments.push('平台单号来源 = ?', '平台单号风险 = ?');
            values.push('return_export', '');
          }
          assignments.push('来源文件编号 = ?', '最近发现时间 = ?', '最近导出时间 = ?', '是否结束 = ?');
          values.push(fileId, now, now, isTerminalStatus(row.销退状态 || existing.销退状态) ? 1 : 0, returnId);
          this.run(`UPDATE 销退单 SET ${assignments.join(', ')} WHERE 编号 = ?`, values);
          if (firstRowForReturn) stats.updated += 1;
        } else {
          const columns = [...CANONICAL_COLUMNS, '来源文件编号', '首次发现时间', '最近发现时间', '最近导出时间', '是否结束', '平台单号来源', '平台单号风险'];
          const values = CANONICAL_COLUMNS.map((column) => row[column] || '');
          values.push(fileId, now, now, now, isTerminalStatus(row.销退状态) ? 1 : 0, row.平台单号 ? 'return_export' : '', row.平台单号 ? '' : '缺少平台单号，尚未匹配订单管理');
          this.run(`INSERT INTO 销退单(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`, values);
          returnId = this.get('SELECT last_insert_rowid() AS 编号').编号;
          firstRowForReturn = true;
          stats.inserted += 1;
        }
        if (row.原发运单号 || row.原发快递) {
          this.run("UPDATE 销退单 SET 导出原发运单号 = COALESCE(NULLIF(?, ''), 导出原发运单号), 导出原发快递 = COALESCE(NULLIF(?, ''), 导出原发快递) WHERE 编号 = ?",
            [row.原发运单号 || '', row.原发快递 || '', returnId]);
        }
        const rowNo = (localRows.get(returnId) || 0) + 1;
        if (firstRowForReturn) this.run('DELETE FROM 销退单明细 WHERE 销退单编号 = ?', [returnId]);
        this.insertDetailRow('销退单明细', '销退单编号', returnId, rowNo, fileId, item.cells, parsed.headers);
        localRows.set(returnId, rowNo);
        stats.rawRows += 1;
        const goods = [item.cells['货品编码'], item.cells['货品名称']].filter(Boolean).join(' · ');
        if (goods) {
          if (!goodsByReturn.has(returnId)) goodsByReturn.set(returnId, new Set());
          goodsByReturn.get(returnId).add(goods);
        }
      }
      for (const [returnId, goods] of goodsByReturn) {
        this.run('UPDATE 销退单 SET 货品信息 = ? WHERE 编号 = ?', [[...goods].join('；'), returnId]);
      }
    });
    this.reconcilePlatformOrders(now, false);
    this.backfillSharedReturnLogistics();
    this.refreshAssessments(now || new Date());
    stats.platformMissing = this.get("SELECT COUNT(*) AS 数量 FROM 销退单 WHERE 平台单号 = ''")?.数量 || 0;
    this.persist();
    return stats;
  }

  importOrders(parsed, filePath, now) {
    const stats = { kind: 'orders', rows: parsed.rows.length, rawRows: 0, inserted: 0, updated: 0, matchedReturns: 0, ambiguous: 0, missing: 0 };
    this.transaction(() => {
      const fileId = this.registerFile(parsed, filePath, now);
      this.ensureDetailColumns('平台订单明细', parsed.headers);
      const localRows = new Map();
      for (const item of parsed.rows) {
        const row = localizeCanonical(item.canonical, 'platform_orders');
        const rowKey = orderKey(row);
        if (!rowKey) continue;
        const existing = this.get('SELECT 编号 FROM 平台订单 WHERE 记录键 = ?', [rowKey]);
        let orderId;
        let firstRowForOrder = false;
        const data = {
          平台单号: row.平台单号 || '', 订单号: row.订单号 || '', 仓储单号: row.仓储单号 || '',
          ERP单号: row.ERP单号 || '', 交易单号: row.交易单号 || '', 原发运单号: row.原发运单号 || '',
          快递公司: row.快递公司 || '', 线上店铺: row.线上店铺 || '', 下单时间: row.下单时间 || '',
          原始组合单号: row.原始组合单号 || '', 原始物流信息: row.原始物流信息 || ''
        };
        if (existing) {
          orderId = existing.编号;
          firstRowForOrder = !localRows.has(orderId);
          const keys = Object.keys(data);
          this.run(`UPDATE 平台订单 SET ${keys.map((key) => `${key} = ?`).join(', ')}, 来源文件编号 = ?, 最近发现时间 = ? WHERE 编号 = ?`, [
            ...keys.map((key) => data[key]), fileId, now, existing.编号
          ]);
          if (firstRowForOrder) stats.updated += 1;
        } else {
          this.run(`INSERT INTO 平台订单(记录键, ${Object.keys(data).join(', ')}, 来源文件编号, 首次发现时间, 最近发现时间) VALUES(?, ${Object.keys(data).map(() => '?').join(',')}, ?, ?, ?)`, [
            rowKey, ...Object.keys(data).map((key) => data[key]), fileId, now, now
          ]);
          orderId = this.get('SELECT last_insert_rowid() AS 编号').编号;
          firstRowForOrder = true;
          stats.inserted += 1;
        }
        const rowNo = (localRows.get(orderId) || 0) + 1;
        if (firstRowForOrder) this.run('DELETE FROM 平台订单明细 WHERE 平台订单编号 = ?', [orderId]);
        this.insertDetailRow('平台订单明细', '平台订单编号', orderId, rowNo, fileId, item.cells, parsed.headers);
        localRows.set(orderId, rowNo);
        stats.rawRows += 1;
      }
    });
    Object.assign(stats, this.reconcilePlatformOrders(now, false));
    this.refreshAssessments(now);
    this.persist();
    return stats;
  }

  findShippingOrders(row) {
    if (row.原发货单号) {
      const exact = this.all('SELECT * FROM 平台订单 WHERE 订单号 = ?', [row.原发货单号]);
      if (exact.length) return exact;
    }
    const fields = [
      ['仓储单号', row.原发货单号 ? '' : row.原发货仓],
      ['原发运单号', row.导出原发运单号],
      ['ERP单号', row.原发货ERP单号],
      ['交易单号', row.原交易单号]
    ];
    let candidates = [];
    for (const [field, value] of fields) {
      if (!value) continue;
      const matches = this.all(`SELECT * FROM 平台订单 WHERE ${field} = ?`, [value]);
      if (!matches.length) continue;
      if (!candidates.length) candidates = matches;
      else {
        const matchingIds = new Set(matches.map((order) => order.编号));
        const overlap = candidates.filter((order) => matchingIds.has(order.编号));
        if (overlap.length) candidates = overlap;
      }
      if (candidates.length === 1) return candidates;
    }
    if (candidates.length) {
      const samePlatform = candidates.filter((order) => row.平台单号 && order.平台单号 === row.平台单号);
      return samePlatform.length ? samePlatform : candidates;
    }
    if (!row.平台单号 || row.平台单号来源 === 'order_management') return [];
    const samePlatform = this.all('SELECT * FROM 平台订单 WHERE 平台单号 = ?', [row.平台单号]);
    // 有明确原发单号却对不上时，平台号可能只导出了一张兄弟单。
    return row.原发货单号 ? samePlatform.filter((order) => !order.订单号) : samePlatform;
  }

  reconcilePlatformOrders(now = nowIso(), save = true) {
    const rows = this.all('SELECT * FROM 销退单');
    const stats = { matchedReturns: 0, ambiguous: 0, missing: 0, shipmentsLinked: 0 };
    const hasOrders = (this.get('SELECT COUNT(*) AS 数量 FROM 平台订单')?.数量 || 0) > 0;
    this.transaction(() => {
      for (const row of rows) {
        const matches = this.findShippingOrders(row);
        const order = matches.length === 1 ? matches[0] : null;
        const platforms = new Set(matches.map((item) => item.平台单号));
        const directPlatform = row.平台单号来源 === 'order_management' ? '' : row.平台单号;
        const platform = directPlatform || (platforms.size === 1 ? [...platforms][0] : '');
        const tracking = row.导出原发运单号 || order?.原发运单号 || '';
        const carrier = row.导出原发快递 || order?.快递公司 || '';
        const risk = matches.length > 1 ? '对应多张发货单，原发运单待人工核对'
          : platform ? ''
          : hasOrders ? '缺少平台单号，订单管理导出中未找到唯一匹配' : '缺少平台单号，尚未导入或导出订单管理';
        const source = directPlatform ? row.平台单号来源 : platform ? 'order_management' : matches.length > 1 ? 'ambiguous' : '';
        this.run('UPDATE 销退单 SET 平台单号 = ?, 平台单号来源 = ?, 平台单号风险 = ?, 原发快递 = ?, 原发运单号 = ? WHERE 编号 = ?',
          [platform, source, risk, carrier, tracking, row.编号]);
        if (platform && !directPlatform) stats.matchedReturns += 1;
        if (matches.length > 1) stats.ambiguous += 1;
        else if (!platform) stats.missing += 1;
        if (order && (tracking || carrier)) stats.shipmentsLinked += 1;
      }
    });
    if (save) this.persist();
    return stats;
  }

  importJstReturnLogistics(parsed, filePath, now = nowIso()) {
    const stats = { kind: 'jst-returns', rows: parsed.rows.length, matchedReturns: 0, unmatched: 0 };
    const returns = new Map();
    for (const row of this.all("SELECT 编号, 退货运单号 FROM 销退单 WHERE 退货运单号 <> ''")) {
      const number = normalizeWaybill(row.退货运单号);
      if (!number) continue;
      if (!returns.has(number)) returns.set(number, []);
      returns.get(number).push(row.编号);
    }
    const matched = new Set();
    this.transaction(() => {
      const fileId = this.registerFile(parsed, filePath, now);
      for (const sourceRow of parsed.rows) {
        const originalRaw = sourceRow.原始记录 || sourceRow.raw || sourceRow;
        const row = localizeCanonical(sourceRow, 'return_logistics_current');
        const returnIds = returns.get(normalizeWaybill(row.退货运单号));
        if (!returnIds) { stats.unmatched += 1; continue; }
        for (const returnId of returnIds) {
          matched.add(returnId);
          this.run(`INSERT INTO 退回物流(销退单编号, 数据来源, 售后单号, 退货运单号, 退回快递, 退货物流状态, 货物状态, 售后状态, 退货签收时间, 进仓时间, 收货仓, 登记时间, 原始数据, 查询时间)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(销退单编号) DO UPDATE SET 数据来源=excluded.数据来源, 售后单号=excluded.售后单号, 退货运单号=excluded.退货运单号,
            退回快递=excluded.退回快递, 退货物流状态=excluded.退货物流状态, 货物状态=excluded.货物状态, 售后状态=excluded.售后状态,
            退货签收时间=excluded.退货签收时间, 进仓时间=excluded.进仓时间, 收货仓=excluded.收货仓, 登记时间=excluded.登记时间,
            原始数据=excluded.原始数据, 查询时间=excluded.查询时间`, [
            returnId, 'jushuitan', row.售后单号, row.退货运单号, row.退回快递, row.退货物流状态, row.货物状态, row.售后状态,
            row.退货签收时间, row.进仓时间, row.收货仓, row.登记时间, json(originalRaw), now
          ]);
        }
      }
      // 即使本次没有匹配到销退单，也保留来源文件登记记录。
      void fileId;
    });
    stats.matchedReturns = matched.size;
    this.persist();
    return stats;
  }

  // 防串单的最终校验：以订单管理匹配到本销退单的原发运单为准，返回轨迹里必须至少有一个包裹使用该运单。
  // 没有原发运单字段时，再检查返回运单是否明确只属于订单表里的其他订单；无法判断的保留为 unverified，不冒充已核对。
  originalTrackingVerification(returnRow, payload) {
    const expected = new Set();
    const addExpected = (value) => { const number = normalizeWaybill(value); if (number) expected.add(number); };
    const originalOrderNo = String(returnRow.原发货单号 || '').trim();
    const platformOrderNo = String(returnRow.平台单号 || '').trim();
    const matchedOrders = this.findShippingOrders(returnRow);
    addExpected(returnRow.导出原发运单号);
    if (!expected.size && matchedOrders.length === 1) addExpected(matchedOrders[0].原发运单号);
    const packages = Array.isArray(payload.packages) ? payload.packages : [];
    const actual = [...new Set([payload.trackingNo, ...packages.map((pkg) => pkg.trackingNo)].map(normalizeWaybill).filter(Boolean))];
    if (expected.size) {
      const matched = actual.some((number) => expected.has(number));
      return { status: matched ? 'matched' : 'mismatch', reason: matched ? 'expected_tracking_matched' : actual.length ? 'returned_tracking_differs' : 'returned_tracking_missing', expectedTrackingNos: [...expected], actualTrackingNos: actual };
    }
    if (matchedOrders.length > 1) return { status: 'mismatch', reason: 'ambiguous_original_order', expectedTrackingNos: [], actualTrackingNos: actual };
    if (!actual.length) return { status: 'unverified', reason: 'no_tracking_numbers', expectedTrackingNos: [], actualTrackingNos: [] };
    const owners = this.all("SELECT 订单号, 平台单号, 原发运单号 FROM 平台订单 WHERE 原发运单号 <> ''");
    const ownOrderNo = originalOrderNo;
    const ownPlatform = normalizeWaybill(platformOrderNo);
    const belongsOnlyToOtherOrder = actual.every((number) => {
      const same = owners.filter((order) => normalizeWaybill(order.原发运单号) === number);
      return same.length > 0 && same.every((order) => ownOrderNo && order.订单号 ? order.订单号 !== ownOrderNo : !ownPlatform || normalizeWaybill(order.平台单号) !== ownPlatform);
    });
    if (belongsOnlyToOtherOrder) return { status: 'mismatch', reason: 'belongs_to_other_order', expectedTrackingNos: [], actualTrackingNos: actual };
    return { status: 'unverified', reason: 'no_expected_tracking', expectedTrackingNos: [], actualTrackingNos: actual };
  }

  saveLogistics(returnId, payload, now = nowIso()) {
    const incomingStatus = payload.lookupStatus || 'success';
    const existing = this.get('SELECT 查询状态 AS lookup_status, 运单类型 AS shipment_kind, 运单号 AS tracking_no, 包裹明细 AS packages_json FROM 原发物流 WHERE 销退单编号 = ?', [returnId]);
    const returnRow = this.get('SELECT * FROM 销退单 WHERE 编号 = ?', [returnId]);
    let existingTrusted = existing?.lookup_status === 'success';
    if (existingTrusted && existing.shipment_kind === 'original_shipment' && returnRow) {
      existingTrusted = this.originalTrackingVerification(returnRow, { trackingNo: existing.tracking_no, packages: parseJson(existing.packages_json, []) }).status !== 'mismatch';
    }
    let verification = null;
    if (incomingStatus === 'success' && (payload.kind || 'original_shipment') === 'original_shipment') {
      if (returnRow) {
        verification = this.originalTrackingVerification(returnRow, payload);
        if (verification.status === 'mismatch') {
          return {
            saved: false, preservedPrevious: existingTrusted, rejected: true, code: 'TRACKING_MISMATCH',
            lookupStatus: existing?.lookup_status || '',
            error: verification.expectedTrackingNos.length
              ? '返回的轨迹运单号与当前销退单的原发运单不一致，已阻止写入'
              : '返回的轨迹属于其他订单，已阻止写入',
            verification
          };
        }
      }
    }
    // 临时网络或页面错误不能冲掉已经核实正确的轨迹；历史串单的假成功不属于可信结果，读取失败时应覆盖为真实的失败状态。
    if (existingTrusted && incomingStatus !== 'success') {
      return { saved: false, preservedPrevious: true, lookupStatus: existing.lookup_status, error: payload.error || '' };
    }
    const traces = Array.isArray(payload.traces) ? payload.traces : Array.isArray(payload.allEvents) ? payload.allEvents : [];
    this.run(`INSERT INTO 原发物流(销退单编号, 运单类型, 查询状态, 快递公司, 运单号, 最新轨迹, 轨迹明细, 包裹明细, 签收状态, 签收时间, 收货网点, 原始数据, 错误信息, 来源地址, 查询时间)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(销退单编号) DO UPDATE SET 运单类型=excluded.运单类型, 查询状态=excluded.查询状态, 快递公司=excluded.快递公司, 运单号=excluded.运单号,
      最新轨迹=excluded.最新轨迹, 轨迹明细=excluded.轨迹明细, 包裹明细=excluded.包裹明细, 签收状态=excluded.签收状态, 签收时间=excluded.签收时间,
      收货网点=excluded.收货网点, 原始数据=excluded.原始数据, 错误信息=excluded.错误信息, 来源地址=excluded.来源地址, 查询时间=excluded.查询时间`, [
      returnId, payload.kind || 'original_shipment', incomingStatus, payload.carrier || '', payload.trackingNo || '', payload.latestTrace || '', json(traces), json(Array.isArray(payload.packages) ? payload.packages : []),
      payload.signedStatus || '', payload.signedAt || '', payload.receivingOutlet || '', json(payload.raw || {}), payload.error || '', payload.sourceUrl || '', now
    ]);
    this.refreshAssessments(now);
    this.persist();
    return { saved: true, preservedPrevious: false, rejected: false, lookupStatus: incomingStatus, error: payload.error || '', verification };
  }

  refreshAssessments(now = new Date()) {
    const timestamp = now instanceof Date ? now.toISOString() : String(now);
    const date = now instanceof Date ? now : new Date(now);
    const threshold = Number(this.getSetting('thresholdDays', 15)) || 15;
    const rows = this.all(`SELECT r.*, l.运单类型 AS shipment_kind, l.查询状态 AS lookup_status, l.快递公司 AS logistics_carrier, l.运单号 AS logistics_tracking_no,
      l.最新轨迹 AS latest_trace, l.轨迹明细 AS traces_json, l.包裹明细 AS packages_json, l.签收状态 AS signed_status, l.签收时间 AS signed_at, l.收货网点 AS receiving_outlet
      FROM 销退单 r LEFT JOIN 原发物流 l ON l.销退单编号 = r.编号`);
    this.transaction(() => {
      for (const row of rows) {
        const logistics = row.lookup_status ? {
          kind: row.shipment_kind, lookupStatus: row.lookup_status, carrier: row.logistics_carrier, trackingNo: row.logistics_tracking_no,
          latestTrace: row.latest_trace, traces: parseJson(row.traces_json, []), signedStatus: row.signed_status,
          signedAt: row.signed_at, receivingOutlet: row.receiving_outlet
        } : null;
        let assessmentLogistics = logistics;
        if (logistics?.kind === 'original_shipment' && logistics.lookupStatus === 'success') {
          const verification = this.originalTrackingVerification(row, { trackingNo: logistics.trackingNo, packages: parseJson(row.packages_json, []) });
          if (verification.status === 'mismatch') assessmentLogistics = null;
        }
        const assessment = assessReturn(row, assessmentLogistics, date, threshold);
        this.run(`INSERT INTO 退货仓判断(销退单编号, 预计退货仓, 判断依据, 判断可信度, 默认退货仓, 默认依据, 实际退货仓, 是否异常, 异常原因, 判断时间)
          VALUES(?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(销退单编号) DO UPDATE SET 预计退货仓=excluded.预计退货仓, 判断依据=excluded.判断依据,
          判断可信度=excluded.判断可信度, 默认退货仓=excluded.默认退货仓, 默认依据=excluded.默认依据,
          实际退货仓=excluded.实际退货仓, 是否异常=excluded.是否异常, 异常原因=excluded.异常原因, 判断时间=excluded.判断时间`, [
          row.编号, assessment.predictedWarehouse, assessment.destinationBasis, assessment.destinationConfidence, assessment.defaultWarehouse,
          assessment.defaultBasis, assessment.observedWarehouse, assessment.anomaly ? 1 : 0, assessment.anomalyReason, timestamp
        ]);
      }
    });
  }

  hydrateReturn(row, now = new Date()) {
    if (!row) return null;
    let logistics = row.lookup_status ? {
      kind: row.shipment_kind || 'return_shipment', status: row.lookup_status, carrier: row.logistics_carrier, trackingNo: row.logistics_tracking_no,
      latestTrace: row.latest_trace, traces: parseJson(row.traces_json, []), packages: parseJson(row.packages_json, []), signedStatus: row.signed_status,
      signedAt: row.signed_at, receivingOutlet: row.receiving_outlet, error: row.logistics_error,
      sourceUrl: row.source_url, queriedAt: row.queried_at
    } : null;
    if (logistics?.kind === 'original_shipment' && logistics.status === 'success') {
      logistics.verification = this.originalTrackingVerification(row, { trackingNo: logistics.trackingNo, packages: logistics.packages });
    }
    // 已确认串到别的运单的旧轨迹只保留用于核对，不参与预计仓和异常判断，避免错误轨迹修正出错误仓库。
    const assessment = assessReturn(row, logistics?.verification?.status === 'mismatch' ? null : logistics, now, Number(this.getSetting('thresholdDays', 15)) || 15);
    // 聚水潭结构化列保存主要状态；完整状态维度（最后更新时间、线上状态、拦截状态等）从同一行原始 JSON 中取出，旧数据无需重新导入。
    const shippingOrders = this.findShippingOrders(row);
    const matchedShippingOrderNo = shippingOrders.length === 1 ? shippingOrders[0].订单号 : '';
    const rawReturn = parseJson(row.j_raw_json, {}) || {};
    const rawValue = (...names) => {
      if (!rawReturn || typeof rawReturn !== 'object' || Array.isArray(rawReturn)) return '';
      for (const name of names) {
        const value = String(rawReturn[name] ?? '').trim();
        if (value) return value;
      }
      return '';
    };
    const returnLogistics = row.j_return_source && normalizeWaybill(row.j_tracking_no) &&
      normalizeWaybill(row.j_tracking_no) === normalizeWaybill(row.退货运单号) ? {
      source: row.j_return_source, aftersaleNo: row.j_aftersale_no, trackingNo: row.j_tracking_no, carrier: row.j_carrier,
      logisticsStatus: row.j_logistics_status, goodsStatus: row.j_goods_status, aftersaleStatus: row.j_aftersale_status,
      signedAt: row.j_signed_at, receiptTime: row.j_receipt_time, receivingWarehouse: row.j_receiving_warehouse,
      registeredAt: row.j_registered_at, queriedAt: row.j_queried_at,
      appliedAt: rawValue('申请日期'), lastConfirmedAt: rawValue('最后确认日期'), lastModifiedAt: rawValue('最后修改日期'),
      onlineStatus: rawValue('线上状态'), interceptStatus: rawValue('快递拦截状态'), interceptAt: rawValue('快递拦截时间'),
      interceptReason: rawValue('拦截失败原因')
    } : null;
    // 发货原单与退货单是两套业务记录。只有两边都有有效运单号、规范化后完全一致且承运商不冲突时才生成合并视图。
    const shippingTrackingNo = row.原发运单号 || (logistics?.kind === 'original_shipment' && logistics?.status === 'success' ? logistics.trackingNo : '');
    const mergeBase = analyzeWaybillMerge({
      shippingTrackingNo,
      returnTrackingNo: row.退货运单号 || returnLogistics?.trackingNo || '',
      shippingCarrier: row.原发快递 || (logistics?.kind === 'original_shipment' ? logistics?.carrier : '') || '',
      returnCarrier: row.退回快递 || returnLogistics?.carrier || ''
    });
    const mergedTimeline = mergeBase.state === 'merged' ? buildMergedTimeline({ merge: mergeBase, logistics, returnLogistics }) : null;
    const waybillMerge = mergedTimeline ? {
      ...mergeBase,
      latestTrace: mergedTimeline.latestTrace,
      latestTitle: mergedTimeline.latestTitle,
      latestTime: mergedTimeline.latestTime,
      latestSource: mergedTimeline.latestSource,
      hasShippingData: mergedTimeline.hasShippingData,
      hasReturnData: mergedTimeline.hasReturnData,
      shippingMismatch: mergedTimeline.shippingMismatch,
      mismatchTrackingNo: mergedTimeline.mismatchTrackingNo,
      statusConflict: mergedTimeline.statusConflict,
      conflictMessage: mergedTimeline.conflictMessage
    } : mergeBase;
    return {
      编号: row.编号, 菜鸟单号: row.菜鸟单号, 仓储单号: row.仓储单号, ERP单号: row.ERP单号,
      创建时间: row.创建时间 || row.创建时间原文, 销退状态: row.销退状态, 运输状态: row.运输状态,
      退回快递: row.退回快递, 退货运单号: row.退货运单号, 退货仓: row.退货仓,
      线上店铺: row.线上店铺, 买家信息: row.买家信息, 销退类型: row.销退类型, 数量: row.数量,
      货品信息: row.货品信息, 原发货单号: row.原发货单号, 原发货仓: row.原发货仓,
      原发货ERP单号: row.原发货ERP单号, 原交易单号: row.原交易单号, 平台单号: row.平台单号,
      平台单号来源: row.平台单号来源, 平台单号风险: row.平台单号风险, 原发快递: row.原发快递,
      原发运单号: row.原发运单号, 首次发现时间: row.首次发现时间, 最近发现时间: row.最近发现时间,
      是否结束: Boolean(row.是否结束), matchedShippingOrderNo, tag: assessment, logistics, returnLogistics, waybillMerge
    };
  }

  listReturns(now = new Date()) {
    this.refreshAssessments(now);
    const rows = this.all(`SELECT r.*, l.运单类型 AS shipment_kind, l.查询状态 AS lookup_status, l.快递公司 AS logistics_carrier, l.运单号 AS logistics_tracking_no,
      l.最新轨迹 AS latest_trace, l.轨迹明细 AS traces_json, l.包裹明细 AS packages_json, l.签收状态 AS signed_status, l.签收时间 AS signed_at, l.收货网点 AS receiving_outlet, l.错误信息 AS logistics_error,
      l.来源地址 AS source_url, l.查询时间 AS queried_at, j.数据来源 AS j_return_source, j.售后单号 AS j_aftersale_no, j.退货运单号 AS j_tracking_no,
      j.退回快递 AS j_carrier, j.退货物流状态 AS j_logistics_status, j.货物状态 AS j_goods_status, j.售后状态 AS j_aftersale_status,
      j.退货签收时间 AS j_signed_at, j.进仓时间 AS j_receipt_time, j.收货仓 AS j_receiving_warehouse,
      j.登记时间 AS j_registered_at, j.查询时间 AS j_queried_at, j.原始数据 AS j_raw_json, a.预计退货仓 AS predicted_warehouse, a.判断依据 AS destination_basis, a.判断可信度 AS destination_confidence, a.默认退货仓 AS default_warehouse,
      a.默认依据 AS default_basis, a.实际退货仓 AS observed_warehouse, a.是否异常 AS anomaly, a.异常原因 AS anomaly_reason
      FROM 销退单 r LEFT JOIN 原发物流 l ON l.销退单编号 = r.编号 LEFT JOIN 退回物流 j ON j.销退单编号 = r.编号
      LEFT JOIN 退货仓判断 a ON a.销退单编号 = r.编号 ORDER BY r.创建时间 DESC, r.编号 DESC`);
    return rows.map((row) => ({
      ...this.hydrateReturn(row, now),
      destination: {
        predicted: row.predicted_warehouse, basis: row.destination_basis, confidence: row.destination_confidence,
        defaultWarehouse: row.default_warehouse, defaultBasis: row.default_basis, observed: row.observed_warehouse,
        anomaly: Boolean(row.anomaly), anomalyReason: row.anomaly_reason
      }
    }));
  }

  getReturn(id, now = new Date()) {
    const row = this.get(`SELECT r.*, l.运单类型 AS shipment_kind, l.查询状态 AS lookup_status, l.快递公司 AS logistics_carrier, l.运单号 AS logistics_tracking_no,
      l.最新轨迹 AS latest_trace, l.轨迹明细 AS traces_json, l.包裹明细 AS packages_json, l.签收状态 AS signed_status, l.签收时间 AS signed_at, l.收货网点 AS receiving_outlet, l.错误信息 AS logistics_error,
      l.来源地址 AS source_url, l.查询时间 AS queried_at, j.数据来源 AS j_return_source, j.售后单号 AS j_aftersale_no, j.退货运单号 AS j_tracking_no,
      j.退回快递 AS j_carrier, j.退货物流状态 AS j_logistics_status, j.货物状态 AS j_goods_status, j.售后状态 AS j_aftersale_status,
      j.退货签收时间 AS j_signed_at, j.进仓时间 AS j_receipt_time, j.收货仓 AS j_receiving_warehouse,
      j.登记时间 AS j_registered_at, j.查询时间 AS j_queried_at, j.原始数据 AS j_raw_json, a.预计退货仓 AS predicted_warehouse, a.判断依据 AS destination_basis, a.判断可信度 AS destination_confidence, a.默认退货仓 AS default_warehouse,
      a.默认依据 AS default_basis, a.实际退货仓 AS observed_warehouse, a.是否异常 AS anomaly, a.异常原因 AS anomaly_reason
      FROM 销退单 r LEFT JOIN 原发物流 l ON l.销退单编号 = r.编号 LEFT JOIN 退回物流 j ON j.销退单编号 = r.编号
      LEFT JOIN 退货仓判断 a ON a.销退单编号 = r.编号 WHERE r.编号 = ?`, [id]);
    if (!row) return null;
    return {
      ...this.hydrateReturn(row, now),
      destination: {
        predicted: row.predicted_warehouse, basis: row.destination_basis, confidence: row.destination_confidence,
        defaultWarehouse: row.default_warehouse, defaultBasis: row.default_basis, observed: row.observed_warehouse,
        anomaly: Boolean(row.anomaly), anomalyReason: row.anomaly_reason
      }
    };
  }

  dashboard(now = new Date()) {
    this.refreshAssessments(now);
    const rows = this.listReturns(now);
    return {
      total: rows.length,
      compensation: rows.filter((row) => row.tag.compensationRequired).length,
      anomalies: rows.filter((row) => row.destination?.anomaly).length,
      platformMissing: rows.filter((row) => !row.平台单号).length,
      pendingLogistics: rows.filter((row) => !hasUsableOriginalLogistics(row)).length,
      returns: rows
    };
  }

  startRun(kind, triggerType) {
    const startedAt = nowIso();
    this.run("INSERT INTO 同步记录(类型, 触发方式, 任务状态, 开始时间, 消息) VALUES(?,?,?,?,?)", [kind, triggerType, 'running', startedAt, '']);
    const id = this.get('SELECT last_insert_rowid() AS id').id;
    this.persist();
    return id;
  }

  finishRun(id, status, message = '', stats = null) {
    this.run('UPDATE 同步记录 SET 任务状态 = ?, 结束时间 = ?, 消息 = ?, 统计结果 = ? WHERE 编号 = ?', [status, nowIso(), message, stats ? json(stats) : null, id]);
    this.persist();
  }

  listRuns(limit = 20) {
    return this.all('SELECT 编号 AS id, 类型 AS kind, 触发方式 AS trigger_type, 任务状态 AS status, 开始时间 AS started_at, 结束时间 AS finished_at, 消息 AS message, 统计结果 AS stats_json FROM 同步记录 ORDER BY 编号 DESC LIMIT ?', [limit]).map((row) => ({ ...row, stats: parseJson(row.stats_json, null) }));
  }
}

export { parseJson };
