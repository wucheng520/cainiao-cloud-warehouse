import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';
import { Store } from '../src/main/database.mjs';

const require = createRequire(import.meta.url);
const LEGACY_SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE sync_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, trigger_type TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, message TEXT, stats_json TEXT);
CREATE TABLE source_files (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, filename TEXT NOT NULL, sha256 TEXT NOT NULL, imported_at TEXT NOT NULL, row_count INTEGER NOT NULL, sheet_name TEXT, columns_json TEXT NOT NULL);
CREATE TABLE refund_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT, cainiao_no TEXT NOT NULL DEFAULT '', warehouse_no TEXT NOT NULL DEFAULT '', erp_no TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '', created_date_raw TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', transport_status TEXT NOT NULL DEFAULT '',
  return_courier TEXT NOT NULL DEFAULT '', return_tracking_no TEXT NOT NULL DEFAULT '', return_warehouse TEXT NOT NULL DEFAULT '', online_store TEXT NOT NULL DEFAULT '',
  buyer_info TEXT NOT NULL DEFAULT '', return_type TEXT NOT NULL DEFAULT '', quantity TEXT NOT NULL DEFAULT '', goods_info TEXT NOT NULL DEFAULT '',
  original_order_no TEXT NOT NULL DEFAULT '', original_shipping_warehouse TEXT NOT NULL DEFAULT '', original_erp_no TEXT NOT NULL DEFAULT '',
  original_trade_no TEXT NOT NULL DEFAULT '', platform_order_no TEXT NOT NULL DEFAULT '', platform_order_source TEXT NOT NULL DEFAULT '',
  platform_order_risk TEXT NOT NULL DEFAULT '', original_carrier TEXT NOT NULL DEFAULT '', original_tracking_no TEXT NOT NULL DEFAULT '',
  raw_json TEXT NOT NULL, source_file_id INTEGER, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, last_export_at TEXT NOT NULL,
  is_terminal INTEGER NOT NULL DEFAULT 0, FOREIGN KEY(source_file_id) REFERENCES source_files(id)
);
CREATE UNIQUE INDEX ux_return_cainiao ON refund_returns(cainiao_no) WHERE cainiao_no <> '';
CREATE UNIQUE INDEX ux_return_warehouse ON refund_returns(warehouse_no) WHERE warehouse_no <> '';
CREATE UNIQUE INDEX ux_return_erp ON refund_returns(erp_no) WHERE erp_no <> '';
CREATE INDEX ix_return_created ON refund_returns(created_at);
CREATE INDEX ix_return_platform ON refund_returns(platform_order_no);
CREATE TABLE return_fields (return_id INTEGER NOT NULL, row_no INTEGER NOT NULL DEFAULT 1, field_name TEXT NOT NULL, field_order INTEGER NOT NULL, value_text TEXT NOT NULL DEFAULT '', PRIMARY KEY(return_id,row_no,field_name), FOREIGN KEY(return_id) REFERENCES refund_returns(id) ON DELETE CASCADE);
CREATE TABLE platform_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, row_key TEXT NOT NULL UNIQUE, platform_order_no TEXT NOT NULL DEFAULT '', order_no TEXT NOT NULL DEFAULT '',
  warehouse_no TEXT NOT NULL DEFAULT '', erp_no TEXT NOT NULL DEFAULT '', trade_no TEXT NOT NULL DEFAULT '', original_tracking_no TEXT NOT NULL DEFAULT '',
  carrier TEXT NOT NULL DEFAULT '', online_store TEXT NOT NULL DEFAULT '', order_time TEXT NOT NULL DEFAULT '', raw_composite TEXT NOT NULL DEFAULT '',
  raw_logistics TEXT NOT NULL DEFAULT '', raw_json TEXT NOT NULL, source_file_id INTEGER, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  FOREIGN KEY(source_file_id) REFERENCES source_files(id)
);
CREATE INDEX ix_order_platform ON platform_orders(platform_order_no);
CREATE INDEX ix_order_no ON platform_orders(order_no);
CREATE INDEX ix_order_trade ON platform_orders(trade_no);
CREATE TABLE order_fields (order_id INTEGER NOT NULL, row_no INTEGER NOT NULL DEFAULT 1, field_name TEXT NOT NULL, field_order INTEGER NOT NULL, value_text TEXT NOT NULL DEFAULT '', PRIMARY KEY(order_id,row_no,field_name), FOREIGN KEY(order_id) REFERENCES platform_orders(id) ON DELETE CASCADE);
CREATE TABLE logistics_current (
  return_id INTEGER PRIMARY KEY, shipment_kind TEXT NOT NULL DEFAULT 'return_shipment', lookup_status TEXT NOT NULL DEFAULT 'pending', carrier TEXT NOT NULL DEFAULT '',
  tracking_no TEXT NOT NULL DEFAULT '', latest_trace TEXT NOT NULL DEFAULT '', traces_json TEXT NOT NULL DEFAULT '[]', packages_json TEXT NOT NULL DEFAULT '[]',
  signed_status TEXT NOT NULL DEFAULT '', signed_at TEXT NOT NULL DEFAULT '', receiving_outlet TEXT NOT NULL DEFAULT '', raw_json TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '', source_url TEXT NOT NULL DEFAULT '', queried_at TEXT NOT NULL, FOREIGN KEY(return_id) REFERENCES refund_returns(id) ON DELETE CASCADE
);
CREATE TABLE return_logistics_current (
  return_id INTEGER PRIMARY KEY, source TEXT NOT NULL DEFAULT '', aftersale_no TEXT NOT NULL DEFAULT '', tracking_no TEXT NOT NULL DEFAULT '', carrier TEXT NOT NULL DEFAULT '',
  logistics_status TEXT NOT NULL DEFAULT '', goods_status TEXT NOT NULL DEFAULT '', aftersale_status TEXT NOT NULL DEFAULT '', signed_at TEXT NOT NULL DEFAULT '',
  receipt_time TEXT NOT NULL DEFAULT '', receiving_warehouse TEXT NOT NULL DEFAULT '', registered_at TEXT NOT NULL DEFAULT '', raw_json TEXT NOT NULL DEFAULT '{}',
  queried_at TEXT NOT NULL, FOREIGN KEY(return_id) REFERENCES refund_returns(id) ON DELETE CASCADE
);
CREATE TABLE return_assessments (
  return_id INTEGER PRIMARY KEY, predicted_warehouse TEXT NOT NULL, destination_basis TEXT NOT NULL, destination_confidence TEXT NOT NULL,
  default_warehouse TEXT NOT NULL, default_basis TEXT NOT NULL, observed_warehouse TEXT, anomaly INTEGER NOT NULL DEFAULT 0,
  anomaly_reason TEXT NOT NULL DEFAULT '', evaluated_at TEXT NOT NULL, FOREIGN KEY(return_id) REFERENCES refund_returns(id) ON DELETE CASCADE
);
`;

test('旧英文数据库升级为中文结构，清理纵向字段表并提供宽表明细，重复启动不再迁移', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refund-chinese-migration-'));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'refund-returns.sqlite');
  const wasm = require.resolve('sql.js/dist/sql-wasm.wasm');
  const SQL = await initSqlJs({ locateFile: () => wasm });
  const legacy = new SQL.Database();
  legacy.run(LEGACY_SCHEMA);
  const oldRaw = JSON.stringify({ canonical: { cainiao_no: 'FB-OLD-1', status: '待入库', return_tracking_no: 'JT0001' }, fields: { '状态': '待入库' } });
  legacy.run("INSERT INTO settings VALUES('scheduleEnabled','true','2026-12-24T00:00:00.000Z')");
  legacy.run("INSERT INTO source_files(id,kind,filename,sha256,imported_at,row_count,sheet_name,columns_json) VALUES(1,'returns','旧导出.xlsx','abc','2026-12-24T00:00:00.000Z',1,'数据','[]')");
  legacy.run("INSERT INTO sync_runs(kind,trigger_type,status,started_at,message,stats_json) VALUES('full-sync','manual','success','2026-12-24T00:00:00.000Z','完成','{}')");
  legacy.run(`INSERT INTO refund_returns(cainiao_no,warehouse_no,erp_no,created_at,created_date_raw,status,transport_status,return_courier,return_tracking_no,return_warehouse,online_store,buyer_info,return_type,quantity,goods_info,original_order_no,original_shipping_warehouse,original_erp_no,original_trade_no,platform_order_no,platform_order_source,platform_order_risk,original_carrier,original_tracking_no,raw_json,source_file_id,first_seen_at,last_seen_at,last_export_at,is_terminal)
    VALUES('FB-OLD-1','LBX-OLD-1','TH-OLD-1','2026-12-01 08:00:00','2026-12-01 08:00:00','待入库','--','申通快递','JT0001','金华仓','测试店铺','买家信息','客退','1','旧货品','FB-ORIGINAL-1','LBX-ORIGINAL-1','ERP-ORIGINAL-1','TRADE-1','PLATFORM-1','return_export','','京东快递','JD0001',?,1,'2026-12-24T00:00:00.000Z','2026-12-24T00:00:00.000Z','2026-12-24T00:00:00.000Z',0)`, [oldRaw]);
  legacy.run("INSERT INTO return_fields VALUES(1,1,'状态',1,'待入库')");
  legacy.run("INSERT INTO platform_orders(id,row_key,platform_order_no,order_no,carrier,trade_no,original_tracking_no,online_store,raw_json,source_file_id,first_seen_at,last_seen_at) VALUES(1,'PLATFORM-1','PLATFORM-1','FB-ORIGINAL-1','京东快递','TRADE-1','JD0001','测试店铺','{}',1,'2026-12-24T00:00:00.000Z','2026-12-24T00:00:00.000Z')");
  legacy.run("INSERT INTO order_fields VALUES(1,1,'平台单号',1,'PLATFORM-1')");
  legacy.run("INSERT INTO logistics_current(return_id,lookup_status,carrier,tracking_no,latest_trace,queried_at) VALUES(1,'success','申通快递','JT0001','旧轨迹','2026-12-24T00:00:00.000Z')");
  legacy.run("INSERT INTO return_logistics_current(return_id,source,aftersale_no,tracking_no,carrier,logistics_status,queried_at) VALUES(1,'jushuitan','AS-OLD-1','JT0001','申通快递','已签收','2026-12-24T00:00:00.000Z')");
  legacy.run("INSERT INTO return_assessments(return_id,predicted_warehouse,destination_basis,destination_confidence,default_warehouse,default_basis,evaluated_at) VALUES(1,'金华仓','旧判断','high','金华仓','旧依据','2026-12-24T00:00:00.000Z')");
  fs.writeFileSync(file, Buffer.from(legacy.export()));
  legacy.close();

  const store = await Store.open(dataDir);
  const expectedTables = ['原发物流','同步记录','平台订单','平台订单明细','来源文件','设置','退回物流','退货仓判断','销退单','销退单明细'];
  assert.deepEqual(store.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((row) => row.name), expectedTables.sort());
  assert.equal(store.all('PRAGMA integrity_check')[0].integrity_check, 'ok');
  assert.deepEqual(store.all('PRAGMA foreign_key_check'), []);
  const expectedCounts = { 设置: 1, 同步记录: 1, 来源文件: 1, 销退单: 1, 平台订单: 1, 原发物流: 1, 退回物流: 1, 退货仓判断: 1, 平台订单明细: 0, 销退单明细: 0 };
  for (const [table, count] of Object.entries(expectedCounts)) assert.equal(store.get(`SELECT COUNT(*) AS 数量 FROM ${table}`).数量, count);
  const stored = store.get('SELECT * FROM 销退单 WHERE 编号 = 1');
  assert.equal(stored.菜鸟单号, 'FB-OLD-1');
  assert.equal(stored.平台单号, 'PLATFORM-1');
  assert.equal(stored.原发运单号, 'JD0001');
  assert.equal(store.get("SELECT COUNT(*) AS 数量 FROM sqlite_master WHERE type = 'table' AND name = '平台订单原始字段'").数量, 0);
  assert.equal(store.get("SELECT COUNT(*) AS 数量 FROM sqlite_master WHERE type = 'table' AND name = '销退单原始字段'").数量, 0);
  assert.equal(store.all('PRAGMA table_info(平台订单)').some((column) => column.name === '原始数据'), false);
  assert.equal(store.all('PRAGMA table_info(销退单)').some((column) => column.name === '原始数据'), false);
  assert.equal(store.all('PRAGMA table_info(平台订单明细)').length, 24);
  assert.equal(store.all('PRAGMA table_info(销退单明细)').length, 38);
  assert.equal(store.get('SELECT COUNT(*) AS 数量 FROM 平台订单').数量, 1);
  const indexes = store.all("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").map((row) => row.name);
  assert.ok(indexes.includes('唯一索引_销退单_菜鸟单号'));
  assert.equal(indexes.some((name) => /^(ux_|ix_)/.test(name)), false);
  const row = store.listReturns(new Date('2026-12-24T04:00:00.000Z'))[0];
  assert.equal(row.编号, 1);
  assert.equal(row.菜鸟单号, 'FB-OLD-1');
  assert.equal(row.退货运单号, 'JT0001');
  assert.equal(row.logistics.latestTrace, '旧轨迹');
  store.close();

  const reopened = await Store.open(dataDir);
  assert.equal(reopened.get('SELECT COUNT(*) AS 数量 FROM 销退单').数量, 1);
  assert.equal(reopened.get('SELECT 退货运单号 FROM 退回物流 WHERE 销退单编号 = 1').退货运单号, 'JT0001');
  reopened.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

