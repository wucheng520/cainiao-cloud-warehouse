import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {_electron} from 'playwright';
import {EXTERNAL_LINKS} from '../desktop/shared/external-links.mjs';

const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cainiao-current-ui-')));
const workspace = path.join(profile, 'workspace');
const data = path.join(workspace, 'data');
const managed = process.env.WAREHOUSE_TEST_MANAGED === '1';
fs.mkdirSync(data, {recursive: true});
const env = {...process.env, CAINIAO_APP_DATA_DIR: workspace, ERP_DATA_DIR: data,
  LINGTU_REGISTRY_PATH: path.join(profile, 'registry.json'), LINGTU_ISOLATED_TEST: '1',
  REFUND_RETURN_DATA_DIR: path.join(profile, 'refund-returns'), REFUND_RETURN_PAUSE_AUTO_SYNC: '1',
  LINGTU_MANAGED_MODULE: managed ? '1' : '0', LINGTU_TEST_LEDGER: '1', LINGTU_BUSINESS_ONLY: '1'};
delete env.ELECTRON_RUN_AS_NODE;
const initialized = spawnSync(process.execPath, ['--input-type=module', '-e',
  "import {getDb,closeDb} from './core/erp/db.js';getDb();closeDb();"],
  {env, encoding: 'utf8', windowsHide: true});
assert.equal(initialized.status, 0, initialized.stderr);
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({runtimeMode: 'server',
  firstRunPending: false, scheduleEnabled: false, monthlySalesEnabled: false, startAtLogin: false}));
let app;
const packagedExecutable = process.env.WAREHOUSE_TEST_EXE ? path.resolve(process.env.WAREHOUSE_TEST_EXE) : '';
try {
  app = await _electron.launch({executablePath: packagedExecutable || undefined,
    args: [...(packagedExecutable ? [] : ['.']), '--user-data-dir=' + profile, ...(managed ? ['--managed-module=warehouse'] : [])], env});
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => !!window.inventoryApp);
  await page.waitForLoadState('domcontentloaded');
  await page.locator('#warehouseLoading').waitFor({state:'detached'});
  assert.equal(await page.locator('[data-view-panel="home"]').isVisible(), !managed);
  if (!managed) {
    await page.locator('#openWarehouse').click();
    await page.locator('[data-view-panel="dashboard"]').waitFor({state:'visible'});
    await app.evaluate(({shell}) => { globalThis.openedWebUrl=''; shell.openExternal=async url=>{globalThis.openedWebUrl=url;}; });
    await page.locator('#openWebHeader').click();
    await page.locator('#openWebHeader').waitFor({state:'visible'});
    await page.waitForFunction(()=>!document.getElementById('openWebHeader').disabled);
    assert.match(await app.evaluate(()=>globalThis.openedWebUrl), /^http:\/\/127\.0\.0\.1:\d+\//);
  }
  assert.equal(await page.title(), managed ? '云仓同步 · 五成电子商务工作台' : '菜鸟云仓');
  assert.equal(await app.evaluate(({app}) => app.getPath('userData')), profile);
  assert.equal(await app.evaluate(() => process.env.LINGTU_REGISTRY_PATH), managed ? path.join(profile, 'registry.json') : path.join(profile, 'integrations', 'registry.json'));
  const state = await page.evaluate(() => window.inventoryApp.getState());
  assert.equal(state.running, false);
  assert.equal(Boolean(state.nextScheduledRun), false);
  assert.equal(Boolean(state.nextMonthlyScheduledRun), false);
  const views = ['dashboard', 'inventory', 'sales', 'settings'];
  assert.deepEqual(await page.locator('.view-tab:visible').evaluateAll(nodes => nodes.map(n => n.dataset.view)), views);
  assert.equal(await page.locator('.hero h1, .hero-logo, .hero .subtitle').count(), 0);
  if (!managed && process.platform === 'win32') {
    assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMaximized()), true);
  }
  for (const view of views) {
    await page.locator(`.view-tab[data-view="${view}"]`).click();
    await page.locator(`[data-view-panel="${view}"]`).waitFor({state: 'visible'});
    if (!managed) assert.doesNotMatch(await page.locator('body').innerText(), /工作台|Tailscale|主服务器|员工/, view);
  }
  if (!managed) {
    await page.locator('#workspaceHome').click();
    await page.locator('#openRefundDesk').click();
    await page.waitForFunction(() => !document.querySelector('#refundDeskPanel').classList.contains('hidden'));
    assert.equal(await page.locator('.view-tabs').isVisible(), false);
    const refund = await app.evaluate(async ({webContents, BrowserWindow}) => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const contents = webContents.getAllWebContents().find(item => item.getURL().includes('/refund-return/'));
        if (contents && await contents.executeJavaScript('Boolean(window.refundDesk)')) {
          const bootstrap = await contents.executeJavaScript('window.refundDesk.bootstrap()');
          const rows = await contents.executeJavaScript('window.refundDesk.listReturns()');
          return { id: contents.id, bootstrap, rows, windows: BrowserWindow.getAllWindows().length };
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('未加载销退单视图');
    });
    assert.equal(refund.windows, 1);
    assert.equal(refund.bootstrap.appInfo.dataDir, path.join(profile, 'refund-returns'));
    assert.equal(refund.bootstrap.automation.running, false);
    assert.deepEqual(refund.rows, []);
    await page.locator('#workspaceHome').click();
    await page.locator('#openWarehouse').click();
    await page.locator('.view-tab[data-view="inventory"]').click();
    await page.locator('[data-view-panel="inventory"]').waitFor({state:'visible'});
    const isRefundVisible = () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0]
      .contentView.children.find(child => child.webContents?.getURL().includes('/refund-return/')).getVisible());
    assert.equal(await isRefundVisible(), false);
    await page.locator('#workspaceHome').click();
    await page.locator('#openRefundDesk').click();
    await page.waitForFunction(() => !document.querySelector('#refundDeskPanel').classList.contains('hidden'));
    await page.waitForFunction(() => document.querySelector('#refundDeskStatus').textContent === '');
    assert.equal(await isRefundVisible(), true);
    assert.deepEqual(await app.evaluate(({webContents}) => webContents.getAllWebContents()
      .filter(contents => contents.getURL().includes('/refund-return/')).map(contents => contents.id)), [refund.id]);
    await page.locator('#workspaceHome').click();
    await page.locator('#openWarehouse').click();
    await page.locator('.view-tab[data-view="settings"]').click();
  }
  assert.equal(await page.locator('[data-managed-only]').isVisible(), managed);
  assert.equal(await page.locator('#featureHelpSettings, #featureHelpDialog, #featureManualButton').count(), 0);
  assert.equal(await page.locator('#maintenanceCard').count(), 1);
  for (const id of ['updateState','aboutVersion','openData','openLogs','checkUpdate','installUpdate']) {
    assert.equal(await page.locator('#maintenanceCard #'+id).count(), 1, id);
  }
  assert.equal(await page.locator('#changelogList, #aboutBuild, #aboutChannel, #updateCredentialState').count(), 0);
  assert.equal(await page.locator('#settingsLinks').evaluate(el=>el===el.parentElement.lastElementChild), true);
  assert.equal(await page.locator('#settingsLinks #openWebsite').count(),1);
  assert.equal(await page.locator('#settingsLinks #openRepository').count(),1);
  assert.equal(await page.locator('#settingsLinks #openReleaseNotes').count(),1);
  assert.equal(await page.locator('#loginState').count(),1);
  assert.equal(await page.locator('#refreshLogin').count(),1);
  await app.evaluate(({shell}) => {
    globalThis.originalExternalOpen = shell.openExternal;
    globalThis.openedExternalLinks = [];
    shell.openExternal = async url => { globalThis.openedExternalLinks.push(url); };
  });
  try {
    for (const id of ['openWebsite','openRepository',...(managed ? [] : ['openReleaseNotes'])]) await page.locator('#'+id).click();
    assert.deepEqual(await app.evaluate(() => globalThis.openedExternalLinks), [EXTERNAL_LINKS.website,EXTERNAL_LINKS.repository,...(managed ? [] : [EXTERNAL_LINKS.releases])]);
  } finally {
    await app.evaluate(({shell}) => { shell.openExternal = globalThis.originalExternalOpen; });
  }
  if (!managed) {
    for (const status of ['checking','downloading','ready','error','idle']) {
      await app.evaluate(({BrowserWindow}, status) => BrowserWindow.getAllWindows()[0].webContents.send('update:state', {status,message:'测试更新状态：'+status}),status);
      await page.waitForFunction(status => document.getElementById('updateState').textContent === '测试更新状态：'+status,status);
      assert.equal(await page.locator('#installUpdate').isVisible(), status==='ready');
      assert.equal(await page.locator('#checkUpdate').isDisabled(), ['checking','downloading'].includes(status));
    }
  }
  await page.evaluate(() => window.inventoryApp.getInventory());
  await page.locator('.view-tab[data-view="inventory"]').click();
  await page.evaluate(() => applyInventoryReport({
    available: true, skuCount: 2, totalQuantity: 12,
    items: [
      {sku: 'DEMO-LOW', name: '补货测试', quantity: 2, near30DaysSales: 8, stockAlert: {level: 'critical', label: '不足'}},
      {sku: 'DEMO-OK', name: '充足测试', quantity: 10, near30DaysSales: 3, stockAlert: {level: 'ok', label: '正常'}}
    ]
  }));
  await page.locator('[data-inventory-filter="replenish"]').click();
  await page.locator('#inventoryGrid').getByText('DEMO-LOW', {exact: true}).waitFor();
  assert.equal(await page.locator('#inventoryGrid .replenishment-quantity').textContent(), '6');
  await page.locator('#inventoryGrid').getByText('DEMO-OK', {exact: true}).waitFor({state:'detached'});

  assert.equal(await page.locator('[data-view="attendance"]').count(), 0);
  assert.deepEqual(errors, []);
  const version = await app.evaluate(({app}) => app.getVersion());
  assert.equal(version, JSON.parse(fs.readFileSync('package.json')).version);
  console.log(JSON.stringify({ok: true, version, managed, packaged: Boolean(packagedExecutable), views, inventoryRead: true, rendererErrors: errors, isolated: true}));
} finally {
  await app?.close();
  fs.rmSync(profile, {recursive: true, force: true});
}
