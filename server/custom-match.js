import { fileURLToPath } from 'node:url';
import { SessionStore } from './session/store.js';
import { newCustomSession } from './session/model.js';
import { createOverlayServer } from './app.js';
import { TosuClient } from '../src/index.js';
import { acquireRuntime } from './runtime.js';
import { attachObs } from './obs/controller.js';

// Deliberately does not load config.js, env files, credentials or OCLR clients.
export async function startCustomMatch({ port = 3011, sessionFile = fileURLToPath(new URL('../.local/custom-match/session.json', import.meta.url)),
  simulatorPort = null, guard = true, guardPort, runtime, initialState = newCustomSession, onStage = () => {}, prepareStorage = async () => {}, launcherTosu = false } = {}) {
  onStage('检查本机服务');
  const lease = guard ? await acquireRuntime({ appPort: port, mode: 'custom-match', guardPort }) : null;
  let server; let simulator; let client; let unsubscribe;
  try {
    const config = { port, mode: 'custom', customMatch: true, wsUrl: '', runtime: { mode: 'custom-match', ...runtime, ready: false } };
    onStage(`监听本机端口 ${port}`);
    server = createOverlayServer(config);
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
    config.port = server.address().port;
    await prepareStorage();
    onStage('读取比赛记录');
    const store = await SessionStore.open(sessionFile, { initialState });
    if (!store.state.match.custom) throw new Error('拒绝打开非自定义比赛会话');
    onStage('保存比赛记录');
    await store.save(store.state);
    config.session = store;
    server.beatmaps.attach(store);
    if (simulatorPort !== null) {
      const { TosuSimulator } = await import('../tools/tosu-simulator/server.js');
      simulator = new TosuSimulator({ port: simulatorPort, getPool: () => store.state.pool });
      await simulator.start();
      simulator.room.leftName = 'TEST ROOM RED'; simulator.room.rightName = 'TEST ROOM BLUE';
    }
    store.live.sources = { tosu: simulator ? 'simulated' : 'live', oclr: 'disabled-custom', ...(launcherTosu && { launcherTosu: true }) };
    store.live.oclr = { status: 'disabled', updatedAt: null, error: null };
    let detectedUrl = '';
    function connectTosu() {
      const selected = store.state.auto.wsUrl;
      const url = selected === null ? detectedUrl : selected || '';
      if (url === config.wsUrl) return;
      config.wsUrl = url;
      config.obs?.setTosuUrl(url);
      const token = store.sourceToken = (store.sourceToken || 0) + 1;
      store.live.sources.tosu = simulator && url === simulator.wsUrl ? 'simulated' : 'live';
      client?.stop(); client = null;
      const status = value => { void store.sourceStatus(value, token).catch(() => { store.live.note = '游戏连接状态未保存，请检查本机存储'; store.emit(); }); };
      status('idle');
      if (!url) return;
      client = new TosuClient({ url, onFolders: server.beatmaps.setFolders,
        onStatus: status,
        onFrame: frame => { void store.frame(frame, Date.now(), token).catch(() => { store.live.note = '会话自动更新未保存，请检查本机存储'; store.emit(); }); },
      });
      client.start();
    }
    unsubscribe = store.subscribe(connectTosu);
    await attachObs(config, store);
    config.runtime.ready = true;
    const appUrl = `http://127.0.0.1:${config.port}`;
    if (simulator) simulator.appUrl = appUrl;
    let stopped = false;
    return { store, appUrl, simulator, setLauncherTosuPort(port) {
      if (!launcherTosu || stopped) return;
      detectedUrl = port ? `ws://127.0.0.1:${port}/websocket/v2` : '';
      connectTosu();
    }, async stop() {
      if (stopped) return;
      stopped = true; unsubscribe(); client?.stop();
      await simulator?.stop(); await store.tail;
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await lease?.release();
    } };
  } catch (error) {
    unsubscribe?.(); client?.stop(); await simulator?.stop();
    if (server?.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await lease?.release(); throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const options = {};
    let simulate = false;
    let wsPort = 24054;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--simulate') { simulate = true; continue; }
      if (!['--app-port', '--ws-port', '--session-file'].includes(arg) || !args[i + 1]) throw new Error('支持 --simulate、--app-port、--ws-port 和 --session-file');
      const value = args[++i];
      if (arg === '--session-file') { options.sessionFile = value; continue; }
      const port = Number(value);
      if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('端口须为 1–65535 的整数');
      if (arg === '--app-port') options.port = port;
      else wsPort = port;
    }
    if (options.port && options.port !== 3011 && !options.sessionFile) throw new Error('隔离端口须明确 --session-file，避免操作日常比赛');
    const app = await startCustomMatch({ ...options, simulatorPort: simulate ? wsPort : null });
    console.log(`自定义赛事控制台：${app.appUrl}/control\n只读输出：${app.appUrl}/overlay`);
    if (app.simulator) console.log(`隔离 tosu 模拟器：http://127.0.0.1:${app.simulator.port}/ · ${app.simulator.wsUrl}`);
    process.once('SIGINT', () => void app.stop()); process.once('SIGTERM', () => void app.stop());
  } catch (error) {
    console.error(error.message === 'SESSION_RESTORE_FAILED' ? '会话文件无效，已保留文件，拒绝替换' : error.message);
    process.exitCode = 1;
  }
}
