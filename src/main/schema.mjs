export const ORDER_DETAIL_COLUMNS = Object.freeze([
  '系统单号', '平台单号', '店铺', '订单状态', '发货仓库', '快递公司', '快递单号',
  '收货地区', '买家账号', '商品总价', '运费', '优惠金额', '实付金额', '货品编码',
  '货品名称', '数量', '价格', '是否赠品', '收件人', '收件人手机', '详细地址'
]);

export const RETURN_DETAIL_COLUMNS = Object.freeze([
  '销退入库单', '状态', '退货入库仓', '销退类型', '仓储单号', '外部单号', '商家业务单号',
  '退货快递公司', '退货快递单号', '店铺', '原发货单仓储单号', '发货单系统单号',
  '发货单平台单号', '发货单ERP单号', '计划入库总数', '创建时间', '实际到货时间', '来源',
  '联系人电话', '联系人', '联系人详细地址', '原单付款时间', '单据运输状态', '货品编码',
  '货品名称', '计划退货类型', '计划退货数量', '实际入库数量', '正品数', '残品数',
  '购买数量', '批号状态', '生产批号', '售价', '货品sn'
]);

const detailColumnsSql = (columns) => columns.map((column) => `  ${column} TEXT NOT NULL DEFAULT '',`).join('\n');

export const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS 设置 (
  配置项 TEXT PRIMARY KEY,
  配置值 TEXT NOT NULL,
  更新时间 TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS 同步记录 (
  编号 INTEGER PRIMARY KEY AUTOINCREMENT,
  类型 TEXT NOT NULL,
  触发方式 TEXT NOT NULL,
  任务状态 TEXT NOT NULL,
  开始时间 TEXT NOT NULL,
  结束时间 TEXT,
  消息 TEXT,
  统计结果 TEXT
);
CREATE TABLE IF NOT EXISTS 来源文件 (
  编号 INTEGER PRIMARY KEY AUTOINCREMENT,
  类型 TEXT NOT NULL,
  文件名 TEXT NOT NULL,
  文件校验码 TEXT NOT NULL,
  导入时间 TEXT NOT NULL,
  行数 INTEGER NOT NULL,
  工作表名称 TEXT,
  列信息 TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS 销退单 (
  编号 INTEGER PRIMARY KEY AUTOINCREMENT,
  菜鸟单号 TEXT NOT NULL DEFAULT '',
  仓储单号 TEXT NOT NULL DEFAULT '',
  ERP单号 TEXT NOT NULL DEFAULT '',
  创建时间 TEXT NOT NULL DEFAULT '',
  创建时间原文 TEXT NOT NULL DEFAULT '',
  销退状态 TEXT NOT NULL DEFAULT '',
  运输状态 TEXT NOT NULL DEFAULT '',
  退回快递 TEXT NOT NULL DEFAULT '',
  退货运单号 TEXT NOT NULL DEFAULT '',
  退货仓 TEXT NOT NULL DEFAULT '',
  线上店铺 TEXT NOT NULL DEFAULT '',
  买家信息 TEXT NOT NULL DEFAULT '',
  销退类型 TEXT NOT NULL DEFAULT '',
  数量 TEXT NOT NULL DEFAULT '',
  货品信息 TEXT NOT NULL DEFAULT '',
  原发货单号 TEXT NOT NULL DEFAULT '',
  原发货仓 TEXT NOT NULL DEFAULT '',
  原发货ERP单号 TEXT NOT NULL DEFAULT '',
  原交易单号 TEXT NOT NULL DEFAULT '',
  平台单号 TEXT NOT NULL DEFAULT '',
  平台单号来源 TEXT NOT NULL DEFAULT '',
  平台单号风险 TEXT NOT NULL DEFAULT '',
  原发快递 TEXT NOT NULL DEFAULT '',
  原发运单号 TEXT NOT NULL DEFAULT '',
  来源文件编号 INTEGER,
  首次发现时间 TEXT NOT NULL,
  最近发现时间 TEXT NOT NULL,
  最近导出时间 TEXT NOT NULL,
  是否结束 INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(来源文件编号) REFERENCES 来源文件(编号)
);
CREATE UNIQUE INDEX IF NOT EXISTS 唯一索引_销退单_菜鸟单号 ON 销退单(菜鸟单号) WHERE 菜鸟单号 <> '';
CREATE UNIQUE INDEX IF NOT EXISTS 唯一索引_销退单_仓储单号 ON 销退单(仓储单号) WHERE 仓储单号 <> '';
CREATE UNIQUE INDEX IF NOT EXISTS 唯一索引_销退单_ERP单号 ON 销退单(ERP单号) WHERE ERP单号 <> '';
CREATE INDEX IF NOT EXISTS 索引_销退单_创建时间 ON 销退单(创建时间);
CREATE INDEX IF NOT EXISTS 索引_销退单_平台单号 ON 销退单(平台单号);
CREATE TABLE IF NOT EXISTS 销退单明细 (
  销退单编号 INTEGER NOT NULL,
  行号 INTEGER NOT NULL DEFAULT 1,
  来源文件编号 INTEGER NOT NULL,
${detailColumnsSql(RETURN_DETAIL_COLUMNS)}
  PRIMARY KEY(销退单编号, 行号),
  FOREIGN KEY(销退单编号) REFERENCES 销退单(编号) ON DELETE CASCADE,
  FOREIGN KEY(来源文件编号) REFERENCES 来源文件(编号)
);
CREATE TABLE IF NOT EXISTS 平台订单 (
  编号 INTEGER PRIMARY KEY AUTOINCREMENT,
  记录键 TEXT NOT NULL UNIQUE,
  平台单号 TEXT NOT NULL DEFAULT '',
  订单号 TEXT NOT NULL DEFAULT '',
  仓储单号 TEXT NOT NULL DEFAULT '',
  ERP单号 TEXT NOT NULL DEFAULT '',
  交易单号 TEXT NOT NULL DEFAULT '',
  原发运单号 TEXT NOT NULL DEFAULT '',
  快递公司 TEXT NOT NULL DEFAULT '',
  线上店铺 TEXT NOT NULL DEFAULT '',
  下单时间 TEXT NOT NULL DEFAULT '',
  原始组合单号 TEXT NOT NULL DEFAULT '',
  原始物流信息 TEXT NOT NULL DEFAULT '',
  来源文件编号 INTEGER,
  首次发现时间 TEXT NOT NULL,
  最近发现时间 TEXT NOT NULL,
  FOREIGN KEY(来源文件编号) REFERENCES 来源文件(编号)
);
CREATE INDEX IF NOT EXISTS 索引_平台订单_平台单号 ON 平台订单(平台单号);
CREATE INDEX IF NOT EXISTS 索引_平台订单_订单号 ON 平台订单(订单号);
CREATE INDEX IF NOT EXISTS 索引_平台订单_交易单号 ON 平台订单(交易单号);
CREATE TABLE IF NOT EXISTS 平台订单明细 (
  平台订单编号 INTEGER NOT NULL,
  行号 INTEGER NOT NULL DEFAULT 1,
  来源文件编号 INTEGER NOT NULL,
${detailColumnsSql(ORDER_DETAIL_COLUMNS)}
  PRIMARY KEY(平台订单编号, 行号),
  FOREIGN KEY(平台订单编号) REFERENCES 平台订单(编号) ON DELETE CASCADE,
  FOREIGN KEY(来源文件编号) REFERENCES 来源文件(编号)
);
CREATE TABLE IF NOT EXISTS 原发物流 (
  销退单编号 INTEGER PRIMARY KEY,
  运单类型 TEXT NOT NULL DEFAULT 'return_shipment',
  查询状态 TEXT NOT NULL DEFAULT 'pending',
  快递公司 TEXT NOT NULL DEFAULT '',
  运单号 TEXT NOT NULL DEFAULT '',
  最新轨迹 TEXT NOT NULL DEFAULT '',
  轨迹明细 TEXT NOT NULL DEFAULT '[]',
  包裹明细 TEXT NOT NULL DEFAULT '[]',
  签收状态 TEXT NOT NULL DEFAULT '',
  签收时间 TEXT NOT NULL DEFAULT '',
  收货网点 TEXT NOT NULL DEFAULT '',
  原始数据 TEXT NOT NULL DEFAULT '{}',
  错误信息 TEXT NOT NULL DEFAULT '',
  来源地址 TEXT NOT NULL DEFAULT '',
  查询时间 TEXT NOT NULL,
  FOREIGN KEY(销退单编号) REFERENCES 销退单(编号) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS 退回物流 (
  销退单编号 INTEGER PRIMARY KEY,
  数据来源 TEXT NOT NULL DEFAULT '',
  售后单号 TEXT NOT NULL DEFAULT '',
  退货运单号 TEXT NOT NULL DEFAULT '',
  退回快递 TEXT NOT NULL DEFAULT '',
  退货物流状态 TEXT NOT NULL DEFAULT '',
  货物状态 TEXT NOT NULL DEFAULT '',
  售后状态 TEXT NOT NULL DEFAULT '',
  退货签收时间 TEXT NOT NULL DEFAULT '',
  进仓时间 TEXT NOT NULL DEFAULT '',
  收货仓 TEXT NOT NULL DEFAULT '',
  登记时间 TEXT NOT NULL DEFAULT '',
  原始数据 TEXT NOT NULL DEFAULT '{}',
  查询时间 TEXT NOT NULL,
  FOREIGN KEY(销退单编号) REFERENCES 销退单(编号) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS 退货仓判断 (
  销退单编号 INTEGER PRIMARY KEY,
  预计退货仓 TEXT NOT NULL,
  判断依据 TEXT NOT NULL,
  判断可信度 TEXT NOT NULL,
  默认退货仓 TEXT NOT NULL,
  默认依据 TEXT NOT NULL,
  实际退货仓 TEXT,
  是否异常 INTEGER NOT NULL DEFAULT 0,
  异常原因 TEXT NOT NULL DEFAULT '',
  判断时间 TEXT NOT NULL,
  FOREIGN KEY(销退单编号) REFERENCES 销退单(编号) ON DELETE CASCADE
);
`;

export const CANONICAL_COLUMNS = [
  '菜鸟单号', '仓储单号', 'ERP单号', '创建时间', '创建时间原文', '销退状态',
  '运输状态', '退回快递', '退货运单号', '退货仓', '线上店铺', '买家信息', '销退类型',
  '数量', '货品信息', '原发货单号', '原发货仓', '原发货ERP单号', '原交易单号',
  '平台单号', '原发快递', '原发运单号'
];

// 仅用于把旧版英文数据库原地升级为中文结构；新版运行代码不引用这些名称。
export const LEGACY_TABLES = [
  ['settings', '设置'], ['sync_runs', '同步记录'], ['source_files', '来源文件'],
  ['refund_returns', '销退单'], ['return_fields', '销退单原始字段'],
  ['platform_orders', '平台订单'], ['order_fields', '平台订单原始字段'],
  ['logistics_current', '原发物流'], ['return_logistics_current', '退回物流'],
  ['return_assessments', '退货仓判断']
];

export const LEGACY_COLUMNS = new Map([
  ['settings', { key: '配置项', value_json: '配置值', updated_at: '更新时间' }],
  ['sync_runs', { id: '编号', kind: '类型', trigger_type: '触发方式', status: '任务状态', started_at: '开始时间', finished_at: '结束时间', message: '消息', stats_json: '统计结果' }],
  ['source_files', { id: '编号', kind: '类型', filename: '文件名', sha256: '文件校验码', imported_at: '导入时间', row_count: '行数', sheet_name: '工作表名称', columns_json: '列信息' }],
  ['refund_returns', { id: '编号', cainiao_no: '菜鸟单号', warehouse_no: '仓储单号', erp_no: 'ERP单号', created_at: '创建时间', created_date_raw: '创建时间原文', status: '销退状态', transport_status: '运输状态', return_courier: '退回快递', return_tracking_no: '退货运单号', return_warehouse: '退货仓', online_store: '线上店铺', buyer_info: '买家信息', return_type: '销退类型', quantity: '数量', goods_info: '货品信息', original_order_no: '原发货单号', original_shipping_warehouse: '原发货仓', original_erp_no: '原发货ERP单号', original_trade_no: '原交易单号', platform_order_no: '平台单号', platform_order_source: '平台单号来源', platform_order_risk: '平台单号风险', original_carrier: '原发快递', original_tracking_no: '原发运单号', raw_json: '原始数据', source_file_id: '来源文件编号', first_seen_at: '首次发现时间', last_seen_at: '最近发现时间', last_export_at: '最近导出时间', is_terminal: '是否结束' }],
  ['return_fields', { return_id: '销退单编号', row_no: '行号', field_name: '字段名称', field_order: '字段顺序', value_text: '字段值' }],
  ['platform_orders', { id: '编号', row_key: '记录键', platform_order_no: '平台单号', order_no: '订单号', warehouse_no: '仓储单号', erp_no: 'ERP单号', trade_no: '交易单号', original_tracking_no: '原发运单号', carrier: '快递公司', online_store: '线上店铺', order_time: '下单时间', raw_composite: '原始组合单号', raw_logistics: '原始物流信息', raw_json: '原始数据', source_file_id: '来源文件编号', first_seen_at: '首次发现时间', last_seen_at: '最近发现时间' }],
  ['order_fields', { order_id: '平台订单编号', row_no: '行号', field_name: '字段名称', field_order: '字段顺序', value_text: '字段值' }],
  ['logistics_current', { return_id: '销退单编号', shipment_kind: '运单类型', lookup_status: '查询状态', carrier: '快递公司', tracking_no: '运单号', latest_trace: '最新轨迹', traces_json: '轨迹明细', packages_json: '包裹明细', signed_status: '签收状态', signed_at: '签收时间', receiving_outlet: '收货网点', raw_json: '原始数据', error: '错误信息', source_url: '来源地址', queried_at: '查询时间' }],
  ['return_logistics_current', { return_id: '销退单编号', source: '数据来源', aftersale_no: '售后单号', tracking_no: '退货运单号', carrier: '退回快递', logistics_status: '退货物流状态', goods_status: '货物状态', aftersale_status: '售后状态', signed_at: '退货签收时间', receipt_time: '进仓时间', receiving_warehouse: '收货仓', registered_at: '登记时间', raw_json: '原始数据', queried_at: '查询时间' }],
  ['return_assessments', { return_id: '销退单编号', predicted_warehouse: '预计退货仓', destination_basis: '判断依据', destination_confidence: '判断可信度', default_warehouse: '默认退货仓', default_basis: '默认依据', observed_warehouse: '实际退货仓', anomaly: '是否异常', anomaly_reason: '异常原因', evaluated_at: '判断时间' }]
]);

export const LEGACY_INDEXES = ['ux_return_cainiao', 'ux_return_warehouse', 'ux_return_erp', 'ix_return_created', 'ix_return_platform', 'ix_order_platform', 'ix_order_no', 'ix_order_trade'];
export const quoteName = (name) => `"${String(name).replaceAll('"', '""')}"`;

