import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { Store } from '../src/main/database.mjs';
import { readExportFile } from '../src/main/importer.mjs';

const root = path.resolve(process.argv[2] || 'work/demo-data');
const files = path.join(root, 'fixtures');
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(files, { recursive: true });

function write(file, rows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '数据');
  fs.writeFileSync(file, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
}

const returns = path.join(files, '菜鸟销退单-2026.xlsx');
write(returns, [
  ['菜鸟销退单导出'],
  ['退货入库单号','退货快递','退货入库仓','状态','单据运输状态','线上店铺','退货买家信息','销退类型','数量','原发货单','创建时间','平台单号','客户备注'],
  ['菜鸟：FB3677010022283482047\n仓储：LBX0590432633928955\nERP：TH1390004379','京东快递\nJDVA50184709404','菜鸟金华M2C_JB孝顺专项联营2364','待入库','--','聚水潭接口京东店口五金工作室','*** *********7','客退','计划入库：1','菜鸟：FB213801010\n发货仓储：LBX039043\n发货ERP：25048\n发货交易：512477661','2026-12-01 10:35:39','','客户要求尽快处理'],
  ['菜鸟：FB1052010022377446242\n仓储：LBX05904326329786481\nERP：TH1390004372','极兔速递\nJT0028107680901','菜鸟金华M2C_JB孝顺专项联营2364','已拦截','--','聚水潭接口淘宝店口五金','*** *********8','拦截','计划入库：1','菜鸟：FB213802011\n发货仓储：LBX039044\n发货ERP：25049\n发货交易：512791264','2026-12-15 09:00:00','','原拦截件'],
  ['菜鸟：FB1185010022326859236\n仓储：LBX0590432632917602\nERP：TH1390004377','韵达快递\n465990038630336','菜鸟金华M2C_JB孝顺专项联营2364','待入库','运输中','聚水潭接口拼多多店口五金店','*** *********5','客退','计划入库：1','菜鸟：FB213803011\n发货仓储：LBX039045\n发货ERP：25050\n发货交易：512791265','2026-12-10 13:24:00','261210-483726180001',''],
  ['菜鸟：FB1246010022376810318\n仓储：LBX05904326329290555\nERP：TH1390004378','申通快递\n773458713885682','菜鸟金华M2C_JB孝顺专项联营2364','已拦截','--','聚水潭接口淘宝店口五金','*** *********6','拦截','计划入库：1','菜鸟：FB213804011\n发货仓储：LBX039046\n发货ERP：25051\n发货交易：512791266','2026-12-03 16:05:00','261203-439183600002',''],
  ['菜鸟：FB1304010022389701254\n仓储：LBX0590432633019244\nERP：TH1390004401','申通快递\n773459002638114','菜鸟金华M2C_JB孝顺专项联营2364','待入库','--','聚水潭接口抖音店口五金','*** *********9','客退','计划入库：2\n货品信息：XM-SX-BZD × 2','菜鸟：FB213805011\n发货仓储：LBX039047\n发货ERP：25052\n发货交易：512791267','2026-12-09 11:32:00','261209-771640250003',''],
  ['菜鸟：FB1405010022398846120\n仓储：LBX0590432633100521\nERP：TH1390004412','中通快递\n78539021643865','菜鸟金华M2C_JB孝顺专项联营2364','待入库','--','聚水潭接口淘宝店口五金','*** *********2','拒签','计划入库：1','菜鸟：FB213806011\n发货仓储：LBX039048\n发货ERP：25053\n发货交易：512791268','2026-12-20 08:18:00','','']
]);

const orders = path.join(files, '订单管理-2026.xlsx');
write(orders, [
  ['订单管理导出'],
  ['万能单号','订单时间','物流信息','店铺名称','订单备注'],
  ['系统：FB213801010\nLBX：LBX039043\nERP：25048\n平台：261201-391370576303051\n支付：NO-ID-8584050823273358006','2026-12-01 08:00:00','京东快递\nJDVA50184709404','聚水潭接口京东店口五金工作室','演出服急件'],
  ['系统：FB213802011\nLBX：LBX039044\nERP：25049\n平台：261215-882731050682112','2026-12-15 08:10:00','极兔速递\nJT0028107680901','聚水潭接口淘宝店口五金',''],
  ['系统：FB213803011\nLBX：LBX039045\nERP：25050\n平台：261210-483726180001','2026-12-10 12:00:00','韵达快递\n465990038630336','聚水潭接口拼多多店口五金店',''],
  ['系统：FB213804011\nLBX：LBX039046\nERP：25051\n平台：261203-439183600002','2026-12-03 15:00:00','申通快递\n773458713885682','聚水潭接口淘宝店口五金',''],
  ['系统：FB213805011\nLBX：LBX039047\nERP：25052\n平台：261209-771640250003','2026-12-09 10:00:00','申通快递\n773459002638114','聚水潭接口抖音店口五金',''],
  ['系统：FB213806011\nLBX：LBX039048\nERP：25053\n平台：261220-903610472005771','2026-12-20 07:00:00','中通快递\n78539021643865','聚水潭接口淘宝店口五金','']
]);

const store = await Store.open(root);
store.importParsed(readExportFile(returns, 'returns'), returns, '2026-12-23T13:00:00.000Z');
store.importParsed(readExportFile(orders, 'orders'), orders, '2026-12-23T13:05:00.000Z');
const rows = store.listReturns(new Date('2026-12-24T04:00:00Z'));
const by = (tracking) => rows.find((row) => row.原发运单号 === tracking || row.退货运单号 === tracking);

const logistics = [
  ['JDVA50184709404', { carrier: '京东快递', trackingNo: 'JDVA50184709404', signedStatus: '已签收', signedAt: '2026-12-04 14:22:00', receivingOutlet: '上海松江新城营业部', latestTrace: '您的快件已由本人签收，感谢使用京东快递', traces: [{ time: '2026-12-04 14:22:00', description: '您的快件已由本人签收，感谢使用京东快递 · 上海松江新城营业部' }, { time: '2026-12-04 08:10:00', description: '快件已到达上海松江分拣中心，准备派送' }, { time: '2026-12-03 19:40:00', description: '快件离开金华义乌分拨中心，发往上海' }] }],
  ['773458713885682', { carrier: '申通快递', trackingNo: '773458713885682', signedStatus: '已签收', signedAt: '2026-12-06 11:08:00', receivingOutlet: '杭州萧山营业部', latestTrace: '快件已签收，签收人：前台', traces: [{ time: '2026-12-06 11:08:00', description: '快件已签收，签收人：前台 · 杭州萧山营业部' }, { time: '2026-12-05 21:30:00', description: '快件到达杭州转运中心' }, { time: '2026-12-04 18:02:00', description: '快件由金华转运中心发出' }] }],
  ['465990038630336', { carrier: '韵达快递', trackingNo: '465990038630336', signedStatus: '运输中', signedAt: '', receivingOutlet: '', latestTrace: '快件已到达杭州萧山网点，正在派送中', traces: [{ time: '2026-12-24 08:30:00', description: '快件已到达杭州萧山网点，正在派送中' }, { time: '2026-12-23 20:10:00', description: '快件离开上海转运中心，发往杭州' }] }]
];
for (const [tracking, payload] of logistics) {
  const row = by(tracking);
  if (row) store.saveLogistics(row.编号, { kind: 'return_shipment', lookupStatus: 'success', ...payload, raw: {} }, '2026-12-23T13:20:00.000Z');
}
const noLogistics = rows.find((row) => row.销退类型 === '客退' && row.退回快递.includes('申通'));
if (noLogistics) store.saveLogistics(noLogistics.编号, { kind: 'original_shipment', lookupStatus: 'not_found', carrier: '申通快递', trackingNo: noLogistics.原发运单号, error: '页面未返回原发货运单轨迹' }, '2026-12-23T13:20:00.000Z');
store.setSetting('lastSyncAt', '2026-12-23T13:20:00.000Z');
store.setSetting('lastSyncStatus', '同步成功');
store.setSetting('loginState', '已登录');
store.setSetting('lastScheduledDate', '2026-12-23');
store.finishRun(store.startRun('full-sync', 'scheduled'), 'success', '同步完成', { returns: { rows: 6 }, orders: { rows: 6, matchedReturns: 6 }, logistics: { requested: 6, success: 3, notFound: 3 } });
store.close();
console.log(root);
