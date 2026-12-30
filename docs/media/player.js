// The player works from file:// without a server or third-party libraries.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const video = $('video');
  const subs = $('subs');
  const quality = $('quality');
  const languages = ['en', 'zh-CN'];
  const chapters = {
    demo: [
      [0, 'Arrange a wafer', '整片排版'],
      [5, 'Rotate an AWGR', '旋转 AWGR'],
      [9, 'Align and pack', '对齐与紧排'],
      [15.5, 'Box-select and merge', '框选与横排合并'],
      [20.5, 'Move into column B', '拖入 B 列'],
      [26, 'Open the MPW preset', '打开 MPW 预设'],
      [29, 'Resize the field', '调整曝光场'],
      [35, 'Arrange 28 dies', '放置 28 颗芯片'],
      [39, 'Check and preview', '校验与预览'],
      [43.5, 'Export and read back', '导出与回读'],
      [48.5, 'Four output files', '保存四个文件']
    ],
    walkthrough: [
      [0, 'Load example dies', '载入示例器件'],
      [12, 'Search and filter', '搜索与筛选'],
      [22, 'Place two AWGRs', '批量放置 AWGR'],
      [31, 'Focus and change themes', '聚焦与切换主题'],
      [42.5, 'Inspect star couplers', '查看星形耦合器'],
      [50.5, 'Arrange a round wafer', '整圆晶圆自动排片'],
      [65, 'Y branch and ring', 'Y 分支和微环'],
      [72, 'Adjust columns', '调整列宽与间隔'],
      [88.5, 'Save and reopen', '保存与重开'],
      [92.5, 'Verify the export', '核对间距与导出']
    ]
  };
  function selectionFromHash() {
    const params = new URLSearchParams(location.hash.slice(1));
    const language = params.has('zh-CN') ? 'zh-CN' : params.has('en') ? 'en' :
      /^zh\b/i.test(navigator.language) ? 'zh-CN' : 'en';
    return [language, params.has('guide') ? 'walkthrough' : 'demo'];
  }
  let [lang, kind] = selectionFromHash();
  let selected = -1;
  let hd = 'hd';
  let pending = null;
  const tracks = {};
  const tr = (a, b) => lang === 'en' ? a : b;
  const clock = t => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2,'0');
  const press = (id, yes) => $(id).setAttribute('aria-pressed', String(yes));
  const label = (id, text) => $(id).setAttribute('aria-label', text);
  const vtts = window.HELIOS_CAPTIONS || {};
  function captions() {
    if (!vtts[kind] || !window.VTTCue) {
      subs.value = 'off';
      subs.disabled = true;
      return;
    }
    for (const key of languages) {
      const track = tracks[key] ||= video.addTextTrack('captions', key === 'en' ? 'English' : '简体中文', key);
      track.mode = 'hidden';
      for (const cue of Array.from(track.cues || [])) track.removeCue(cue);
      for (const [start, end, text, options] of vtts[kind][key]) {
        const cue = new VTTCue(start, end, text);
        if (options.line !== undefined) {
          cue.snapToLines = false;
          cue.line = options.line;
        }
        if (options.position !== undefined) cue.position = options.position;
        if (options.size !== undefined) cue.size = options.size;
        track.addCue(cue);
      }
    }
    setTrack();
  }
  function setTrack() {
    for (const [key, track] of Object.entries(tracks)) {
      track.mode = key === subs.value ? 'showing' : 'disabled';
    }
    const key = subs.value === 'off' ? lang : subs.value;
    $('vtt').href = kind + '.' + key + '.vtt';
  }
  video.textTracks.addEventListener('change', () => {
    if (pending) return;
    const showing = Array.from(video.textTracks).find(t => t.mode === 'showing');
    subs.value = showing?.language || 'off';
    $('vtt').href = kind + '.' + (showing?.language || lang) + '.vtt';
  });
  function update() {
    const t = pending?.time ?? video.currentTime;
    const stamp = clock(t);
    if ($('now').textContent !== stamp) $('now').textContent = stamp;
    if (Number.isFinite(video.duration)) {
      const end = clock(video.duration);
      if ($('end').textContent !== end) $('end').textContent = end;
    }
    const index = chapters[kind].reduce((i, [at], n) => t >= at ? n : i, 0);
    if (selected === index) return;
    const buttons = $('list').children;
    if (buttons[selected]) buttons[selected].removeAttribute('aria-current');
    buttons[index].setAttribute('aria-current', 'true');
    selected = index;
  }
  function seek(time) {
    if (pending) pending.time = time;
    else video.currentTime = time;
    update();
  }
  function chapterList() {
    selected = -1;
    const list = $('list');
    list.replaceChildren();
    for (const [time, en, zh] of chapters[kind]) {
      const btn = document.createElement('button');
      const at = document.createElement('span');
      at.className = 'at';
      at.textContent = clock(time);
      btn.append(at, tr(en, zh));
      btn.addEventListener('click', () => {
        seek(time ? time + 0.025 : 0);
        if (pending) pending.play = true;
        else video.play().catch(() => {});
      });
      list.append(btn);
    }
    update();
  }
  function localize() {
    document.documentElement.lang = lang;
    const demo = kind === 'demo';
    const title = demo ? tr('From die to wafer', '从单颗芯片到整片排布') :
      tr('Build your first layout', '完成第一次排片');
    document.title = 'HELIOS · ' + title;
    $('title').textContent = title;
    $('intro').textContent = demo ?
      tr('Rotate an AWGR, merge a pair of dies and resize an exposure field. Check the measured gap after export.',
        '旋转 AWGR、框选合并芯片，再调整曝光场。导出后查看实际波导净距。') :
      tr('Start with example GDS files. Inspect the waveguides, adjust the columns and verify a six-die export.',
        '从载入示例 GDS 开始，查看波导细节，调整列宽和间隔，最后核对六颗 AWGR 的导出结果。');
    $('main').textContent = tr('Overview', '宣传短片');
    $('guide').textContent = tr('Walkthrough', '操作教程');
    $('chapters').textContent = tr('Chapters', '章节');
    $('subLabel').textContent = $('vtt').textContent = tr('Subtitles', '字幕');
    subs.options[0].textContent = tr('Off', '关闭');
    $('qualityLabel').textContent = tr('Video quality', '清晰度');
    $('read').textContent = tr('Quick start', '快速入门');
    $('read').href = '../guide/index.html#' + lang;
    $('file').title = tr('Save video', '保存视频');
    label('file', $('file').title);
    label('video', title);
    label('videos', tr('Videos', '视频'));
    label('lang', tr('Interface and video language', '界面与视频语言'));
    press('main', demo);
    press('guide', !demo);
    press('langEn', lang === 'en');
    press('zh', lang === 'zh-CN');
    const suffix = tr('', '-zh-CN');
    quality.value = demo ? hd : 'hd';
    quality.disabled = !demo;
    $('still').href = 'demo' + suffix + '.gif';
    $('still').textContent = tr('Demo GIF', '宣传动图');
    $('columnClip').href = 'columns' + suffix + '.gif';
    $('columnClip').textContent = tr('Column moves', '列操作动图');
    $('sizeClip').href = 'wafer-sizes' + suffix + '.gif';
    $('sizeClip').textContent = tr('Wafer sizes', '晶圆尺寸动图');
    $('file').href = kind + (quality.value === 'uhd' ? '-4k' : '') + suffix + '.mp4';
  }
  function load(reset = false) {
    const time = reset ? 0 : pending?.time ?? video.currentTime;
    const play = pending?.play ?? (!video.paused && !video.ended);
    const speed = video.playbackRate;
    pending = { time, play, speed };
    $('error').hidden = true;
    localize();
    chapterList();
    video.src = $('file').href;
    video.load();
    captions();
  }
  video.addEventListener('loadedmetadata', () => {
    if (!pending || video.currentSrc !== $('file').href) return;
    const {time, play, speed} = pending;
    pending = null;
    setTrack();
    video.playbackRate = speed;
    if (time) seek(Math.min(video.duration, time));
    else update();
    if (play) video.play().catch(() => {});
  });
  video.addEventListener('error', () => {
    pending = null;
    $('error').textContent = tr('Open this page from the extracted folder with the MP4 files alongside it. Try 1080p if 4K playback is unavailable.',
      '请先解压项目，确认同一目录中的 MP4 文件完整。设备无法播放 4K 时，可切回 1080p。');
    $('error').hidden = false;
  });
  for (const e of ['timeupdate', 'seeking', 'ended']) video.addEventListener(e, update);
  const choose = (code, next, updateHash = true) => {
    if (code === lang && next === kind) return;
    const reset = kind !== next;
    if (subs.value === lang) subs.value = code;
    lang = code;
    kind = next;
    if (updateHash) {
      try { history.replaceState(null, '', '#' + lang + (kind === 'demo' ? '' : '&guide')); } catch {}
    }
    load(reset);
  };
  window.addEventListener('hashchange', () => {
    const [language, videoKind] = selectionFromHash();
    choose(language, videoKind, false);
  });
  $('langEn').onclick = () => choose('en', kind);
  $('zh').onclick = () => choose('zh-CN', kind);
  $('main').onclick = () => choose(lang, 'demo');
  $('guide').onclick = () => choose(lang, 'walkthrough');
  quality.onchange = () => { hd = quality.value; load(); };
  subs.onchange = setTrack;
  load(true);
})();
