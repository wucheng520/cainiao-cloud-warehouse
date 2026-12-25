import { spawn } from 'node:child_process';
import path from 'node:path';

export class AutomationService {
  constructor({ appRoot, electronPath, dataDir, onEvent = () => {} }) {
    this.worker = path.join(appRoot, 'src', 'worker', 'run-worker.mjs');
    this.electronPath = electronPath;
    this.dataDir = dataDir;
    this.onEvent = onEvent;
    this.child = null;
    this.busy = null;
  }

  isRunning() { return Boolean(this.child); }

  run(request) {
    if (this.child) return Promise.reject(new Error('已有浏览器任务正在运行，请等待完成'));
    this.busy = request.mode;
    return new Promise((resolve, reject) => {
      const child = spawn(this.electronPath, [this.worker], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
      this.child = child;
      let buffer = '';
      let final = null;
      let stderr = '';
      const handleLine = (line) => {
        if (!line.startsWith('{')) return;
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (event.type === 'result') final = event;
        this.onEvent(event);
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        lines.forEach(handleLine);
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-8000); });
      child.once('error', (error) => {
        this.child = null;
        this.busy = null;
        reject(error);
      });
      child.once('close', (code) => {
        if (buffer.trim()) handleLine(buffer.trim());
        this.child = null;
        this.busy = null;
        if (final?.ok) resolve(final.data);
        else reject(Object.assign(new Error(final?.error?.message || `浏览器任务异常结束（${code}） ${stderr.slice(-500)}`), { code: final?.error?.code || 'WORKER_FAILED' }));
      });
      child.stdin.end(JSON.stringify({ ...request, dataDir: this.dataDir }));
    });
  }

  stop() {
    if (this.child) this.child.kill();
  }
}
