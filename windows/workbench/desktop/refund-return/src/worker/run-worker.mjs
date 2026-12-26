import process from 'node:process';
import { connect, exportList, refreshLogistics } from './browser.mjs';

function emit(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

async function input() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text.trim() ? JSON.parse(text) : {};
}

async function main() {
  const request = await input();
  let context;
  let exitCode = 0;
  try {
    const manual = request.mode === 'login';
    const connection = await connect({
      dataDir: request.dataDir,
      headless: !manual && request.mode !== 'inspect',
      credentials: request.credentials || null,
      manual,
      storageStateFile: request.storageStateFile || '',
      sessionSeedFile: request.sessionSeedFile || '',
      emit
    });
    context = connection.context;
    const { page } = connection;
    if (request.mode === 'login') {
      emit({ type: 'result', ok: true, data: { loggedIn: true } });
    } else if (request.mode === 'inspect') {
      const result = await import('./inspect.mjs').then((module) => module.inspectPage({ page, dataDir: request.dataDir, emit, target: request.target || 'returns' }));
      emit({ type: 'result', ok: true, data: result });
    } else if (request.mode === 'export-returns' || request.mode === 'export-orders') {
      const result = await exportList({ context, page, dataDir: request.dataDir, emit, kind: request.mode === 'export-orders' ? 'orders' : 'returns', from: request.from, to: request.to });
      emit({ type: 'result', ok: true, data: result });
    } else if (request.mode === 'refresh-logistics') {
      const results = [];
      const records = request.records || [];
      const offset = Number(request.progressOffset || 0);
      const totalRecords = Number(request.totalRecords || records.length);
      for (let index = 0; index < records.length; index += 1) {
        const overall = offset + index + 1;
        emit({ type: 'progress', stage: 'logistics', current: overall, total: totalRecords, message: `正在更新原发物流 ${overall}/${totalRecords}` });
        results.push(await refreshLogistics({ page, dataDir: request.dataDir, emit, record: records[index] }));
      }
      emit({ type: 'result', ok: true, data: { results } });
    } else {
      throw new Error(`不支持的任务：${request.mode || ''}`);
    }
  } catch (error) {
    exitCode = 1;
    emit({ type: 'result', ok: false, error: { code: error.code || 'AUTOMATION_FAILED', message: error.message } });
  } finally {
    if (context) {
      await Promise.race([
        context.close().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 5000))
      ]);
    }
    // Electron/Chrome helper processes can keep the Node event loop alive after a failed login.
    // The result is already flushed as one NDJSON line, so terminate the worker deterministically.
    await new Promise((resolve) => setTimeout(resolve, 80));
    process.exit(exitCode);
  }
}

main().catch((error) => {
  emit({ type: 'result', ok: false, error: { code: error.code || 'WORKER_FAILED', message: error.message } });
  process.exitCode = 1;
});
