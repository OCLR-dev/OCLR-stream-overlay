<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { LayoutDashboard, Settings2, ScrollText, Info, ExternalLink, Copy, Play, FolderOpen, RefreshCw, Power, ChevronRight, Monitor, PanelsTopLeft, ListMusic } from '@lucide/vue';
import appIcon from '../../assets/oclr-stream.ico';
import { launcher } from './bridge';
import type { LauncherState, OverlayRendering, UpdateInfo, WindowsVisualEffects } from './bridge';
import ServiceFrame from './ServiceFrame.vue';

const pages = [
  { id: 'control', label: '直播控制台', icon: PanelsTopLeft },
  { id: 'showcase', label: 'Showcase', icon: ListMusic },
  { id: 'overview', label: '服务', icon: LayoutDashboard },
  { id: 'settings', label: '设置', icon: Settings2 },
  { id: 'logs', label: '日志', icon: ScrollText },
  { id: 'about', label: '关于', icon: Info },
];
const page = ref('control');
const showcaseVisited = ref(false);
const state = ref<LauncherState>({ status: 'starting', notice: '', port: '', address: '', build: '', busy: true, servicePID: 0, tosuPath: '', osuPath: '', osuStablePath: '', tosuStatus: '正在检查', tosuPort: '', canStartTosu: false, portableStorage: false, storagePath: '' });
const unknownVisualEffects: WindowsVisualEffects = { animations: null, transparency: null };
const visualEffects = ref(unknownVisualEffects);
const port = ref('');
const tourneyAcronym = ref('');
const tourneyTeamSize = ref(4);
const portDirty = ref(false);
const busy = ref(false);
const feedback = ref('');
const error = ref('');
const updateInfo = ref<UpdateInfo>();
const updateChecked = ref(false);
const updateError = ref('');
const updateActivity = ref<'' | 'info' | 'check' | 'install' | 'local'>('');
const channelNames: Record<string, string> = {
  stable: '正式版', preview: '预览版', 'custom-match': 'Custom-Match', 'custom-event': '赛事定制版',
};
const overlayRendering = ref<OverlayRendering>();
const overlayRenderingReadError = ref('');
const log = ref('');
const logElement = ref<HTMLElement>();
let timer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;
const locked = computed(() => busy.value || state.value.busy);
const running = computed(() => ['ready', 'waiting'].includes(state.value.status));
const workspace = computed(() => page.value === 'control' || page.value === 'showcase');
const disabledVisualEffects = computed(() => {
  const effects = visualEffects.value;
  return [
    effects.animations === false ? '动画效果' : '',
    effects.transparency === false ? '透明效果' : '',
  ].filter(Boolean).join('、');
});
function visualEffectStatus(enabled: boolean | null) {
  return enabled === null ? '无法确认' : enabled ? '已开启' : '已关闭';
}
const frameSession = computed(() => running.value && state.value.servicePID
  ? state.value.address + ':' + state.value.servicePID : '');
watch(page, value => {
  if (value === 'about' && !updateInfo.value) void readUpdateInfo();
  if (value === 'showcase') showcaseVisited.value = true;
  error.value = '';
  feedback.value = '';
});
watch([page, () => state.value.status, () => state.value.servicePID], async ([currentPage, status], _old, onCleanup) => {
  overlayRendering.value = undefined;
  overlayRenderingReadError.value = '';
  if (currentPage !== 'settings' || status !== 'ready') return;
  let current = true;
  onCleanup(() => { current = false; });
  try {
    const settings = await launcher().GetOverlayRendering();
    if (current) overlayRendering.value = settings;
  } catch (reason) {
    if (current) overlayRenderingReadError.value = reason instanceof Error ? reason.message : String(reason);
  }
});
const statusLabel = computed(() => ({ starting: '正在启动服务', ready: '直播服务已就绪', waiting: '等待服务响应', stopped: '服务已停止', failed: '服务启动失败', stopping: '正在保存比赛' }[state.value.status] || '正在检查服务'));
const title = computed(() => pages.find(item => item.id === page.value)?.label);
async function refresh() {
  const [next, effects] = await Promise.all([
    launcher().Snapshot(),
    launcher().GetWindowsVisualEffects().catch(() => unknownVisualEffects),
  ]);
  if (!portDirty.value) port.value = next.port;
  state.value = next;
  visualEffects.value = effects;
  if (page.value === 'about' && updateActivity.value === 'install') {
    try {
      const progress = await launcher().GetUpdateInfo();
      if (updateActivity.value === 'install') updateInfo.value = progress;
    } catch { /* The launcher may already be restarting. */ }
  }
  if (page.value === 'logs') {
    const element = logElement.value;
    const follow = !element || element.scrollHeight - element.scrollTop - element.clientHeight < 30;
    log.value = await launcher().LogPreview();
    if (follow) requestAnimationFrame(() => { if (logElement.value) logElement.value.scrollTop = logElement.value.scrollHeight; });
  }
}
async function poll() {
  try { await refresh(); } catch { error.value = '无法读取启动器状态，请稍后重试。'; }
  if (!disposed) timer = setTimeout(poll, state.value.status === 'starting' ? 100 : 1000);
}
async function act(action: () => Promise<unknown>, success = '') {
  if (locked.value) return;
  busy.value = true; error.value = ''; feedback.value = '';
  try { await action(); feedback.value = success; await refresh(); }
  catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason); }
  finally { busy.value = false; }
}
async function readUpdateInfo() {
  if (updateActivity.value) return;
  updateActivity.value = 'info';
  updateError.value = '';
  try { updateInfo.value = await launcher().GetUpdateInfo(); }
  catch (reason) { updateError.value = reason instanceof Error ? reason.message : String(reason); }
  finally { updateActivity.value = ''; }
}
async function update(action: 'check' | 'install' | 'local') {
  await act(async () => {
    updateActivity.value = action;
    updateError.value = '';
    try {
      if (action === 'check') {
        updateChecked.value = false;
        updateInfo.value = await launcher().CheckForUpdate();
        updateChecked.value = true;
        if (updateInfo.value.latestVersion && updateInfo.value.channel !== 'stable') {
          updateActivity.value = 'install';
          await launcher().InstallUpdate();
        }
      } else if (action === 'install') {
        await launcher().InstallUpdate();
      } else {
        await launcher().InstallLocalUpdate();
      }
    } catch (reason) {
      updateError.value = reason instanceof Error ? reason.message : String(reason);
    } finally {
      updateActivity.value = '';
    }
  });
}
async function restart() {
  await act(async () => { await launcher().Restart(port.value); const next = await launcher().Snapshot(); if (next.port === String(Number(port.value))) portDirty.value = false; });
}
async function changeStorage() {
  await act(async () => {
    if (await launcher().ChangeStorage(!state.value.portableStorage)) await launcher().Quit();
  });
}
async function changeOverlayRendering(event: Event) {
  const input = event.target as HTMLInputElement;
  const highResolution = input.checked;
  input.checked = overlayRendering.value?.highResolution ?? false;
  await act(async () => {
    overlayRendering.value = await launcher().SetOverlayRendering(highResolution);
  }, '比赛画面设置已保存。');
}
onMounted(poll);
onUnmounted(() => { disposed = true; clearTimeout(timer); });
</script>

<template>
  <div class="shell">
    <aside>
      <div class="brand"><img class="brand-mark" :src="appIcon" alt="" width="44" height="44" /><div><strong>OCLR</strong><small>直播工作台</small></div></div>
      <nav aria-label="启动器导航"><button v-for="item in pages" :key="item.id" :class="{ selected: page === item.id }" :aria-current="page === item.id ? 'page' : undefined" @click="page = item.id"><component :is="item.icon" :size="18" />{{ item.label }}</button></nav>
      <button class="exit" :disabled="locked" @click="act(() => launcher().Quit())"><Power :size="16" />退出服务</button>
    </aside>
    <main>
      <header v-if="!workspace"><div><span class="eyebrow">OCLR STREAM OVERLAY</span><h1>{{ title }}</h1></div><span class="badge"><Monitor :size="14" />Windows</span></header>
      <div v-show="workspace" class="workspace">
        <div v-if="error && workspace" class="notice error workspace-error" role="alert">{{ error }}</div>
        <div v-if="disabledVisualEffects" class="notice visual-effects-notice">
          <span role="status">Windows 的{{ disabledVisualEffects }}已关闭。可在系统设置中开启。</span>
          <button :disabled="locked" @click="act(() => launcher().OpenWindowsVisualEffects())">
            <ExternalLink :size="15" />打开 Windows 设置
          </button>
        </div>
        <template v-if="frameSession">
          <ServiceFrame v-show="page === 'control'" :key="'control:' + frameSession" :address="state.address"
            page="control" :ready="state.status === 'ready' && !locked" @error="error = $event" @navigate="page = $event" />
          <ServiceFrame v-if="showcaseVisited" v-show="page === 'showcase'" :key="'showcase:' + frameSession" :address="state.address"
            page="showcase" :ready="state.status === 'ready' && !locked" @error="error = $event" @navigate="page = $event" />
        </template>
        <div v-else class="workspace-message" role="status">
          <h1>{{ statusLabel }}</h1>
          <p>{{ state.notice || '服务就绪后会打开直播控制台。' }}</p>
          <div v-if="['failed', 'stopped'].includes(state.status)" class="actions">
            <button class="primary" :disabled="locked" @click="act(() => launcher().Restart(state.port))"><RefreshCw :size="16" />重试启动</button>
            <button @click="page = 'settings'">修改端口</button>
            <button @click="page = 'logs'">查看日志</button>
          </div>
        </div>
      </div>
      <div v-if="!workspace" class="content">
        <div v-if="error" class="notice error" role="alert">{{ error }}</div>
        <div v-if="feedback" class="notice success" role="status">{{ feedback }}</div>
        <section v-if="page === 'overview'" aria-label="服务概览">
          <div class="hero"><div class="status-line"><i :class="state.status" /><span>{{ statusLabel }}</span></div><p>{{ state.notice || '正在准备本机直播服务，请稍候。' }}</p><div class="actions"><button class="primary" :disabled="!running" @click="page = 'control'">返回直播控制台<ChevronRight :size="17" /></button><button :disabled="locked || !state.address" @click="act(() => launcher().CopyAddresses(false), 'OBS 地址已复制。')"><Copy :size="16" />复制 OBS 地址</button></div><code class="address">{{ state.address ? state.address + '/overlay' : '正在准备画面地址…' }}</code><button v-if="['failed', 'stopped'].includes(state.status)" class="retry" :disabled="locked" @click="act(() => launcher().Restart(state.port))"><RefreshCw :size="16" />重新启动服务</button></div>
          <h3 class="section-heading">比赛工具<span>先打开本次使用的 osu! 客户端，再打开 tosu</span></h3>
          <div class="tool-grid">
            <article class="card">
              <div class="tool-top"><span class="tool-icon">t</span><h3>tosu</h3></div>
              <p>{{ state.tosuStatus }}</p>
              <small>{{ state.tosuPort }}</small>
              <p class="tool-path">{{ state.tosuPath || '尚未选择 tosu.exe' }}</p>
              <div class="actions tool-actions">
                <button :disabled="locked" @click="act(() => launcher().ChooseTool('tosu'))"><FolderOpen :size="16" />选择 tosu.exe</button>
                <button :disabled="locked || !state.tosuPath || !state.canStartTosu" @click="act(() => launcher().StartTosu())"><Play :size="15" />打开 tosu</button>
              </div>
            </article>
            <article class="card">
              <div class="tool-top"><span class="tool-icon pink">o!</span><h3>osu!Tourney</h3></div>
              <p class="tool-path">{{ state.osuPath || '尚未选择 osu!.exe' }}</p>
              <small id="tourney-skin-path">皮肤安装到所选客户端的 <code>Skins\User</code> 目录。</small>
              <label class="tourney-acronym">
                赛事缩写（生成配置）
                <input v-model="tourneyAcronym" :disabled="locked" maxlength="80" placeholder="例如 MyCup S1" />
              </label>
              <label class="tourney-acronym">
                队伍人数（TeamSize）
                <select v-model.number="tourneyTeamSize" :disabled="locked">
                  <option :value="1">1v1（TeamSize = 1）</option>
                  <option :value="2">2v2（TeamSize = 2）</option>
                  <option :value="3">3v3（TeamSize = 3）</option>
                  <option :value="4">4v4（TeamSize = 4）</option>
                </select>
              </label>
              <div class="actions tool-actions">
                <button :disabled="locked" @click="act(() => launcher().ChooseTool('osu'))"><FolderOpen :size="16" />选择 osu!.exe</button>
                <button :disabled="locked || !state.osuPath" aria-describedby="tourney-skin-path" @click="act(() => launcher().InstallTourneySkin())">安装 Tourney Skin</button>
                <button :disabled="locked || !state.osuPath || !tourneyAcronym.trim()" @click="act(() => launcher().GenerateTourneyConfig(tourneyAcronym, tourneyTeamSize), '已在所选客户端目录生成 tournament.cfg。')">生成比赛配置</button>
                <button :disabled="locked || !state.osuPath" @click="act(() => launcher().StartTourney(), '已启动 osu!Tourney。')"><Play :size="15" />打开 osu!Tourney</button>
              </div>
            </article>
            <article class="card">
              <div class="tool-top"><span class="tool-icon pink">o!</span><h3>osu!Stable</h3></div>
              <small>用于 Showcase 谱面与回放</small>
              <p class="tool-path">{{ state.osuStablePath || '尚未选择普通客户端的 osu!.exe' }}</p>
              <div class="actions tool-actions">
                <button :disabled="locked" @click="act(() => launcher().ChooseTool('osu-stable'))"><FolderOpen :size="16" />选择 osu!.exe</button>
                <button :disabled="locked || !state.osuStablePath" @click="act(() => launcher().StartOsuStable())"><Play :size="15" />打开 osu!Stable</button>
              </div>
            </article>
          </div>
        </section>
        <section v-else-if="page === 'settings'" aria-label="启动器设置" class="stack">
          <article class="card">
            <h2>资料存储</h2>
            <p>{{ state.portableStorage ? '完全便携：资料保存在 OCLR 程序目录。' : 'Windows 用户目录：更换程序目录时仍使用此电脑的资料。' }}</p>
            <p v-if="state.storagePath" class="path">{{ state.storagePath }}</p>
            <p>切换会保存比赛并退出，暂时中断 OBS 输出。请在方便时切换，再重新打开 OCLR。</p>
            <button :disabled="locked" @click="changeStorage"><FolderOpen :size="16" />{{ state.portableStorage ? '切回 Windows 用户目录' : '启用完全便携模式' }}</button>
          </article>
          <article class="card"><h2>直播服务</h2><p>修改端口后重新启动。比赛记录会保留，OBS 输出会短暂中断。</p><label for="port">本机端口</label><div class="input-row"><input id="port" v-model="port" inputmode="numeric" maxlength="5" :disabled="locked" @input="portDirty = true" /><button :disabled="locked" @click="restart"><RefreshCw :size="16" />重新启动</button></div><div class="address-row"><code>{{ state.address }}/overlay</code><button :disabled="locked" @click="act(() => launcher().CopyAddresses(true), '控制台、OBS 与 Showcase 地址已复制。')"><Copy :size="15" />复制全部地址</button></div></article>
          <article class="card">
            <h2>比赛画面</h2>
            <label class="setting-checkbox">
              <input type="checkbox" :checked="overlayRendering?.highResolution ?? false" :disabled="locked || !overlayRendering"
                aria-describedby="overlay-rendering-help" @change="changeOverlayRendering" />
              高分辨率渲染
            </label>
            <p id="overlay-rendering-help">开启后，OCLR 比赛浏览器源以 3840×2160 渲染，OBS 画布仍为 1920×1080。切换时浏览器源会短暂刷新。</p>
            <p v-if="overlayRenderingReadError || overlayRendering?.error" role="alert">{{ overlayRenderingReadError || overlayRendering?.error }}</p>
            <p v-else-if="overlayRendering?.highResolution && !overlayRendering.applied" role="status">已保存，连接 OCLR 管理的比赛场景后应用。</p>
          </article>
          <article class="card">
            <h2>Windows 视觉效果</h2>
            <p>动画效果：{{ visualEffectStatus(visualEffects.animations) }}<br />
              透明效果：{{ visualEffectStatus(visualEffects.transparency) }}</p>
            <button :disabled="locked" @click="act(() => launcher().OpenWindowsVisualEffects())">
              <ExternalLink :size="15" />打开 Windows 设置
            </button>
          </article>
        </section>
        <section v-else-if="page === 'logs'" class="logs-page" aria-label="本机日志"><div class="section-heading"><h2>最近运行记录</h2><button :disabled="locked" @click="act(() => launcher().OpenLog())"><ExternalLink :size="15" />打开完整日志</button></div><p>遇到启动或连接问题时，可在这里查看原因。</p><pre ref="logElement" tabindex="0" aria-label="最近日志">{{ log || '暂无日志记录。' }}</pre></section>
        <section v-else class="stack" aria-label="关于 OCLR"><article class="card about"><img class="brand-mark large" :src="appIcon" alt="" width="60" height="60" /><h2>OCLR 直播工作台</h2><p>开源许可 · MIT License<br>© 2026 OCLR Dev Team</p><p>直播控制台和 Showcase 可在本窗口使用。观众画面由 OBS 浏览器源显示。</p><button :disabled="locked" @click="act(() => launcher().OpenProject())">项目主页<ExternalLink :size="16" /></button></article>
          <article class="card" aria-labelledby="update-heading">
            <h2 id="update-heading">软件更新</h2>
            <p v-if="updateInfo">当前版本 <strong>{{ updateInfo.installedVersion || '开发版本' }}</strong><span v-if="channelNames[updateInfo.channel]"> · {{ channelNames[updateInfo.channel] }}</span><span v-if="updateInfo.buildNumber"> · 构建 {{ updateInfo.buildNumber }}</span></p>
            <p v-if="updateInfo?.channel === 'custom-event'">请向赛事主办方获取更新包，将 ZIP 和配套的 .zip.sha256 放在同一文件夹。</p>
            <p v-else-if="updateInfo?.online && updateInfo.local">检查更新会自动下载本渠道的新构建。确认安装后才会保存比赛并重启，建议在下播后更新。</p>
            <p v-if="updateInfo && !updateInfo.online && !updateInfo.local">此构建未启用程序内更新。</p>
            <div role="status" aria-live="polite">
              <p v-if="updateActivity === 'info'">正在读取版本信息…</p>
              <p v-else-if="updateActivity === 'check'">正在检查更新…</p>
              <template v-else-if="updateActivity === 'install'">
                <p v-if="updateInfo && updateInfo.totalBytes > 0 && updateInfo.downloadedBytes < updateInfo.totalBytes" class="update-progress">
                  <label for="update-download">正在下载更新 · {{ Math.floor(updateInfo.downloadedBytes / updateInfo.totalBytes * 100) }}%</label>
                  <progress id="update-download" :max="updateInfo.totalBytes" :value="updateInfo.downloadedBytes"></progress>
                </p>
                <p v-else-if="updateInfo && updateInfo.totalBytes > 0">下载完成，正在验证并准备安装…</p>
                <p v-else>正在准备更新，请留意安装确认窗口…</p>
              </template>
              <p v-else-if="updateActivity === 'local'">正在选择或验证更新包…</p>
              <p v-else-if="updateChecked">{{ updateInfo?.latestVersion ? '可更新至 ' + updateInfo.latestVersion : '当前已是最新版本。' }}</p>
            </div>
            <p v-if="updateError" class="notice error" role="alert">{{ updateError }}</p>
            <div class="actions">
              <button v-if="!updateInfo && updateError" :disabled="locked || !!updateActivity" @click="readUpdateInfo">重新读取版本信息</button>
              <button v-if="updateInfo?.online" :disabled="locked || !!updateActivity" @click="update('check')"><RefreshCw :size="16" />检查更新</button>
              <button v-if="updateChecked && updateInfo?.latestVersion && updateInfo.channel === 'stable'" class="primary" :disabled="locked || !!updateActivity" @click="update('install')">下载并安装 {{ updateInfo.latestVersion }}</button>
              <button v-if="updateInfo?.local" :disabled="locked || !!updateActivity" @click="update('local')"><FolderOpen :size="16" />从本地 ZIP 更新</button>
            </div>
          </article>
          <article class="card"><h3>构建标识</h3><code class="build">{{ state.build || '开发版本' }}</code><small>启动界面：Wails · Vue<br>比赛服务：Node.js</small></article></section>
      </div>
      <footer role="status"><i :class="state.status" /><span>{{ (state.status === 'ready' && workspace) ? statusLabel : (state.notice || statusLabel) }}</span><span v-if="locked" class="working">处理中…</span></footer>
    </main>
  </div>
</template>
