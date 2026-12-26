import { readFile } from 'node:fs/promises';

const files = new Map([
  ['/refund/renderer/index.html', ['../../desktop/refund-return/src/renderer/index.html', 'text/html; charset=utf-8']],
  ['/refund/renderer/styles.css', ['../../desktop/refund-return/src/renderer/styles.css', 'text/css; charset=utf-8']],
  ['/refund/renderer/app.js', ['../../desktop/refund-return/src/renderer/app.js', 'application/javascript; charset=utf-8']],
  ['/refund/renderer/nas-adapter.js', ['./web-adapter.js', 'application/javascript; charset=utf-8']],
  ['/refund/shared/policy.mjs', ['../../desktop/refund-return/src/shared/policy.mjs', 'application/javascript; charset=utf-8']],
  ['/refund/shared/waybill-merge.mjs', ['../../desktop/refund-return/src/shared/waybill-merge.mjs', 'application/javascript; charset=utf-8']]
]);

const reads = new Map([
  ['bootstrap', (desk) => desk.bootstrap()],
  ['listReturns', (desk) => desk.listReturns()],
  ['getReturn', (desk, body) => desk.getReturn(positiveId(body.id))],
  ['dashboard', (desk) => desk.dashboard()],
  ['listRuns', (desk) => desk.listRuns()],
  ['events', (desk, body) => desk.events(body.cursor)]
]);

const writes = new Map([
  ['saveSettings', (desk, body) => desk.saveSettings(body)],
  ['openLogin', async (desk, _body, prefix) => ({ ...await desk.openLogin(), loginUrl: prefix + '/browser/' })],
  ['runSync', (desk) => desk.runSync()],
  ['stopSync', (desk) => desk.stopSync()],
  ['refreshLogistics', (desk, body) => desk.refreshLogistics(positiveId(body.id))],
  ['importFile', (desk, body) => desk.importFile(body)]
]);

function positiveId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('销退单编号无效'), { statusCode: 400 });
  return id;
}

export function isRefundRoute(pathname) {
  return pathname.startsWith('/refund/') || pathname.startsWith('/api/v1/refund/');
}

export async function serveRefund({ desk, request, reply, pathname, prefix, sanitize }) {
  if (!desk) return reply.code(404).send({ ok: false, error: { message: '未启用销退单' } });
  if (pathname.startsWith('/refund/')) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return reply.code(405).send();
    if (pathname === '/refund/') return reply.redirect(prefix + '/refund/renderer/index.html');
    const file = files.get(pathname);
    if (!file) return reply.code(404).send();
    let contents = await readFile(new URL(file[0], import.meta.url), 'utf8');
    if (pathname.endsWith('/index.html')) {
      contents = contents.replace('<script type="module" src="./app.js"></script>',
        '<script src="../../gateway-bootstrap.js"></script>\n  <script src="./nas-adapter.js"></script>\n  <script type="module" src="./app.js"></script>');
    }
    return reply.type(file[1]).send(contents);
  }
  const method = pathname.slice('/api/v1/refund/'.length);
  const action = (request.method === 'GET' ? reads : request.method === 'POST' ? writes : new Map()).get(method);
  if (!action) return reply.code(404).send({ ok: false, error: { message: '不支持的销退单操作' } });
  const input = request.method === 'POST' ? request.body : request.query;
  if (input != null && (typeof input !== 'object' || Array.isArray(input))) {
    return reply.code(400).send({ ok: false, error: { message: '销退单请求格式无效' } });
  }
  try {
    return reply.send({ ok: true, value: await action(desk, input || {}, prefix) });
  } catch (failure) {
    const status = Number.isInteger(failure.statusCode) && failure.statusCode >= 400 && failure.statusCode < 500
      ? failure.statusCode : 409;
    return reply.code(status).send({ ok: false, error: { message: sanitize(failure.message) } });
  }
}
