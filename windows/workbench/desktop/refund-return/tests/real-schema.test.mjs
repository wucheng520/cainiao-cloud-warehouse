import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { readExportFile } from '../src/main/importer.mjs';

function write(file, rows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'sheet1');
  fs.writeFileSync(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
}

test('真实销退单 35 列导出结构映射到标准字段并保留所有原始列', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refund-schema-'));
  const file = path.join(dir, 'returns.xlsx');
  const headers = ['销退入库单','状态','退货入库仓','销退类型','仓储单号','外部单号','商家业务单号','退货快递公司','退货快递单号','店铺','原发货单仓储单号','发货单系统单号','发货单平台单号','发货单ERP单号','计划入库总数','创建时间','实际到货时间','来源','联系人电话','联系人','联系人详细地址','原单付款时间','单据运输状态','货品编码','货品名称','计划退货类型','计划退货数量','实际入库数量','正品数','残品数','购买数量','批号状态','生产批号','售价','货品sn'];
  write(file, [headers, ['FB0387010022358150795','待入库','菜鸟金华M2C_测试仓','客退','LBX05904326314848154','TH1390004368','','申通快递','777475142945233','测试店铺','LBX03904326295366648','FB3116010022318541985','261218-479797000562752','24955','2','2026-12-21 18:36:34','','接口下发','***********','测**','测*街道****号','2026-12-18 15:32:17','','8.8YSP1','测试钥匙胚','良品','2','0','0','0','0','','','0','']]);
  const parsed = readExportFile(file, 'returns');
  assert.equal(parsed.headers.length, 35);
  const row = parsed.rows[0];
  assert.deepEqual({ cainiao: row.canonical.菜鸟单号, warehouse: row.canonical.仓储单号, erp: row.canonical.ERP单号, warehouseName: row.canonical.退货仓, courier: row.canonical.退回快递, tracking: row.canonical.退货运单号, store: row.canonical.线上店铺, platform: row.canonical.平台单号, original: row.canonical.原发货单号, originalErp: row.canonical.原发货ERP单号, originalWarehouse: row.canonical.原发货仓, quantity: row.canonical.数量, goods: row.canonical.货品信息, created: row.canonical.创建时间 }, { cainiao: 'FB0387010022358150795', warehouse: 'LBX05904326314848154', erp: 'TH1390004368', warehouseName: '菜鸟金华M2C_测试仓', courier: '申通快递', tracking: '777475142945233', store: '测试店铺', platform: '261218-479797000562752', original: 'FB3116010022318541985', originalErp: '24955', originalWarehouse: 'LBX03904326295366648', quantity: '2', goods: '8.8YSP1 · 测试钥匙胚', created: '2026-12-21 18:36:34' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('真实订单管理 21 列导出结构映射平台、系统单号与原发运单', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-schema-'));
  const file = path.join(dir, 'orders.xlsx');
  const headers = ['系统单号','平台单号','店铺','订单状态','发货仓库','快递公司','快递单号','收货地区','买家账号','商品总价','运费','优惠金额','实付金额','货品编码','货品名称','数量','价格','是否赠品','收件人','收件人手机','详细地址'];
  write(file, [headers, ['FB2821010022229517085','5127912648582008437','测试店铺','已签收','菜鸟金华测试仓','申通快递-金华','773457026559937','江苏省 / 测试市','***','35.9','0','0','35.9','M30M40-LSB','测试螺丝包','1','35.9','否','***','***********','******']]);
  const parsed = readExportFile(file, 'orders');
  const row = parsed.rows[0];
  assert.deepEqual({ system: row.canonical.订单号, platform: row.canonical.平台单号, carrier: row.canonical.快递公司, tracking: row.canonical.原发运单号, store: row.canonical.线上店铺 }, { system: 'FB2821010022229517085', platform: '5127912648582008437', carrier: '申通快递', tracking: '773457026559937', store: '测试店铺' });
  fs.rmSync(dir, { recursive: true, force: true });
});
